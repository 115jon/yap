// The device's network for the core (this crate's src/client.rs, from a
// Tokio thread): 1 up, 0 none, -1 unknown. Asks
// android-common/src/dev/yap/qtproto/NetworkState.java.

// Q_OS_ANDROID comes from Qt's headers.
#include <QtCore/qglobal.h>

#ifdef Q_OS_ANDROID
#include <QtCore/QJniObject>
#include <QtCore/qcoreapplication_platform.h>
#include <QtCore/qnativeinterface.h>
#endif

extern "C" int yap_mobile_network_state()
{
#ifdef Q_OS_ANDROID
  return QJniObject::callStaticMethod<jint>("dev/yap/qtproto/NetworkState", "get",
                                            "(Landroid/content/Context;)I",
                                            QNativeInterface::QAndroidApplication::context().object());
#else
  return -1;
#endif
}
