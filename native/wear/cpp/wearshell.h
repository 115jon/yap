#pragma once
#include <QtCore/QObject>
#include <QtCore/QString>

// What the Android activity (android/src/dev/yap/wear/WearActivity.java) and
// QML say to each other, as the singleton WearShell of the QML module
// Yap.Shell (native/wear/qml/Main.qml). Java's natives (main.cpp) only queue
// onto this object's thread; what QML asks of Android (finish, requestReply)
// is posted to Android's thread by Java. Nothing here blocks across threads.
class WearShell : public QObject {
  Q_OBJECT
  Q_PROPERTY(bool ambient READ ambient NOTIFY ambientChanged)
public:
  explicit WearShell(QObject* parent = nullptr) : QObject(parent) {}
  bool ambient() const { return m_ambient; }
  void setAmbient(bool on)
  {
    if (m_ambient == on)
      return;
    m_ambient = on;
    emit ambientChanged();
  }

  // The sign-in QR of `url` (yap-wear's qr.rs): rows of 0 and 1 joined by
  // "\n", or empty when it does not fit the plate.
  Q_INVOKABLE QString qr(const QString& url) const;
  // Commits the snapshot cache's pending write (the app going to the
  // background may be the last chance), as the phone's Native.flushCache.
  Q_INVOKABLE void flushCache() const;
  // Ends the activity (when back was not used).
  Q_INVOKABLE void finish() const;
  // Starts Wear's reply input (voice, keyboard); the text comes back as
  // replied().
  Q_INVOKABLE void requestReply(const QString& label) const;

signals:
  void ambientChanged();
  // The crown, in dp; positive toward the end.
  void crown(double dp);
  void backRequested();
  // Once a minute while ambient.
  void tick();
  void replied(const QString& text);

private:
  bool m_ambient = false;
};
