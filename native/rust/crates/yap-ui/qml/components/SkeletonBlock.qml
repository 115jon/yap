import QtQuick
import Yap.Ui

// A placeholder for content on its way: a still Bayer dither on an ink
// tint, painted once. It never moves. The cells are 2 dp rounded to whole
// device pixels and start on one, so the pattern is even at every scale.
// Give it the size of what replaces it; each variant's own size is the
// usual one:
//
//   line    a line of text, 12 high, full width
//   avatar  a square face, 32
//   row     a whole row, 44 high on touch and 32 on the desktop
//   tile    a picture or a grid cell, 96 square
//   card    a plate with its hairline edge, 64 high
//
// Never under or over text. Lines and faces are lit in the field line
// (about 3:1 on the base), the large blocks one tint step up (tint3), so
// the big ones stay quiet.
Rectangle {
    id: root

    property string variant: "line"

    readonly property bool small: variant === "line" || variant === "avatar"
    readonly property bool fades: variant !== "avatar"
    readonly property real dpr: Screen.devicePixelRatio > 0 ? Screen.devicePixelRatio : 1
    readonly property int cellPx: Math.max(1, Math.round(2 * dpr))
    readonly property color ink: small ? Theme.lineField : Theme.tint3
    readonly property int edge: variant === "card" ? 1 : 0
    // How far the cells move in to start on a device pixel.
    property point nudge: Qt.point(0, 0)

    implicitWidth: variant === "avatar" ? 32 : variant === "tile" ? 96 : parent ? parent.width : 0
    implicitHeight: variant === "line" ? 12 : variant === "avatar" ? 32
        : variant === "tile" ? 96 : variant === "card" ? 64 : Theme.treeRow
    radius: variant === "card" ? Theme.radiusSheet : Theme.radius
    color: Theme.tint1
    border.width: edge
    border.color: Theme.line
    Accessible.ignored: true

    function snap() {
        const at = mapToItem(null, edge, edge)
        nudge = Qt.point((Math.ceil(at.x * dpr - 0.01) - at.x * dpr) / dpr,
                         (Math.ceil(at.y * dpr - 0.01) - at.y * dpr) / dpr)
    }
    onXChanged: Qt.callLater(snap)
    onYChanged: Qt.callLater(snap)
    onDprChanged: Qt.callLater(snap)
    Component.onCompleted: Qt.callLater(snap)

    // One image pixel per cell, scaled up to the cell: the ramp repeats
    // every eight rows, the flat dots every four.
    Image {
        x: root.edge + root.nudge.x
        y: root.edge + root.nudge.y
        width: Math.max(0, Math.floor((root.width - 2 * root.edge - root.nudge.x) * root.dpr / root.cellPx + 0.01))
        height: Math.max(0, Math.floor((root.height - 2 * root.edge - root.nudge.y) * root.dpr / root.cellPx + 0.01))
        scale: root.cellPx / root.dpr
        transformOrigin: Item.TopLeft
        smooth: false
        fillMode: root.fades ? Image.TileVertically : Image.Tile
        horizontalAlignment: Image.AlignLeft
        verticalAlignment: Image.AlignTop
        source: width <= 0 || height <= 0 ? ""
            : root.fades ? "image://dither/ramp/80/20/0/" + Theme.hex(root.ink) + "/" + width + "/8"
            : "image://dither/dots/50/" + Theme.hex(root.ink) + "/4/4"
        Accessible.ignored: true
    }
}
