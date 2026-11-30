// VideoPlayer and VideoPosterProvider (videoplayer.h).

#include "videoplayer.h"

#include <QtCore/QPointer>
#include <QtCore/QThreadPool>
#include <QtCore/QTimer>
#include <QtCore/QUrl>
#include <QtGui/QGuiApplication>
#include <QtGui/QImage>

#include <atomic>
#include <chrono>
#include <future>
#include <iterator>
#include <memory>
#include <mutex>
#include <utility>

#ifdef Q_OS_ANDROID
#include <QtCore/QJniEnvironment>
#include <QtCore/QJniObject>
#include <QtCore/qcoreapplication_platform.h>
#endif

extern "C" {
// rust/src/mediacap.rs: `url` as a player loads it, to `done` once from a
// runtime thread (len 0: it cannot be).
void yap_media_playable(const char* url, size_t len, void (*done)(void* ctx, const char* url, size_t len),
                        void* ctx);
}

namespace {

#ifdef Q_OS_ANDROID
constexpr char kShim[] = "dev/yap/qtproto/media/MediaShim";
#endif

VideoPlayer* g_instance = nullptr;

// One yap_media_playable call's answer, handed to `done` on whichever
// thread Rust answers from.
struct Pending
{
  std::function<void(const QString&)> done;
};

void playableDone(void* ctx, const char* url, size_t len)
{
  std::unique_ptr<Pending> pending(static_cast<Pending*>(ctx));
  pending->done(len > 0 ? QString::fromUtf8(url, qsizetype(len)) : QString());
}

// Resolves `url` and waits for the answer (a pool thread's poster grab).
QString resolveBlocking(const QString& url)
{
  auto answer = std::make_shared<std::promise<QString>>();
  std::future<QString> result = answer->get_future();
  const QByteArray utf8 = url.toUtf8();
  yap_media_playable(utf8.constData(), size_t(utf8.size()), playableDone,
                     new Pending{ [answer](const QString& playable) { answer->set_value(playable); } });
  // The grant request has its own timeouts; this only bounds a slow one
  // (its grant is kept, for a later grab).
  if (result.wait_for(std::chrono::seconds(8)) != std::future_status::ready)
    return {};
  return result.get();
}

bool isWeb(const QString& url)
{
  return url.startsWith(QLatin1String("https://")) || url.startsWith(QLatin1String("http://"));
}

#ifdef Q_OS_ANDROID
void jniAudioState(JNIEnv*, jclass, jint state)
{
  QMetaObject::invokeMethod(qApp, [state] {
    if (VideoPlayer* player = VideoPlayer::instance())
      player->onAudioState(int(state));
  }, Qt::QueuedConnection);
}

QJniObject androidContext()
{
  return QNativeInterface::QAndroidApplication::context();
}
#endif

} // namespace

VideoPlayer::VideoPlayer(QObject* parent)
  : QObject(parent)
{
  g_instance = this;
#ifdef Q_OS_ANDROID
  const JNINativeMethod methods[] = {
    { "nativeAudioState", "(I)V", reinterpret_cast<void*>(jniAudioState) },
  };
  QJniEnvironment env;
  if (!env.registerNativeMethods(kShim, methods, std::size(methods)))
    qWarning("[media] could not register the shim's callback");
#endif
  // A sound preview stops when the app leaves the front (a video full
  // screen included: it has the sound then).
  connect(qGuiApp, &QGuiApplication::applicationStateChanged, this, [this](Qt::ApplicationState state) {
    if (state != Qt::ApplicationActive && !m_audioSource.isEmpty())
      stopAudio();
  });
}

VideoPlayer::~VideoPlayer()
{
  if (g_instance == this)
    g_instance = nullptr;
}

VideoPlayer* VideoPlayer::instance()
{
  return g_instance;
}

bool VideoPlayer::available() const
{
#ifdef Q_OS_ANDROID
  return true;
#else
  return false;
#endif
}

void VideoPlayer::resolve(const QString& url, std::function<void(const QString&)> done)
{
  if (!isWeb(url)) {
    done({});
    return;
  }
  QPointer<VideoPlayer> self(this);
  const QByteArray utf8 = url.toUtf8();
  yap_media_playable(utf8.constData(), size_t(utf8.size()), playableDone,
                     new Pending{ [self, done = std::move(done)](const QString& playable) {
                       QMetaObject::invokeMethod(qApp, [self, done, playable] {
                         if (self)
                           done(playable);
                       }, Qt::QueuedConnection);
                     } });
}

