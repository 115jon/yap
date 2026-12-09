import QtQuick
import Yap.Ui
import Yap.Wear

// The time, at the top of every awake page (Wear's TimeText): a Martian
// readout in ink-2, over whatever scrolls beneath it.
Text {
    anchors.horizontalCenter: parent.horizontalCenter
    y: WatchTheme.timeTop
    textFormat: Text.PlainText
    text: WatchClock.text
    color: Theme.ink2
    font: WatchTheme.clock
    Accessible.role: Accessible.StaticText
    Accessible.name: text
}
