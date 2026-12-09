import QtQuick
import Yap.Ui
import Yap.Wear

// The call you are in, as the first row of the home list: the way into the
// voice remote (a later screen). A lit talk LED, the status word in
// silkscreen, the channel's name under it. The LED is the only colour.
Item {
    id: row

    property string name: ""
    property real inset: WatchTheme.gutter
    signal selected()

    height: WatchTheme.row

    Accessible.role: Accessible.Button
    Accessible.name: qsTr("Voice connected, %1. Open call controls").arg(name)
    Accessible.onPressAction: row.selected()

    Rectangle {
        x: row.inset
        width: row.width - 2 * row.inset
        height: row.height
        radius: Theme.radius
        color: tap.pressed ? Theme.tint3 : Theme.tint1
    }
    Rectangle {
        anchors.centerIn: led
        width: 10
        height: 10
        radius: 5
        color: Theme.mix(Theme.talk, 0.22)
    }
    Rectangle {
        id: led
        x: row.inset + 12
        anchors.verticalCenter: parent.verticalCenter
        width: Theme.led
        height: Theme.led
        radius: Theme.led / 2
        color: Theme.talk
    }
    Column {
        x: led.x + led.width + 12
        width: row.width - row.inset - 8 - x
        anchors.verticalCenter: parent.verticalCenter
        Text {
            width: parent.width
            textFormat: Text.PlainText
            text: qsTr("Voice connected")
            elide: Text.ElideRight
            color: Theme.ink2
            font: Theme.type.silk
        }
        Text {
            width: parent.width
            height: Theme.type.authorLine
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: row.name
            elide: Text.ElideRight
            color: Theme.ink1
            font: Theme.type.control
        }
    }
    TapHandler {
        id: tap
        onTapped: row.selected()
    }
}
