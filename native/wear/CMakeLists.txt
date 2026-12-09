cmake_minimum_required(VERSION 3.24)
# The Wear OS app (native/wear/README.md): native/mobile's cxx-qt pattern
# with Qt for Android's armeabi-v7a, the shared Yap.Ui view layer and the
# watch's own QML module, Yap.Wear. Configure with Qt's Android toolchain
# (build.sh does): qt.toolchain.cmake, QT_HOST_PATH (a desktop Qt of the same
# version), ANDROID_SDK_ROOT, ANDROID_NDK_ROOT.
file(STRINGS ${CMAKE_CURRENT_SOURCE_DIR}/VERSION YAP_WEAR_VERSION LIMIT_COUNT 1)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/VERSION)
if(NOT YAP_WEAR_VERSION MATCHES "^[0-9]+[.][0-9]+[.][0-9]+$")
  message(FATAL_ERROR "VERSION must be x.y.z, got '${YAP_WEAR_VERSION}'")
endif()
project(YapWear VERSION ${YAP_WEAR_VERSION} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

# Only what the shared QML and the shell use: no Multimedia, WebView, Widgets
# or Quick 3D. Network is for yap-android's rustnetwork (Qt's image loads
# over the core's client).
find_package(Qt6 6.11 REQUIRED COMPONENTS Core Gui Network Qml Quick Svg)
find_package(Qt6 REQUIRED COMPONENTS CorePrivate QuickPrivate)

include(FetchContent)
FetchContent_Declare(
  CxxQt
  GIT_REPOSITORY https://github.com/kdab/cxx-qt-cmake.git
  # The phone's pin (main as of 2026-11-04).
  GIT_TAG 64e63f560737b3b7f85ef8267c5918e4b8176d5a)
FetchContent_MakeAvailable(CxxQt)

# The target Qt's qmake (its wrapper runs the host qmake on the target's
# qt.conf): Qt::qmake is the host tool in a cross build, and cxx-qt-build
# would read the host's headers through it.
set(YAP_TARGET_QMAKE "${QT6_INSTALL_PREFIX}/${QT6_INSTALL_BINS}/qmake")
if(CMAKE_HOST_WIN32)
  string(APPEND YAP_TARGET_QMAKE ".bat")
endif()
cxx_qt_import_crate(
  MANIFEST_PATH rust/Cargo.toml
  CRATES yap_wear_qt
  LOCKED
  QMAKE "${YAP_TARGET_QMAKE}"
  QT_MODULES Qt::Core Qt::Gui Qt::Qml Qt::Quick)

# The watch's screens (Yap.Wear, native/wear/qml, mirrored and registered by
# rust/build.rs) and the view layer shared with the phone and the desktop
# (Yap.Ui, built by the yap-ui crate).
cxx_qt_import_qml_module(yap_wear_qml
  URI "Yap.Wear"
  SOURCE_CRATE yap_wear_qt)
cxx_qt_import_qml_module(yap_ui_qml
  URI "Yap.Ui"
  SOURCE_CRATE yap_wear_qt)

set(NATIVE ${CMAKE_CURRENT_SOURCE_DIR}/..)
# The C++ behind Yap.Ui (AnimatedPicture, the icon and dither providers),
# shared with the phone and the desktop; it compiles in this target.
include(${NATIVE}/rust/crates/yap-ui/cpp/yap_ui.cmake)
# The C++ every Android Qt shell needs (yap-android, with the Rust side it
# calls): Qt's network loads over the core's client, the Keystore seal and
# the network's state.
include(${NATIVE}/rust/crates/yap-android/cpp/yap_android.cmake)

qt_add_executable(yapwear
  cpp/main.cpp
  cpp/wearshell.h)
target_include_directories(yapwear PRIVATE cpp)
target_link_libraries(yapwear PRIVATE
  yap_wear_qml
  yap_ui_qml
  yap_ui_cpp
  yap_android_cpp
  Qt::Gui Qt::Network Qt::Quick Qt::Svg Qt::CorePrivate Qt::QuickPrivate)

if(ANDROID)
  # aaudio: yap-ui's playback (yap-audio, through yap-speaker) links the
  # NDK's AAudio. The watch never plays a sound, but the symbols must resolve.
  target_link_libraries(yapwear PRIVATE aaudio android log)

  # The Java shared with the other Qt shells (native/android-common, the same
  # packages), copied into the Gradle project (android/build.gradle adds
  # android-common/src to its sources), without push/: that package is the
  # phone's Firebase and notification code, which the watch has no use for
  # (and which would make a sound). The copy reruns when a shared Java file
  # changes (or one is added: the glob is rechecked at build time), and its
  # stamp is a link dependency of yapwear, so the APK rule, which watches the
  # binary, rebuilds.
  set(YAP_ANDROID_COMMON_JAVA ${NATIVE}/android-common/src)
  file(GLOB_RECURSE YAP_ANDROID_COMMON_SOURCES CONFIGURE_DEPENDS
    ${YAP_ANDROID_COMMON_JAVA}/*)
  set(YAP_ANDROID_COMMON_STAMP ${CMAKE_CURRENT_BINARY_DIR}/android-common.stamp)
  add_custom_command(OUTPUT ${YAP_ANDROID_COMMON_STAMP}
    COMMAND ${CMAKE_COMMAND} -E rm -rf ${CMAKE_CURRENT_BINARY_DIR}/android-build/android-common
    COMMAND ${CMAKE_COMMAND} -E copy_directory
      ${YAP_ANDROID_COMMON_JAVA} ${CMAKE_CURRENT_BINARY_DIR}/android-build/android-common/src
    COMMAND ${CMAKE_COMMAND} -E rm -rf
      ${CMAKE_CURRENT_BINARY_DIR}/android-build/android-common/src/dev/yap/qtproto/push
    COMMAND ${CMAKE_COMMAND} -E touch ${YAP_ANDROID_COMMON_STAMP}
    DEPENDS ${YAP_ANDROID_COMMON_SOURCES}
    VERBATIM)
  add_custom_target(yap_android_common DEPENDS ${YAP_ANDROID_COMMON_STAMP})
  add_dependencies(yapwear yap_android_common)
  set_property(TARGET yapwear APPEND PROPERTY LINK_DEPENDS ${YAP_ANDROID_COMMON_STAMP})
endif()

# --- Fonts ------------------------------------------------------------------
# Only the cuts the watch draws (DESIGN.md, "Wiring"), embedded as :/fonts and
# stored as they are: main.cpp hands Qt the mapped bytes, so no font is copied
# onto the heap.
set(YAP_FONT_FILES
  fonts/BricolageKey-SemiBold.ttf fonts/BricolageKey-Bold.ttf fonts/BricolageKey-ExtraBold.ttf
  fonts/BricolagePoster-ExtraBold.ttf
  fonts/Geist-Regular.ttf fonts/Geist-Italic.ttf
  fonts/GeistMono-Regular.ttf
  fonts/MartianNum-Medium.ttf fonts/MartianNum-SemiBold.ttf
  fonts/MartianSilk-Medium.ttf)
list(TRANSFORM YAP_FONT_FILES PREPEND ${NATIVE}/assets/ OUTPUT_VARIABLE YAP_FONT_PATHS)
qt_add_resources(yapwear yap_fonts
  PREFIX /
  BASE ${NATIVE}/assets
  FILES ${YAP_FONT_PATHS}
  OPTIONS -no-compress)

# Only the plugins the app uses (androiddeployqt otherwise ships every one of
# each module): JPEG, WebP and SVG pictures; no QML debugger or profiler
# services, no icon engines or network-information backends, no offscreen
# platform, no OpenSSL TLS backend (Qt for Android ships no libssl; network
# pictures go through the core's rustls client).
qt_import_plugins(yapwear
  INCLUDE_BY_TYPE imageformats Qt::QJpegPlugin Qt::QWebpPlugin Qt::QSvgPlugin
  EXCLUDE_BY_TYPE qmltooling iconengines networkinformation
  EXCLUDE Qt::QOffscreenIntegrationPlugin Qt::QTlsBackendOpenSSLPlugin)

# --- Packaging: application id and version -----------------------------------
# The id is the Gradle namespace and application id. dev.yap.app.wear is the
# watch app's own; build.sh passes dev.yap.app.wear.debug for the debug APK,
# which installs beside it.
set(YAP_WEAR_APP_ID "dev.yap.app.wear" CACHE STRING "Android application id")
set(YAP_WEAR_APP_NAME "Yap" CACHE STRING "The app's label on the launcher")
set(YAP_WEAR_VERSION_CODE "1" CACHE STRING "Android versionCode")
set(YAP_WEAR_VERSION_NAME "" CACHE STRING "Android versionName (empty: VERSION)")
if(NOT YAP_WEAR_VERSION_NAME)
  set(YAP_WEAR_VERSION_NAME "${YAP_WEAR_VERSION}")
endif()
# The SDK platform and build tools androiddeployqt compiles with; empty takes
# the newest installed.
set(YAP_ANDROID_COMPILE_SDK "" CACHE STRING "Android SDK platform to compile with (e.g. android-36)")
set(YAP_ANDROID_BUILD_TOOLS "" CACHE STRING "Android SDK build-tools revision (e.g. 36.0.0)")
set_target_properties(yapwear PROPERTIES
  QT_ANDROID_PACKAGE_SOURCE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/android
  # Wear OS 3 (API 30) is the oldest watch with the ambient observer and
  # the reply input this app uses.
  QT_ANDROID_MIN_SDK_VERSION 30
  QT_ANDROID_TARGET_SDK_VERSION 36
  QT_ANDROID_APP_NAME "${YAP_WEAR_APP_NAME}"
  QT_ANDROID_PACKAGE_NAME "${YAP_WEAR_APP_ID}"
  QT_ANDROID_VERSION_CODE "${YAP_WEAR_VERSION_CODE}"
  QT_ANDROID_VERSION_NAME "${YAP_WEAR_VERSION_NAME}"
  # Where androiddeployqt's import scan looks for the QML modules to bundle:
  # the watch's QML as rust/build.rs mirrors it (without qml/preview, whose
  # stub Yap.Ui must not reach the scan) and the shared Yap.Ui's.
  QT_QML_ROOT_PATH "${CMAKE_CURRENT_SOURCE_DIR}/rust/qml;${NATIVE}/rust/crates/yap-ui/qml")
if(YAP_ANDROID_COMPILE_SDK)
  set_target_properties(yapwear PROPERTIES QT_ANDROID_COMPILE_SDK_VERSION "${YAP_ANDROID_COMPILE_SDK}")
endif()
if(YAP_ANDROID_BUILD_TOOLS)
  set_target_properties(yapwear PROPERTIES QT_ANDROID_SDK_BUILD_TOOLS_REVISION "${YAP_ANDROID_BUILD_TOOLS}")
endif()

# --- Size: link flags ----------------------------------------------------------
# Identical code folding, as native/mobile (the NDK's toolchain already links
# with --gc-sections, and Gradle strips the APK's libraries). No 16 KB page
# flag: a 32-bit library has no such requirement.
if(ANDROID)
  target_link_options(yapwear PRIVATE "$<$<NOT:$<CONFIG:Debug>>:LINKER:--icf=all>")
endif()
