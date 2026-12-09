//! The phone's side of the shared view layer: its
//! [`Platform`](yap_ui::platform::Platform), with voice calls and their video
//! on Android (`voice.rs`, `video.rs`) and the soundboard and UI sounds
//! (`sound.rs`). What every Android Qt shell needs (rustls HTTP, the session
//! token sealed with an Android Keystore key, the data folder and device
//! name handed to the core, the gateway task) is the `yap-android` crate's.

use std::ffi::c_char;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::mpsc::UnboundedReceiver;
use yap_core::auth::TokenStore;
use yap_core::{
    Api, GatewayEvents, GatewayHandle, Realtime, ViewUpdate, VoiceCommand, VoiceEvents, VoiceTarget,
};
use yap_ui::platform::{self, Platform};

struct MobileRealtime;

impl Realtime for MobileRealtime {
    fn spawn_gateway(&self, api: Api, user_id: String, events: GatewayEvents) -> GatewayHandle {
        // Signed in: if the last process died in a call (killed in the
        // background), the room hears it left now.
        #[cfg(target_os = "android")]
        crate::voice::signed_in(&api, &user_id);
        yap_android::client::spawn_gateway(api, user_id, events)
    }

    #[cfg(target_os = "android")]
    fn spawn_voice(
        &self,
        api: Api,
        http: reqwest::Client,
        target: VoiceTarget,
        commands: UnboundedReceiver<VoiceCommand>,
        events: VoiceEvents,
    ) {
        crate::voice::spawn(api, http, target, commands, events);
    }

    /// The room's soundboard clips and Listen Together stream (`sound.rs`).
    #[cfg(target_os = "android")]
    fn spawn_audio(
        &self,
        http: reqwest::Client,
        events: yap_core::AudioEvents,
    ) -> yap_core::AudioHandle {
        crate::sound::spawn(http, events)
    }

    // The iOS build is a compile and link check without libwebrtc.
    #[cfg(not(target_os = "android"))]
    fn spawn_voice(
        &self,
        _api: Api,
        _http: reqwest::Client,
        _target: VoiceTarget,
        _commands: UnboundedReceiver<VoiceCommand>,
        events: VoiceEvents,
    ) {
        events.send(yap_core::VoiceUpdate::Ended(Some(
            "Voice is not in this build yet.".into(),
        )));
    }
}

/// The phone's platform. The desktop-only view updates (toasts, the tray
/// badge, ...) are dropped: the phone has no such surfaces yet.
struct Mobile {
    data: PathBuf,
}

impl Platform for Mobile {
    fn http_client(&self) -> reqwest::Client {
        yap_android::platform::http_client()
    }

    fn realtime(&self) -> Box<dyn Realtime> {
        Box::new(MobileRealtime)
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

    /// The call's video surfaces (seams/VideoSurface.qml): what each
    /// shows, at what size, and the stage, as on the desktop.
    #[cfg(target_os = "android")]
    fn new_video_surface(&self) -> i32 {
        yap_voice::demand::new_surface()
    }

    #[cfg(target_os = "android")]
    fn report_video(&self, surface: i32, key: &str, width: u32, height: u32) {
        yap_voice::demand::report(surface, key, width, height);
    }

    #[cfg(target_os = "android")]
    fn set_video_stage(&self, participant_id: &str) {
        yap_voice::demand::set_stage(participant_id);
    }

    /// The sound settings saved on this phone, for the soundboard and the
    /// join and leave sounds (`sound.rs`).
    #[cfg(target_os = "android")]
    fn apps_created(&self) {
        crate::sound::send_local_settings();
    }

    /// The soundboard sheet's Soundboard volume (`sound.rs`).
    #[cfg(target_os = "android")]
    fn soundboard_volume(&self) -> Option<u8> {
        Some(crate::sound::soundboard_volume())
    }

    #[cfg(target_os = "android")]
    fn set_soundboard_volume(&self, volume: u8) {
        crate::sound::set_soundboard_volume(volume);
    }

    /// The Listen Together sheet's volume (`sound.rs`).
    #[cfg(target_os = "android")]
    fn set_listen_volume(&self, volume: u8) {
        crate::sound::set_listen_volume(volume);
    }

    /// The call page's per-person volume and mute (`voice.rs`).
    #[cfg(target_os = "android")]
    fn peer_audio(&self, user_id: &str) -> Option<(u16, bool)> {
        Some(crate::voice::peer_audio(user_id))
    }

    #[cfg(target_os = "android")]
    fn set_peer_audio(&self, user_id: &str, volume: u16, muted: bool, save: bool) {
        crate::voice::set_peer_audio(user_id, volume, muted, save);
    }

    /// Settings > Notifications' sound rows (`sound.rs`).
    #[cfg(target_os = "android")]
    fn sound_settings_json(&self) -> Option<String> {
        Some(crate::sound::settings_json())
    }

    #[cfg(target_os = "android")]
    fn set_sound_setting(&self, key: &str, value: i32) {
        crate::sound::set_setting(key, value);
    }

    #[cfg(target_os = "android")]
    fn play_test_sound(&self) {
        crate::sound::play_test();
    }

    #[cfg(target_os = "android")]
    fn sound_volume(&self) -> u8 {
        crate::sound::sound_volume()
    }

    /// Importing a custom sound turns "Use custom sounds" on.
    #[cfg(target_os = "android")]
    fn custom_sounds_imported(&self) {
        crate::sound::set_setting("customSounds", 1);
    }

    /// The Voice settings page's processing switches (`voice.rs`).
    #[cfg(target_os = "android")]
    fn voice_settings_json(&self) -> Option<String> {
        Some(crate::voice::voice_settings_json())
    }

    #[cfg(target_os = "android")]
    fn set_voice_switch(&self, key: &str, on: bool) -> Option<String> {
        Some(crate::voice::set_voice_switch(key, on))
    }

    #[cfg(target_os = "android")]
    fn set_voice_profile(&self, profile: &str) -> Option<String> {
        Some(crate::voice::set_voice_profile(profile))
    }

    #[cfg(target_os = "android")]
    fn set_voice_value(&self, key: &str, value: &str) -> Option<String> {
        Some(crate::voice::set_voice_value(key, value))
    }

    #[cfg(target_os = "android")]
    fn call_mic_level(&self) -> Option<f64> {
        crate::voice::mic_level()
    }

    fn on_update(&self, update: ViewUpdate) -> bool {
        // The session for private media (attachments, custom emoji).
        if let ViewUpdate::MediaAuth(token) = update {
            yap_android::http::set_token(token);
            return true;
        }
        // UI sounds on the app's speaker (sound.rs).
        #[cfg(target_os = "android")]
        match update {
            ViewUpdate::Sound(sound) => {
                crate::sound::play(sound);
                return true;
            }
            ViewUpdate::StopSound(sound) => {
                crate::sound::stop(sound);
                return true;
            }
            _ => {}
        }
        // Known and not shown here yet; anything else is logged as unhandled.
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
/// cache, settings, the session file) and the device's name for Kova's
/// approval page go to the core (`yap_android::client::init`). Installs the
/// phone's [`Platform`].
#[no_mangle]
pub extern "C" fn yap_mobile_init(data_dir: *const c_char, device_name: *const c_char) {
    // SAFETY: main.cpp passes NUL-terminated UTF-8 that outlives the call.
    let (data_dir, device_name) = unsafe {
        (
            yap_android::client::c_text(data_dir),
            yap_android::client::c_text(device_name),
        )
    };
    let data = yap_android::client::init(data_dir, device_name);
    platform::install(Mobile { data });
}