void VideoPlayer::play(const QString& url, qint64 positionMs, bool loop, const QString& title)
{
#ifdef Q_OS_ANDROID
  resolve(url, [this, url, positionMs, loop, title](const QString& playable) {
    if (playable.isEmpty()) {
      emit failed(url);
      return;
    }
    QJniObject::callStaticMethod<void>(
      kShim, "play", "(Landroid/content/Context;Ljava/lang/String;JZLjava/lang/String;)V",
      androidContext().object(), QJniObject::fromString(playable).object<jstring>(), jlong(positionMs),
      jboolean(loop), QJniObject::fromString(title).object<jstring>());
  });
#else
  Q_UNUSED(positionMs);
  Q_UNUSED(loop);
  Q_UNUSED(title);
  emit failed(url);
#endif
}

void VideoPlayer::playAudio(const QString& url)
{
  const quint64 request = ++m_audioRequest;
  setAudio(url, Loading);
#ifdef Q_OS_ANDROID
  resolve(url, [this, url, request](const QString& playable) {
    if (request != m_audioRequest)
      return;
    if (playable.isEmpty()) {
      setAudio(url, Failed);
      return;
    }
    QJniObject::callStaticMethod<void>(kShim, "playAudio", "(Landroid/content/Context;Ljava/lang/String;)V",
                                       androidContext().object(),
                                       QJniObject::fromString(playable).object<jstring>());
  });
#else
  setAudio(url, Failed);
#endif
}

void VideoPlayer::stopAudio()
{
  ++m_audioRequest;
#ifdef Q_OS_ANDROID
  QJniObject::callStaticMethod<void>(kShim, "stopAudio", "()V");
#endif
  setAudio({}, Idle);
}

void VideoPlayer::onAudioState(int state)
{
  if (m_audioSource.isEmpty())
    return;
  switch (state) {
  case Loading:
    setAudio(m_audioSource, Loading);
    break;
  case Playing:
    setAudio(m_audioSource, Playing);
    break;
  case Failed:
    setAudio(m_audioSource, Failed);
    break;
  default:
    // Ended, or stopped by Android (audio focus, headphones out).
    setAudio({}, Idle);
    break;
  }
}

void VideoPlayer::setAudio(const QString& source, AudioState state)
{
  if (source == m_audioSource && state == m_audioState)
    return;
  m_audioSource = source;
  m_audioState = state;
  emit audioChanged();
}

// ---- Posters ---------------------------------------------------------------

namespace {

// A grab may wait this long for its turn, then run this long (its reads end
// at 10 s, MediaShim.POSTER_MS; the rest is the grant and the decoder).
constexpr int kQueueMs = 60000;
constexpr int kGrabMs = 15000;
// Grabs told to stop that have not yet, past which no thread is lent.
constexpr int kMostStuck = 4;

// Two grabs at once: each holds a hardware decoder and a connection.
QThreadPool* posterPool()
{
  static QThreadPool* pool = [] {
    auto* p = new QThreadPool;
    p->setMaxThreadCount(2);
    p->setExpiryTimeout(10000);
    return p;
  }();
  return pool;
}

class PosterResponse;

// One grab, shared by its response (the image reader's thread) and the
// pool thread that runs it: either may be gone before the other.
struct Grab
{
  qint64 id = 0;
  QString url;
  QSize size;
  std::atomic<bool> dropped{ false };
  // The rest under the lock.
  std::mutex lock;
  PosterResponse* response = nullptr;
  QImage image;
  bool running = false;
  // Another thread was lent to the pool in its place.
  bool lent = false;
};

std::atomic<qint64> g_nextGrab{ 0 };
std::atomic<int> g_stuck{ 0 };

// Answers on its own thread, where a timer also answers for a grab that
// does not come back: grabs without a limit filled the pool, and every
// picture queued behind them loaded for ever.
class PosterResponse : public QQuickImageResponse
{
public:
  explicit PosterResponse(std::shared_ptr<Grab> grab)
    : m_grab(std::move(grab))
    , m_timer(new QTimer(this))
  {
    m_grab->response = this;
    m_timer->setSingleShot(true);
    connect(m_timer, &QTimer::timeout, this, [this] {
      drop();
      finish();
    });
    m_timer->start(kQueueMs);
  }
  ~PosterResponse() override
  {
    {
      const std::lock_guard<std::mutex> held(m_grab->lock);
      m_grab->response = nullptr;
    }
    drop();
  }

