#pragma once

// Scrolling with Android's feel, for every Flickable in the window (lists,
// pages, sheets) without each one asking. A list that takes a drag moves
// in step with the finger from the step the drag starts (Qt holds it back
// by how far that step went past the threshold). At a lift the list that had the
// drag flings at the finger's speed as Android's VelocityTracker reads it
// (android/src/dev/yap/qtproto/FlingShim.java), and as far as Android's
// OverScroller would take it from that speed. Qt's own estimate trails a
// flick that speeds up to the lift (one smoothed point per frame, averaged
// over the last three), and its constant friction is right for one speed
// only.
//
// `setprop debug.yap.fling log` logs each touch (the input rate), which
// item has it, how far the list followed the finger, and each fling's
// speed, distance and time (tag yap-fling, and "[fling]" lines); `qt` also
// leaves the flings to Qt, for a comparison. Read at start.

#include <QtCore/QObject>
#include <QtCore/QPointF>

class QQuickWindow;

// The last touch, as QML's own drags need it (DragSettle.qml): Qt Quick's
// handler points carry no time, and their velocity is Qt's estimate.
class TouchInput : public QObject
{
  Q_OBJECT

public:
  static TouchInput* instance();

  // The last touch event's time, in ms; only differences mean anything.
  Q_INVOKABLE double time() const { return m_time; }
  // The last touch was a finger's lift that Android read a speed for.
  Q_INVOKABLE bool lifted() const { return m_lifted; }
  // That speed, in dp/s, in the window.
  Q_INVOKABLE QPointF velocity() const { return m_velocity; }

  void touched(double time);
  // Before any item has the event: whatever the touch lands on, a surface
  // on its way can stop for it.
  void down(QPointF at) { emit pressed(at); }
  void up() { emit ended(); }
  void lift(QPointF velocity);

signals:
  // A touch begins (its place, dp in the window), and is over: the last
  // finger lifted, or it was taken away.
  void pressed(QPointF at);
  void ended();

private:
  double m_time = 0;
  bool m_lifted = false;
  QPointF m_velocity;
};

void installFling(QQuickWindow* window);
