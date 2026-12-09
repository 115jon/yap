# The Android layer's C++ that every Qt shell needs, for the apps' CMake
# projects (native/mobile; a watch app is the next):
#
#   include(<this folder>/yap_android.cmake)
#   target_link_libraries(<app> PRIVATE yap_android_cpp)
#
# An INTERFACE library, like yap_ui_cpp: the sources compile inside each
# app's target, with its flags and its AUTOMOC (rustnetwork.h has a
# Q_OBJECT). What it calls is this crate's (src/): yap_http_*,
# yap_mobile_keystore's Rust side. What it reaches in Java is
# native/android-common (TokenVault, NetworkState). It needs Qt's Core,
# Network, Qml and Gui found first, and links yap_ui_cpp (included here
# if the app has not), whose header it includes.
if(NOT TARGET yap_ui_cpp)
  include(${CMAKE_CURRENT_LIST_DIR}/../../yap-ui/cpp/yap_ui.cmake)
endif()
add_library(yap_android_cpp INTERFACE)
target_sources(yap_android_cpp INTERFACE
  ${CMAKE_CURRENT_LIST_DIR}/keystore.cpp
  ${CMAKE_CURRENT_LIST_DIR}/network.cpp
  ${CMAKE_CURRENT_LIST_DIR}/rustnetwork.cpp ${CMAKE_CURRENT_LIST_DIR}/rustnetwork.h)
target_include_directories(yap_android_cpp INTERFACE ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(yap_android_cpp INTERFACE yap_ui_cpp Qt::Core Qt::Network Qt::Qml)
