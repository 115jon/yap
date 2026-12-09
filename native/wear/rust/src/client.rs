//! The watch's side of the shared view layer: its
//! [`Platform`](yap_ui::platform::Platform). A watch reads and replies; it
//! has no voice, camera, screen share or sound, so those stay at the trait's
//! defaults and a call is refused with a line the call page can show. What
//! every Android Qt shell needs (rustls HTTP, the session token sealed with
//! an Android Keystore key, the data folder and device name handed to the
//! core, the gateway task) is the `yap-android` crate's.

use std::ffi::c_char;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::mpsc::UnboundedReceiver;
use yap_core::auth::TokenStore;
use yap_core::{
    Api, GatewayEvents, GatewayHandle, Realtime, ViewUpdate, VoiceCommand, VoiceEvents, VoiceTarget,
    VoiceUpdate,
};
use yap_ui::platform::{self, Platform};

struct WearRealtime;

impl Realtime for WearRealtime {
    fn spawn_gateway(&self, api: Api, user_id: String, events: GatewayEvents) -> GatewayHandle {
        yap_android::client::spawn_gateway(api, user_id, events)
    }

    fn spawn_voice(
        &self,
        _api: Api,
        _http: reqwest::Client,
        _target: VoiceTarget,
        _commands: UnboundedReceiver<VoiceCommand>,
        events: VoiceEvents,
    ) {
        events.send(VoiceUpdate::Ended(Some(
            "Voice is on your phone, not the watch.".into(),
        )));
    }
}

struct Wear {
    data: PathBuf,
}

impl Platform for Wear {
    fn http_client(&self) -> reqwest::Client {
        yap_android::platform::http_client()
    }

    fn realtime(&self) -> Box<dyn Realtime> {
        Box::new(WearRealtime)
    }

    fn token_store(&self) -> Arc<dyn TokenStore> {
        yap_android::client::token_store(&self.data)
    }

    fn started(&self, commands: &tokio::sync::mpsc::UnboundedSender<yap_core::Command>) {
        yap_android::push::started(commands);
    }

    /// Android's own word on the network (yap-android).
    #[cfg(target_os = "android")]
    fn network_up(&self) -> Option<bool> {
        yap_android::client::network_up()
    }

    fn on_update(&self, update: ViewUpdate) -> bool {
        // The session for private media (attachments, custom emoji).
        if let ViewUpdate::MediaAuth(token) = update {
            yap_android::http::set_token(token);
            return true;
        }
        // Known and not shown on the watch; anything else is logged as
        // unhandled.
        matches!(
            update,
            ViewUpdate::CameraBackgrounds(_)
                | ViewUpdate::Toast(_)
                | ViewUpdate::Sound(_)
                | ViewUpdate::StopSound(_)
                | ViewUpdate::Badge(_)
        )
    }
}

/// Before QML loads (main.cpp): the app's private data folder (the snapshot
/// cache, settings, the session file) and the watch's name for Kova's
/// approval page go to the core (`yap_android::client::init`). Installs the
/// watch's [`Platform`].
#[no_mangle]
pub extern "C" fn yap_wear_init(data_dir: *const c_char, device_name: *const c_char) {
    // SAFETY: main.cpp passes NUL-terminated UTF-8 that outlives the call.
    let (data_dir, device_name) = unsafe {
        (
            yap_android::client::c_text(data_dir),
            yap_android::client::c_text(device_name),
        )
    };
    let data = yap_android::client::init(data_dir, device_name);
    platform::install(Wear { data });
}
