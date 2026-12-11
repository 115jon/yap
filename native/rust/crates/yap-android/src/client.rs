//! The core's side of an Android Qt app that every shell needs: the
//! session token sealed with an Android Keystore key, the gateway task, the
//! network's state, the data folder and device name handed to the core
//! ([`init`]) and the flush when the app goes to the background. The
//! phone's own [`Platform`](yap_ui::platform::Platform) (voice calls,
//! sounds, video) is native/mobile/rust/src/client.rs; it builds on these.

use std::ffi::{c_char, CStr};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::mpsc;
use yap_core::auth::TokenStore;
use yap_core::{Api, GatewayEvents, GatewayHandle};
#[cfg(not(target_os = "android"))]
use yap_core::Token;
use yap_ui::client::gateway;

/// The shared gateway task of the core's realtime (`Realtime::spawn_gateway`).
pub fn spawn_gateway(api: Api, user_id: String, events: GatewayEvents) -> GatewayHandle {
    let (outgoing, rx) = mpsc::unbounded_channel();
    let task = tokio::spawn(gateway::run(api, user_id, rx, events));
    GatewayHandle { outgoing, task }
}

/// The session token on Android: sealed with an AES-GCM key in the Android
/// Keystore (yap-mobile-vault, which also migrates an older build's plain
/// file). The Java side opens the same file with the same key for a
/// notification's Reply with the app killed (push/PushStore.java).
#[cfg(target_os = "android")]
mod keystore {
    use std::ffi::c_void;

    use yap_core::auth::TokenStore;
    use yap_core::Token;
    use yap_mobile_vault::{SealError, Sealer, Vault};

    extern "C" {
        /// cpp/keystore.cpp: TokenVault.java's seal (0), open (1) or reset
        /// (2) of `len` bytes at `data`. The result goes to `sink(out, ...)`
        /// before the call returns. [`OK`], [`INVALID`] (the bytes can never
        /// open) or anything else (the Keystore could not be asked).
        fn yap_mobile_keystore(
            op: i32,
            data: *const u8,
            len: usize,
            out: *mut c_void,
            sink: extern "C" fn(*mut c_void, *const u8, usize),
        ) -> i32;
    }

    const SEAL: i32 = 0;
    const OPEN: i32 = 1;
    const RESET: i32 = 2;

    const OK: i32 = 0;
    const INVALID: i32 = 1;

    extern "C" fn sink(out: *mut c_void, data: *const u8, len: usize) {
        if out.is_null() || data.is_null() || len == 0 {
            return;
        }
        // SAFETY: `out` is the Vec `call` passes, alive and not otherwise
        // borrowed during the call; `data` is `len` bytes the C++ side
        // keeps alive until this returns.
        let (out, bytes) = unsafe {
            (
                &mut *out.cast::<Vec<u8>>(),
                std::slice::from_raw_parts(data, len),
            )
        };
        out.extend_from_slice(bytes);
    }

    fn call(op: i32, input: &[u8]) -> Result<Vec<u8>, SealError> {
        let mut out = Vec::new();
        // SAFETY: `input` outlives the call; `sink` gets `out` back only
        // while the call runs.
        let status = unsafe {
            yap_mobile_keystore(
                op,
                input.as_ptr(),
                input.len(),
                std::ptr::from_mut(&mut out).cast(),
                sink,
            )
        };
        match status {
            OK => Ok(out),
            INVALID => Err(SealError::Invalid("see yap-vault in the log".into())),
            _ => Err(SealError::Unavailable("see yap-vault in the log".into())),
        }
    }

    pub struct KeystoreSealer;

    impl Sealer for KeystoreSealer {
        fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, SealError> {
            call(SEAL, plain)
        }

        fn open(&self, sealed: &[u8]) -> Result<Vec<u8>, SealError> {
            call(OPEN, sealed)
        }

        fn reset(&self) {
            let _ = call(RESET, &[]);
        }
    }

    pub struct SessionVault(pub Vault<KeystoreSealer>);

    impl TokenStore for SessionVault {
        fn load(&self) -> Option<Token> {
            self.0.load().map(|token| Token::new(&token))
        }

        fn store(&self, token: &Token) {
            self.0.store(token.as_str());
        }

