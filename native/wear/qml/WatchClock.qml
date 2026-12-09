pragma Singleton
import QtQuick

// The time every page prints. One aligned timeout a minute while the dial
// is awake; in ambient the shell stops it (`running`) and calls tick() from
// Java's once-a-minute ambient update instead.
QtObject {
    id: clock

    property date now: new Date()
    property bool running: true
    readonly property bool h24: !/a/i.test(Qt.locale().timeFormat(Locale.ShortFormat))
    readonly property string text: Qt.formatTime(now, h24 ? "HH:mm" : "h:mm")

    function tick() {
        now = new Date()
    }
    onRunningChanged: if (running) tick()

    property Timer minute: Timer {
        interval: 60000 - Date.now() % 60000 + 40
        running: clock.running && Application.state === Qt.ApplicationActive
        onTriggered: {
            clock.tick()
            interval = 60000 - Date.now() % 60000 + 40
            restart()
        }
    }
}
