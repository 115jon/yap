# Yap on Wear OS

The watch app: a reader and a remote for conversations, Qt 6.11 Quick over the same Rust core as the phone, for armeabi-v7a (the watches' 32-bit userspace), Wear OS 3+ (API 30). Screens and tokens: [DESIGN.md](DESIGN.md).

## Layout

| Path             | What                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `qml/`           | module `Yap.Wear`: the pages and `Main.qml` (the window). `qml/preview/` is a desktop harness and never ships           |
| `rust/`          | crate `yap_wear_qt`: the watch's `Platform`, the sign-in QR; `build.rs` mirrors `qml/` into `rust/qml` and registers it |
| `cpp/`           | `main.cpp`, `wearshell.h`: fonts, the core's init, `WearShell` (crown, back, ambient, reply input between Java and QML) |
| `android/`       | manifest, Gradle project, `WearActivity.java`; `native/android-common` is copied in without `push/` (Firebase)          |
| `CMakeLists.txt` | shares `yap-ui`'s and `yap-android`'s C++ with the phone                                                                |

Back is asynchronous end to end: `onBackPressed` queues `WearApp.back()`, and when it returns `false` the shell asks Android's thread to `finish()`. Nothing blocks across threads.

## Build

```sh
export QT_HOST_PATH=<desktop Qt 6.11.3 with tools>
export QT_TARGET_ROOT=<Qt 6.11.3 for armeabi-v7a>   # pwsh native/mobile/fetch-qt.ps1 -Dest <dir> -Set android-armv7
export ANDROID_SDK_ROOT=... ANDROID_NDK_ROOT=... JAVA_HOME=...
native/wear/build.sh            # MinSizeRel; writes $YAPM/wear/yap-wear-debug.apk
```

The APK is debug-signed (`native/mobile/sign.sh`, the SDK's debug keystore) with application id `dev.yap.app.wear.debug`. `YAP_WEAR_OUT` moves the output. Heavy builds take `F:/ct/yapm/build.lock`.

## Silence

The watch app never makes a noise. It declares no `VIBRATE` permission and creates no notification channel; if one is ever added it is created with `setSound(null, null)` and no vibration (the debug build included), and nothing may play sound or haptics on a watch during development.
