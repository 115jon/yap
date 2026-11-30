pragma Singleton
import QtQuick

// The one clock behind every Spinner: eight steps per `turn`, so all of
// them show the same frame and an idle app has no timer. A spinner holds
// it only while it is on screen in an active window (`hold(true)`) and lets
// go with `hold(false)`. The spinner gives it Theme.durSpin: a singleton
// that imports its own module risks a dependency cycle (ShellState.qml).
QtObject {
    id: clock

    readonly property int frames: 8
    property int turn: 1000
    property int holders: 0
    property int frame: 0

    function hold(on) {
        holders = Math.max(0, holders + (on ? 1 : -1))
    }

    readonly property Timer ticker: Timer {
        interval: Math.round(clock.turn / clock.frames)
        repeat: true
        running: clock.holders > 0
        onTriggered: clock.frame = (clock.frame + 1) % clock.frames
    }
}
