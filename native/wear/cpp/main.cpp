// The Wear OS app's shell: the view layer shared with the phone and the
// desktop (QML module Yap.Ui and its C++, from the yap-ui crate), the watch's
// screens (Yap.Wear, native/wear/qml), and WearShell, the seam to the Java
// activity (crown, back, ambient, reply input).

#include <QtCore/QDir>
#include <QtCore/QDirIterator>
#include <QtCore/QElapsedTimer>
#include <QtCore/QFile>
#include <QtCore/QJniEnvironment>
#include <QtCore/QJniObject>
#include <QtCore/QMetaObject>
#include <QtCore/QResource>
#include <QtCore/QStandardPaths>
#include <QtGui/QFontDatabase>
#include <QtGui/QGuiApplication>
#include <QtQml/QQmlApplicationEngine>
#include <QtQml/qqml.h>
#include <QtQuick/QQuickWindow>

#include <cstdio>
#include <iterator>
#include <memory>
#include <utility>

#include "rustnetwork.h"
#include "wearshell.h"
#include "yap_ui.h"

// The watch's Rust side (native/wear/rust: lib.rs, qr.rs).
extern "C" void yap_wear_init(const char* data_dir, const char* device_name);
extern "C" size_t yap_wear_qr(const char* text, char* out, size_t cap);
// yap-android's: commits the snapshot cache's pending write.
extern "C" void yap_mobile_flush();

namespace {

constexpr char kActivity[] = "dev/yap/wear/WearActivity";

WearShell* g_shell = nullptr;

// Java's natives run on Android's UI thread, which is not Qt's: each one
// queues and returns, so Android never waits for Qt (and Qt never for it).
void jniCrown(JNIEnv*, jclass, jfloat dp)
{
  if (!g_shell)
    return;
  QMetaObject::invokeMethod(g_shell, [dp] { emit g_shell->crown(dp); }, Qt::QueuedConnection);
}

void jniBack(JNIEnv*, jclass)
{
  if (!g_shell)
    return;
  QMetaObject::invokeMethod(g_shell, [] { emit g_shell->backRequested(); }, Qt::QueuedConnection);
}

void jniAmbient(JNIEnv*, jclass, jboolean on)
{
  if (!g_shell)
    return;
  QMetaObject::invokeMethod(g_shell, [on] { g_shell->setAmbient(on); }, Qt::QueuedConnection);
}

void jniTick(JNIEnv*, jclass)
{
  if (!g_shell)
    return;
  QMetaObject::invokeMethod(g_shell, [] { emit g_shell->tick(); }, Qt::QueuedConnection);
}

void jniReply(JNIEnv* env, jclass, jstring text)
{
  if (!g_shell || !text)
    return;
  const QString reply = QJniObject::fromLocalRef(env->NewLocalRef(text)).toString();
  QMetaObject::invokeMethod(g_shell, [reply] { emit g_shell->replied(reply); }, Qt::QueuedConnection);
}

// The brand fonts, read in place: the resource is stored uncompressed
// (CMakeLists.txt), so the font database and each FreeType face use the
// bytes mapped with the library (native/mobile/cpp/main.cpp).
void registerFonts()
{
  QDirIterator it(QStringLiteral(":/fonts"), { QStringLiteral("*.ttf") });
  int count = 0;
  while (it.hasNext()) {
    const QString path = it.next();
    const QResource font(path);
    const int id = font.isValid() && font.compressionAlgorithm() == QResource::NoCompression
      ? QFontDatabase::addApplicationFontFromData(
          QByteArray::fromRawData(reinterpret_cast<const char*>(font.data()), font.size()))
      : QFontDatabase::addApplicationFont(path);
    if (id >= 0)
      ++count;
  }
  if (count == 0)
    std::fprintf(stderr, "[fonts] no brand fonts in the binary\n");
}

}  // namespace

QString WearShell::qr(const QString& url) const
{
  if (url.isEmpty())
    return {};
  char rows[2048];
  const QByteArray text = url.toUtf8();
  const size_t length = yap_wear_qr(text.constData(), rows, sizeof rows);
  return length == 0 ? QString() : QString::fromLatin1(rows, static_cast<qsizetype>(length));
}

void WearShell::flushCache() const
{
  yap_mobile_flush();
}

void WearShell::finish() const
{
  QJniObject::callStaticMethod<void>(kActivity, "finishApp", "()V");
}

void WearShell::requestReply(const QString& label) const
{
  QJniObject::callStaticMethod<void>(kActivity, "requestReply", "(Ljava/lang/String;)V",
                                     QJniObject::fromString(label).object<jstring>());
}

int main(int argc, char* argv[])
{
  QElapsedTimer startup;
  startup.start();
  QGuiApplication app(argc, argv);
  app.setOrganizationName(QStringLiteral("Yap"));
  app.setApplicationName(QStringLiteral("Yap Wear"));

  // The core's data folder (snapshot cache, settings, the session file) and
  // the watch's name for the sign-in approval, before the core's threads exist.
  const QString data = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
  QDir().mkpath(data);
  const QString device = QJniObject::getStaticObjectField<jstring>("android/os/Build", "MODEL").toString();
  yap_wear_init(QFile::encodeName(data).constData(), device.toUtf8().constData());

  registerFonts();

  auto* shell = new WearShell(&app);
  g_shell = shell;
  qmlRegisterSingletonInstance("Yap.Shell", 1, 0, "WearShell", shell);
  {
    const JNINativeMethod methods[] = {
      { "nativeCrown", "(F)V", reinterpret_cast<void*>(jniCrown) },
      { "nativeBack", "()V", reinterpret_cast<void*>(jniBack) },
      { "nativeAmbient", "(Z)V", reinterpret_cast<void*>(jniAmbient) },
      { "nativeTick", "()V", reinterpret_cast<void*>(jniTick) },
      { "nativeReply", "(Ljava/lang/String;)V", reinterpret_cast<void*>(jniReply) },
    };
    QJniEnvironment env;
    if (!env.registerNativeMethods(kActivity, methods, std::size(methods)))
      qWarning("[wear] registering the activity's natives failed");
    // Java held its state until now: it pushes the current ambient flag.
    QJniObject::callStaticMethod<void>(kActivity, "attach", "()V");
  }

  QQmlApplicationEngine engine;
  // Network pictures over the core's rustls client, with a disk cache in the
  // app's cache folder (Qt's own HTTPS would need OpenSSL).
  engine.setNetworkAccessManagerFactory(new RustNetworkFactory(
    QStandardPaths::writableLocation(QStandardPaths::CacheLocation) + QStringLiteral("/images")));
  yap_ui_register(engine);
  QObject::connect(&engine, &QQmlApplicationEngine::objectCreationFailed, &app,
                   [] { QCoreApplication::exit(1); }, Qt::QueuedConnection);
  QObject::connect(&engine, &QQmlApplicationEngine::objectCreated, &app,
                   [&startup](QObject* object, const QUrl&) {
                     auto* window = qobject_cast<QQuickWindow*>(object);
                     if (!window)
                       return;
                     auto first = std::make_shared<bool>(true);
                     QObject::connect(window, &QQuickWindow::frameSwapped, window, [&startup, first] {
                       if (!std::exchange(*first, false))
                         return;
                       qInfo("[startup] first frame %lld ms", static_cast<long long>(startup.elapsed()));
                     });
                   });
  engine.loadFromModule("Yap.Wear", "Main");
  return app.exec();
}
