import QtQuick
import Yap.Ui

// A list's heading, the rule card cut for the dial: a silkscreen legend
// and a Martian index printed on one 2 dp ink rule. `inset` is the side
// margin (bind it to DialList.curveAt so the rule follows the bezel).
Item {
    id: head

    property string legend: ""
    property string index: ""
    property real inset: 0

    implicitHeight: 20
    Accessible.role: Accessible.Heading
    Accessible.name: legend

    Text {
        x: head.inset
        width: head.width - 2 * head.inset - (count.visible ? count.implicitWidth + 8 : 0)
        textFormat: Text.PlainText
        text: head.legend
        elide: Text.ElideRight
        color: Theme.ink3
        font: Theme.type.silk
        Accessible.ignored: true
    }
    Text {
        id: count
        visible: head.index.length > 0
        x: head.width - head.inset - implicitWidth
        y: 1
        textFormat: Text.PlainText
        text: head.index
        color: Theme.ink3
        font: Theme.type.numSm
        Accessible.ignored: true
    }
    Rectangle {
        x: head.inset
        y: head.height - 2
        width: head.width - 2 * head.inset
        height: 2
        color: Theme.ink1
    }
}