  QQuickTextureFactory* textureFactory() const override
  {
    return QQuickTextureFactory::textureFactoryForImage(m_image);
  }
  QString errorString() const override
  {
    return m_image.isNull() ? QStringLiteral("no poster") : QString();
  }

  // Scrolled away: its slot goes to the next one.
  void cancel() override
  {
    drop();
    postFinished();
  }

  // From any thread that keeps it alive (the pool's, under the grab's lock).
  void postStarted()
  {
    QMetaObject::invokeMethod(this, [this] {
      if (!m_done)
        m_timer->start(kGrabMs);
    }, Qt::QueuedConnection);
  }
  void postFinished()
  {
    QMetaObject::invokeMethod(this, [this] { finish(); }, Qt::QueuedConnection);
  }

private:
  void finish()
  {
    if (m_done)
      return;
    m_done = true;
    m_timer->stop();
    {
      const std::lock_guard<std::mutex> held(m_grab->lock);
      m_image = m_grab->image;
    }
    // The last thing it does: the engine deletes it.
    emit finished();
  }

  // Ends the grab. One that still runs lends its thread to the next until
  // it comes back (a decoder that hangs never does).
  void drop()
  {
    if (m_grab->dropped.exchange(true))
      return;
    {
      const std::lock_guard<std::mutex> held(m_grab->lock);
      if (!m_grab->running)
        return;
      if (g_stuck.fetch_add(1) < kMostStuck) {
        m_grab->lent = true;
        posterPool()->releaseThread();
      } else {
        g_stuck.fetch_sub(1);
      }
    }
#ifdef Q_OS_ANDROID
    QJniObject::callStaticMethod<void>(kShim, "cancelPoster", "(J)V", jlong(m_grab->id));
#endif
  }

  std::shared_ptr<Grab> m_grab;
  QTimer* m_timer;
  QImage m_image;
  bool m_done = false;
};

QImage grabFrame(const Grab& grab)
{
#ifdef Q_OS_ANDROID
  const QString playable = isWeb(grab.url) ? resolveBlocking(grab.url) : QString();
  if (playable.isEmpty() || grab.dropped.load())
    return {};
  // Without a size: a chat box's worth.
  const int w = grab.size.width() > 0 ? grab.size.width() : 960;
  const int h = grab.size.height() > 0 ? grab.size.height() : 960;
  QJniObject bytes = QJniObject::callStaticObjectMethod(
    kShim, "poster", "(JLjava/lang/String;II)[B", jlong(grab.id),
    QJniObject::fromString(playable).object<jstring>(), jint(w), jint(h));
  if (!bytes.isValid())
    return {};
  QJniEnvironment env;
  auto array = bytes.object<jbyteArray>();
  const jsize len = env->GetArrayLength(array);
  QByteArray jpeg(len, Qt::Uninitialized);
  env->GetByteArrayRegion(array, 0, len, reinterpret_cast<jbyte*>(jpeg.data()));
  return QImage::fromData(jpeg, "JPEG");
#else
  Q_UNUSED(grab);
  return {};
#endif
}

void runGrab(const std::shared_ptr<Grab>& grab)
{
  {
    const std::lock_guard<std::mutex> held(grab->lock);
    if (grab->dropped.load() || !grab->response)
      return;
    grab->running = true;
    grab->response->postStarted();
  }
  QImage image = grabFrame(*grab);
  const std::lock_guard<std::mutex> held(grab->lock);
  grab->running = false;
  if (grab->lent) {
    // Takes the lent thread back.
    posterPool()->reserveThread();
    g_stuck.fetch_sub(1);
  }
  grab->image = std::move(image);
  if (grab->response)
    grab->response->postFinished();
}

} // namespace

VideoPosterProvider::VideoPosterProvider() = default;
VideoPosterProvider::~VideoPosterProvider() = default;

QQuickImageResponse* VideoPosterProvider::requestImageResponse(const QString& id, const QSize& requestedSize)
{
  auto grab = std::make_shared<Grab>();
  grab->id = ++g_nextGrab;
  // The id is the URL, percent-encoded by the QML (encodeURIComponent).
  grab->url = QUrl::fromPercentEncoding(id.toUtf8());
  grab->size = requestedSize;
  auto* response = new PosterResponse(grab);
  posterPool()->start([grab] { runGrab(grab); });
  return response;
}
