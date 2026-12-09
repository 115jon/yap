import QtQuick
import Yap.Ui
import Yap.Wear

// A conversation row's still stand-in while the list loads: the row's own
// geometry in tint-1, painted once. No dither on the watch (no shader, no
// image), no shimmer anywhere.
Item {
    id: row

    property real inset: WatchTheme.gutter
    property real nameWidth: 0.6

    height: WatchTheme.row
    Accessible.ignored: true

    Rectangle {
        id: face
        x: row.inset + 4
        anchors.verticalCenter: parent.verticalCenter
        width: WatchTheme.avatar
        height: WatchTheme.avatar
        radius: Theme.radius
        color: Theme.tint1
    }
    Rectangle {
        x: face.x + face.width + 10
        y: 11
        width: (row.width - row.inset - 6 - x) * row.nameWidth
        height: 10
        radius: Theme.radius
        color: Theme.tint1
    }
    Rectangle {
        x: face.x + face.width + 10
        y: 29
        width: (row.width - row.inset - 6 - x) * 0.85
        height: 8
        radius: Theme.radius
        color: Theme.tint1
    }
}
