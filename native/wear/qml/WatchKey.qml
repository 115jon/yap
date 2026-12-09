import QtQuick
import Yap.Ui
import Yap.Wear

// A key on the dial: 48 dp tall, 2 dp corners, a Bricolage label.
// `primary` is the white notched key, one per page (the notch is a
// ground-coloured corner, so nothing is clipped); `secondary` has a 2 dp
// edge; `ghost` is bare; `danger` is the solid red, for what cannot be
// undone. A press is an ink overlay and a 0.97 settle.
Item {
    id: key

    property string text: ""
    property string variant: "primary"
    signal clicked()

    readonly property bool filled: variant === "primary" || variant === "danger"
    readonly property color ink: variant === "primary" ? Theme.primaryFillInk
        : variant === "danger" ? Theme.dangerFillInk : Theme.ink1

    implicitWidth: Math.max(WatchTheme.keyWidth, label.implicitWidth + 40)
    implicitHeight: WatchTheme.key

    Accessible.role: Accessible.Button
    Accessible.name: text
    Accessible.onPressAction: key.clicked()

    Rectangle {
        id: plate
        anchors.fill: parent
        radius: Theme.radius
        color: key.variant === "primary" ? Theme.primaryFill
            : key.variant === "danger" ? Theme.dangerFill : "transparent"
        border.width: key.variant === "secondary" ? 2 : 0
        border.color: Theme.lineStrong
        scale: tap.pressed ? Theme.scalePress : 1
        Behavior on scale { NumberAnimation { duration: Theme.dur1 } }

        Rectangle {
            anchors.fill: parent
            radius: Theme.radius
            visible: tap.pressed
            color: Theme.mix(key.ink, key.filled ? 0.14 : 0.16)
        }
        // The notch: 10 dp off the top-right corner.
        Rectangle {
            visible: key.variant === "primary"
            width: 14.14
            height: 14.14
            x: parent.width - width / 2
            y: -height / 2
            rotation: 45
            color: WatchTheme.ground
        }
        Text {
            id: label
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: key.text
            color: key.ink
            font: Theme.type.control
        }
    }
    TapHandler {
        id: tap
        onTapped: key.clicked()
    }
}
