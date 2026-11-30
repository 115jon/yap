import QtQuick
import Yap.Ui

// The app's loading spinner: a ring of square cells with the light going
// round it through the Bayer dither, in eight swapped frames and no easing
// (image://dither/spin). Turns once per Theme.durSpin on the shared
// SpinnerClock, only while it is visible in the active window, and is one
// still frame otherwise and under reduced motion. `onMedia` puts it on a
// soft dark disc in white, for the middle of a video or picture.
Item {
    id: root

    property bool running: false
    property bool onMedia: false
    property int size: Theme.iconLg
    property color color: onMedia ? "#ffffff" : Theme.ink3

    readonly property bool turning: running && visible && Window.active && !Theme.reducedMotion
    property bool held: false

    visible: running
    width: onMedia ? size + 20 : size
    height: width
    Accessible.role: Accessible.StaticText
    Accessible.name: qsTr("Loading")

    function sync() {
        if (held === turning)
            return
        held = turning
        SpinnerClock.turn = Theme.durSpin
        SpinnerClock.hold(held)
    }
    onTurningChanged: sync()
    Component.onCompleted: sync()
    Component.onDestruction: {
        if (!held)
            return
        held = false
        SpinnerClock.hold(false)
    }

    Rectangle {
        anchors.fill: parent
        visible: root.onMedia
        radius: width / 2
        color: Qt.rgba(0, 0, 0, 0.45)
    }
    // One frame of the strip. A cell is a whole number of device pixels
    // (about 2 dp); each frame has a clear cell all round it, so a
    // neighbour never shows at the edge.
    Item {
        id: glyph
        readonly property real dpr: Screen.devicePixelRatio > 0 ? Screen.devicePixelRatio : 1
        readonly property int cellPx: Math.max(1, Math.round(root.size * dpr / 10))
        readonly property int cells: Math.max(6, Math.floor(root.size * dpr / cellPx))
        readonly property real cell: cellPx / dpr
        x: Math.round((root.width - width) / 2 * dpr) / dpr
        y: Math.round((root.height - height) / 2 * dpr) / dpr
        width: (cells + 2) * cell
        height: width
        clip: true
        Image {
            x: -(root.turning ? SpinnerClock.frame : 0) * glyph.width
            width: (glyph.cells + 2) * SpinnerClock.frames
            height: glyph.cells + 2
            scale: glyph.cell
            transformOrigin: Item.TopLeft
            smooth: false
            source: root.running ? "image://dither/spin/" + Theme.hex(root.color) + "/" + glyph.cells : ""
            Accessible.ignored: true
        }
    }
}