        fn clear(&self) {
            self.0.clear();
        }
    }
}

/// The iOS build is a compile and link check: the token in a plain file in
/// the app's container until it has the Keychain.
#[cfg(not(target_os = "android"))]
struct FileVault(PathBuf);

#[cfg(not(target_os = "android"))]
impl TokenStore for FileVault {
    fn load(&self) -> Option<Token> {
        let text = std::fs::read_to_string(&self.0).ok()?;
        let text = text.trim();
        (!text.is_empty()).then(|| Token::new(text))
    }

    fn store(&self, token: &Token) {
        if let Err(e) = std::fs::write(&self.0, token.as_str()) {
            eprintln!("[session] could not keep the token: {e}");
        }
    }

    fn clear(&self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// The session token's store in the app's private data folder: the Keystore
/// vault on Android, a plain file on the iOS compile check.
pub fn token_store(data: &Path) -> Arc<dyn TokenStore> {
    #[cfg(target_os = "android")]
    let store = keystore::SessionVault(yap_mobile_vault::Vault::in_dir(
        keystore::KeystoreSealer,
        data,
    ));
    #[cfg(not(target_os = "android"))]
    let store = FileVault(data.join(yap_mobile_vault::LEGACY_FILE));
    Arc::new(store)
}

/// Android's own word on the network (cpp/network.cpp): in the background
/// the app's network is blocked while the device's is up. `None` where
/// there is no such word (the iOS compile check).
pub fn network_up() -> Option<bool> {
    #[cfg(target_os = "android")]
    {
        extern "C" {
            /// NetworkState.get: 1 up (blocked for this app or not),
            /// 0 none, -1 unknown.
            fn yap_mobile_network_state() -> i32;
        }
        // SAFETY: no arguments; the C++ side attaches the calling thread.
        match unsafe { yap_mobile_network_state() } {
            1 => Some(true),
            0 => Some(false),
            _ => None,
        }
    }
    #[cfg(not(target_os = "android"))]
    None
}

/// A NUL-terminated UTF-8 string from C, `None` for null or empty.
///
/// # Safety
/// `ptr` is null or points to a NUL-terminated string that outlives the call.
pub unsafe fn c_text(ptr: *const c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    // SAFETY: the caller's guarantee.
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    (!text.is_empty()).then_some(text)
}

/// Before QML loads (the app's `yap_mobile_init`, which then installs its
/// own [`Platform`](yap_ui::platform::Platform)): logcat, the panic hook,
/// the app's private data folder (the snapshot cache, settings, the session
/// file) and the device's name for Kova's approval page. Both go to the
/// core as values, not through the environment the desktop reads. Returns
/// the data folder.
pub fn init(data_dir: Option<String>, device_name: Option<String>) -> PathBuf {
    crate::platform::stderr_to_logcat();
    crate::crash::install();
    let data = data_dir.map_or_else(|| PathBuf::from("."), PathBuf::from);
    yap_cache::profile::set_base(data.clone());
    seed_theme();
    let mut config = yap_core::config::Config::from_env();
    config.platform = std::env::consts::OS.to_owned();
    config.device_name = device_name;
    // No hidden standby session on a voice landing: a phone joins when
    // asked (and has no landing).
    config.voice_standby = false;
    let _ = yap_core::config::set(config);
    data
}

/// A phone follows the system's light or dark mode until a theme is picked
/// in Settings: before the first, this device's appearance file says
/// `system` (the core's default is the desktop's `dark`).
fn seed_theme() {
    use yap_cache::settings::{self as prefs, AppearancePrefs, APPEARANCE_FILE};
    let Some(dir) = prefs::app_dir() else {
        return;
    };
    if dir.join(APPEARANCE_FILE).exists() {
        return;
    }
    let seed = AppearancePrefs {
        theme: "system".into(),
    };
    if let Err(error) = prefs::save_appearance(&dir, &seed) {
        eprintln!("[settings] theme not seeded: {error}");
    }
}

/// Commits the snapshot cache's pending write (the app going to the
/// background may be the last chance).
#[no_mangle]
pub extern "C" fn yap_mobile_flush() {
    if std::panic::catch_unwind(yap_core::shutdown).is_err() {
        eprintln!("[quit] flush panicked");
    }
}
