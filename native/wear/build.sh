#!/usr/bin/env bash
# Builds the Wear OS app for armeabi-v7a (the watches' 32-bit userspace) and
# writes a debug-signed APK:
#
#   native/wear/build.sh [MinSizeRel|Release|Debug] [-D...]
#
# Arguments after the first go to CMake's configure step. The APK goes to
# $YAP_WEAR_OUT (default F:/ct/yapm/wear/yap-wear-debug.apk), application id
# dev.yap.app.wear.debug (override with -DYAP_WEAR_APP_ID=...), signed with the
# Android SDK's debug keystore (sign.sh, native/mobile).
#
# Needs (paths from the environment):
#   QT_TARGET_ROOT   the target Qt 6.11 for armeabi-v7a (default
#                    $YAP_QT_DIR/android_armv7, YAP_QT_DIR $YAPM/qt; fetch it
#                    with `pwsh native/mobile/fetch-qt.ps1 -Dest $YAPM/qt
#                    -Set android-armv7`)
#   QT_HOST_PATH     a desktop Qt 6.11.3 with its tools (moc, qmlcachegen,
#                    androiddeployqt)
#   ANDROID_SDK_ROOT (or ANDROID_HOME) and ANDROID_NDK_ROOT (default: the
#   SDK's newest NDK), JDK 17+ (JAVA_HOME), Ninja, CMake 3.24+, and Rust with
#   the armv7-linux-androideabi standard library.
# Build trees, Gradle's cache and cargo's output live under $YAPM (default
# F:/ct/yapm), never on the system drive.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
config="${1:-MinSizeRel}"
shift $(( $# < 1 ? $# : 1 ))
yapm="${YAPM:-F:/ct/yapm}"
qts="${YAP_QT_DIR:-$yapm/qt}"
qt="${QT_TARGET_ROOT:-$qts/android_armv7}"
host="${QT_HOST_PATH:?set QT_HOST_PATH to a desktop Qt 6.11}"
out="${YAP_WEAR_OUT:-$yapm/wear/yap-wear-debug.apk}"
[[ -f "$qt/bin/target_qt.conf" ]] || { echo "no target Qt at $qt (bin/target_qt.conf)" >&2; exit 2; }

sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:?set ANDROID_SDK_ROOT}}"
ndk="${ANDROID_NDK_ROOT:-$(ls -d "$sdk"/ndk/* | sort -V | tail -1)}"
[[ -d "$ndk" ]] || { echo "no NDK at $ndk: install one or set ANDROID_NDK_ROOT" >&2; exit 2; }
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$yapm/gradle}"
# cc-rs otherwise targets arm-none-linux-android (ARMv5); Qt's armeabi-v7a
# is ARMv7, API 30 (the manifest's minSdk).
export CFLAGS_armv7_linux_androideabi=--target=armv7a-linux-androideabi30
export CXXFLAGS_armv7_linux_androideabi=--target=armv7a-linux-androideabi30

# Qt's online packages carry the Qt build machine's host paths in the qmake
# wrapper and target_qt.conf; point them at QT_HOST_PATH (native/mobile's
# build.sh does the same). cxx-qt-build asks this qmake for the target's paths.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    host_q="$(cygpath -m "$host")"
    qt_q="$(cygpath -m "$qt")"
    printf '@echo off\r\n"%s/bin/qmake6.exe" -qtconf "%%~dp0\\target_qt.conf" %%*\r\n' "$host_q" >"$qt/bin/qmake.bat"
    cp "$qt/bin/qmake.bat" "$qt/bin/qmake6.bat"
    host_libexec=bin
    host_spec=win32-msvc
    ;;
  *)
    host_q="$host"
    qt_q="$qt"
    printf '#!/bin/sh\nexec "%s/bin/qmake" -qtconf "$(dirname "$0")/target_qt.conf" "$@"\n' "$host" >"$qt/bin/qmake"
    cp "$qt/bin/qmake" "$qt/bin/qmake6"
    chmod +x "$qt/bin/qmake" "$qt/bin/qmake6"
    # The host's tools for cxx-qt-build, through wrappers: download.qt.io's
    # desktop rcc compresses with zstd by default, which Qt for Android cannot
    # read.
    host_libexec="$qt/yap-host-libexec"
    rm -rf "$host_libexec"
    mkdir -p "$host_libexec"
    for tool in "$host"/libexec/*; do
      [[ -f "$tool" && -x "$tool" ]] || continue
      name="$(basename "$tool")"
      extra=""
      [[ "$name" == rcc ]] && extra=" --no-zstd"
      printf '#!/bin/sh\nexec "%s"%s "$@"\n' "$tool" "$extra" >"$host_libexec/$name"
      chmod +x "$host_libexec/$name"
    done
    host_spec="$("$host/bin/qmake" -query QMAKE_SPEC)"
    ;;
esac
sed -i.bak -E \
  -e "s#^HostPrefix=.*#HostPrefix=$host_q#" \
  -e "s#^HostData=.*#HostData=$qt_q#" \
  -e "s#^HostBinaries=.*#HostBinaries=bin#" \
  -e "s#^HostLibraryExecutables=.*#HostLibraryExecutables=$host_libexec#" \
  -e "s#^HostSpec=.*#HostSpec=$host_spec#" \
  "$qt/bin/target_qt.conf"
rm -f "$qt/bin/target_qt.conf.bak"

build="$yapm/build/wear-armv7-$config"
cmake -G Ninja -S "$here" -B "$build" \
  -DCMAKE_BUILD_TYPE="$config" \
  -DCMAKE_TOOLCHAIN_FILE="$qt/lib/cmake/Qt6/qt.toolchain.cmake" \
  -DANDROID_PLATFORM=android-30 \
  -DQT_HOST_PATH="$host" \
  -DANDROID_SDK_ROOT="$sdk" \
  -DANDROID_NDK_ROOT="$ndk" \
  -DYAP_WEAR_APP_ID=dev.yap.app.wear.debug \
  "$@"
cmake --build "$build" --target apk --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-6}"

unsigned="$(find "$build/android-build" -name '*.apk' -newer "$build/build.ninja" | head -1)"
[[ -n "$unsigned" ]] || { echo "no APK came out of $build/android-build" >&2; exit 1; }
mkdir -p "$(dirname "$out")"
bash "$here/../mobile/sign.sh" "$unsigned" "$out"
