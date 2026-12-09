import QtQuick
import Yap.Ui

// A row's unread mark, the only fill of colour on the list: the square
// count chip (badge red, Martian 11) when there is a count, else an 8 dp
// ink pip when the conversation is only unread. Nothing when read.
Item {
    id: mark

    property bool unread: false
    property int count: 0

    readonly property string label: count > 99 ? "99+" : String(count)

    visible: unread || count > 0
    implicitWidth: count > 0 ? Math.max(Theme.countChip, digits.implicitWidth + 8) : 8
    implicitHeight: count > 0 ? Theme.countChip : 8

    Rectangle {
        anchors.fill: parent
        radius: Theme.radius
        color: mark.count > 0 ? Theme.badge : Theme.ink1
    }
    Text {
        id: digits
        anchors.centerIn: parent
        visible: mark.count > 0
        textFormat: Text.PlainText
        text: mark.label
        color: Theme.badgeInk
        font: Theme.type.kbd
    }
}
