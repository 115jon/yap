import QtQuick
import Yap.Ui
import Yap.Wear

// A QR code on a white plate. `matrix` is the code's rows, "1" for a dark
// module, joined by "\n" (the shell makes it; DESIGN.md "Wiring"). Painted
// once per matrix, in whole device pixels per module. White and black are
// literal: a camera reads this, so it does not follow the theme.
Rectangle {
    id: plate

    property string matrix: ""
    property int size: WatchTheme.qr

    readonly property var rows: matrix.length > 0 ? matrix.split("\n") : []
    readonly property real dpr: Screen.devicePixelRatio
    // At least 4 modules of white around the code, the plate's edge included.
    readonly property real cell: rows.length > 0 ? Math.floor(size * dpr / (rows.length + 8)) / dpr : 0
    readonly property real pad: Math.round((size - cell * rows.length) / 2 * dpr) / dpr

    width: size
    height: size
    radius: Theme.radius
    color: "#ffffff"

    Accessible.role: Accessible.Graphic
    Accessible.name: qsTr("QR code to approve this watch")

    Canvas {
        id: ink
        anchors.fill: parent
        antialiasing: false
        onPaint: {
            const ctx = getContext("2d")
            ctx.clearRect(0, 0, width, height)
            ctx.fillStyle = "#000000"
            const cell = plate.cell, pad = plate.pad, rows = plate.rows
            for (let r = 0; r < rows.length; ++r) {
                const line = rows[r]
                for (let c = 0; c < line.length; ++c) {
                    if (line[c] !== "1")
                        continue
                    let end = c
                    while (end + 1 < line.length && line[end + 1] === "1")
                        ++end
                    ctx.fillRect(pad + c * cell, pad + r * cell, (end - c + 1) * cell, cell)
                    c = end
                }
            }
        }
    }
    onMatrixChanged: ink.requestPaint()
}
