import QtQuick
import Yap.Mobile
import Yap.Ui
import "drag.mjs" as Drag

// One number a finger drags and a spring brings to rest: the bottom sheet's
// extent, the pager's offset, the image viewer's swipe. Its owner's handlers
// call grab(), follow() and release(), then settle() where pick() says.
//
// - A drag's threshold moves nothing: the surface sets off from where it is,
//   at the finger's pace, also when grabbed in the middle of a settle.
// - The spring (drag.mjs) is critically damped, starts at the finger's speed
//   and is over within 300 ms; a new target keeps the speed it has.
// - The lift's speed is Android's own reading of the touch (TouchInput, from
//   its samples' times), else the slope of the last samples (on the wall
//   clock for a drag no touch event carried: a mouse, a stylus).
// - Under reduced motion it is at its target at once.
FrameAnimation {
    id: motion

    property real position: 0
    property real target: 0
    property real velocity: 0
    // Px of position per px of finger: -1 for a sheet, which grows upward.
    property int direction: 1
    property bool vertical: false
    // A drag's ends, and how far past `high` it may be pulled.
    property real low: 0
    property real high: 0
    property real give: 0
    // Under a finger: from grab() until settle(), jump() or halt().
    property bool held: false
    // Standing still for a finger that has not dragged yet.
    property bool waiting: false
    // The speed the last release() read.
    property real released: 0

    // At rest at its target (a frame later when it was there already).
    signal settled()

    property var samples: []
    property real origin: 0
    // TouchInput's clock when the drag began.
    property real touchStart: 0
    property real base: 0
    property real dragLow: 0
    property real dragHigh: 0
    property real side: 0
    property real elapsed: 0

    // What a finger stops while it is on its way (the touch may belong to a
    // button on it, so this hears it from TouchInput, not a handler), with
    // a margin above its top edge; null for none.
    property Item surface: null
    property real surfaceAbove: 0
    readonly property Connections touches: Connections {
        target: TouchInput
        function onPressed(at) {
            if (!motion.running || motion.surface === null)
                return
            const p = motion.surface.mapFromItem(null, at.x, at.y)
            if (p.x >= 0 && p.x <= motion.surface.width
                    && p.y >= -motion.surfaceAbove && p.y <= motion.surface.height)
                motion.fingerDown()
        }
        function onEnded() {
            motion.carryOn()
        }
    }

    // A drag begins with the finger at `now`, down at `press`.
    function grab(now, press, threshold) {
        running = false
        waiting = false
        velocity = 0
        held = true
        touchStart = TouchInput.time()
        // Where it is now is where it sets off from, whatever the ends.
        dragLow = Math.min(low, position)
        dragHigh = position > high + give * 0.9 ? position : high
        base = position > dragHigh ? dragHigh + Drag.unresist(position - dragHigh, give) : position
        origin = Drag.origin(press, now, threshold)
        samples = []
        follow(now)
    }
    function follow(now) {
        if (!held)
            return
        samples.push({ t: TouchInput.time(), w: Date.now(), at: now })
        if (samples.length > 64)
            samples.shift()
        position = Drag.bound(base + direction * (now - origin), dragLow, dragHigh, give)
    }
    // The drag is over: its speed, in the position's direction. Still held,
    // until its owner says where it goes.
    function release() {
        const lift = TouchInput.lifted() ? TouchInput.velocity() : null
        const finger = Drag.liftSpeed(samples, touchStart, TouchInput.time(), Date.now(),
                                      lift === null ? null : vertical ? lift.y : lift.x)
        const speed = finger * direction
        // At an end, or past it, it does not go on outward.
        released = (position >= dragHigh && speed > 0) || (position <= dragLow && speed < 0) ? 0 : speed
    }
    // The stop (an index) a release ends at: see drag.mjs.
    function pick(stops, from, commit, fling) {
        return Drag.pick(stops, from, position, released, commit, fling)
    }

    function settle(to, speed) {
        target = to
        velocity = speed
        elapsed = 0
        held = false
        waiting = false
        if (Theme.reducedMotion) {
            position = to
            velocity = 0
        }
        side = Math.sign(position - to)
        running = true
    }
    // The stop it is at or on its way to moved.
    function retarget(to) {
        if (held || to === target)
            return
        if (waiting)
            target = to
        else
            settle(to, running ? velocity : 0)
    }
    function jump(to) {
        halt()
        target = to
        position = to
    }
    function halt() {
        running = false
        held = false
        waiting = false
        velocity = 0
    }
    // A finger down on it stops it where it is; a lift that dragged nothing
    // sends it on its way. (FrameAnimation's own pause() and resume() are
    // not these.)
    function fingerDown() {
        if (!running)
            return
        running = false
        velocity = 0
        waiting = true
    }
    function carryOn() {
        if (waiting)
            settle(target, 0)
    }

    onTriggered: {
        // A long frame counts as two at most: it slows, it does not skip.
        const dt = Math.min(frameTime, 0.034)
        elapsed += dt
        const next = Drag.step(position, velocity, target, side, elapsed, dt)
        velocity = next.speed
        position = next.at
        if (next.done) {
            running = false
            settled()
        }
    }
}
