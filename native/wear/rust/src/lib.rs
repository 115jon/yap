//! The Wear OS app's Rust side: the watch's [`Platform`] and the sign-in QR.
//! The QML singletons, the list models and the core's runtime are the
//! phone's and the desktop's, from the shared `yap_ui` crate (QML module
//! `Yap.Ui`); the watch's screens are `Yap.Wear` (native/wear/qml, built by
//! build.rs). What every Android Qt shell needs (rustls HTTP, the
//! Keystore-sealed session, logcat, the crash hook, Qt's network loads, the
//! push FFI) is the `yap-android` crate's.

// The crate's C ABI symbols (the C++ calls them by name) are re-exported so
// the staticlib keeps them, however the linker treats an upstream rlib.
pub use yap_android::client::yap_mobile_flush;
pub use yap_android::http::{
    yap_http_cancel, yap_http_get, yap_http_private, yap_http_session_generation,
};
pub use yap_android::push::{
    yap_mobile_api_base, yap_mobile_notification_mark_read, yap_mobile_notification_reply,
    yap_mobile_push_token,
};

mod client;
// The sign-in QR (cpp/main.cpp hands it to WearApp.signInQr).
mod qr;
