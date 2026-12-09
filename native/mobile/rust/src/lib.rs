//! The Qt Quick mobile prototype's Rust side: the mobile app's
//! [`Platform`](yap_ui::platform::Platform) ([`client`]). The QML
//! singletons, the list models and the core's runtime are the desktop's,
//! from the shared `yap_ui` crate (QML module `Yap.Ui`); the phone shell is
//! this crate's QML module, `com.yap.mobile`. What every Android Qt shell
//! needs (rustls HTTP, the Keystore-sealed session, logcat, the crash hook,
//! Qt's network loads, the push FFI) is the `yap-android` crate's.

// The crate's C ABI symbols (the C++ calls them by name) are re-exported so
// the staticlib keeps them, however the linker treats an upstream rlib.
pub use yap_android::client::yap_mobile_flush;
#[cfg(feature = "crash-test")]
pub use yap_android::crash::yap_crash_test;
pub use yap_android::http::{
    yap_http_cancel, yap_http_get, yap_http_private, yap_http_session_generation,
};
pub use yap_android::push::{
    yap_mobile_api_base, yap_mobile_notification_mark_read, yap_mobile_notification_reply,
    yap_mobile_push_token,
};

mod client;
// Media caps for the players that send no headers (cpp/videoplayer.cpp).
mod mediacap;
// Voice calls and the call notification's actions (cpp/voice.cpp).
#[cfg(target_os = "android")]
mod voice;
// Soundboard clips and UI sounds on the app's speaker (AAudio).
#[cfg(target_os = "android")]
mod sound;
// Remote call video into the phone's video hub (cpp/videohub.cpp).
#[cfg(target_os = "android")]
mod video;
// The phone's camera into the call (cpp/camera.cpp).
#[cfg(target_os = "android")]
mod camera;
// The phone's screen into the call (cpp/screen.cpp).
#[cfg(target_os = "android")]
mod screen;
