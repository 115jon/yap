//! The Android layer the Qt apps share, Rust side (see Cargo.toml). Every
//! `#[no_mangle]` function here is part of the C ABI the apps' C++ calls
//! (`cpp/` next to this crate); the app crate's staticlib exports them.

// The core's start, the session vault and the network's state.
pub mod client;
// A panic's message for the next launch's crash report (CrashReports.java).
pub mod crash;
// Qt's network loads over the core's rustls (cpp/rustnetwork.cpp).
pub mod http;
// The rustls HTTP client and the core's stderr in logcat.
pub mod platform;
// The FCM token and a notification's actions (the app's push.cpp).
pub mod push;
