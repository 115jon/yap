pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// Your presence as a list of choices (the phone's account panel and
// Settings > Profile): Online, Idle, Do not disturb and Invisible, one row
// each, 48 high and taller with the text. The mark tells them apart by
// shape as well as light; the chosen row is tint-2 and carries the check.
// `chose` gives the presence value (Session.setStatus's: online, idle, dnd,
// offline), never the one already chosen.
Column {
    id: root

    // The presence shown as chosen.
    property string status: "online"
    // The line under a choice that does more than show.
    property bool hints: false
    signal chose(string value)

    readonly property bool mirrored: Application.layoutDirection === Qt.RightToLeft

    LayoutMirroring.enabled: mirrored
    LayoutMirroring.childrenInherit: true
    Accessible.role: Accessible.Grouping
    Accessible.name: qsTr("Status")

    Repeater {
        model: Theme.presenceOptions
        delegate: Rectangle {
            id: choice
            required property var modelData
            readonly property bool chosen: root.status === modelData.value
            readonly property string hint: root.hints ? modelData.hint : ""
            function pick() {
                if (!chosen)
                    root.chose(modelData.value)
            }
            width: root.width
            height: Math.max(48, labels.implicitHeight + 16)
            radius: Theme.radius
            color: tap.pressed ? Theme.tint3 : chosen ? Theme.tint2 : "transparent"
            EaseColor on color {}
            Accessible.role: Accessible.RadioButton
            Accessible.name: hint.length > 0 ? "%1, %2".arg(modelData.label).arg(hint) : modelData.label
            Accessible.checkable: true
            Accessible.checked: chosen
            Accessible.onPressAction: choice.pick()

            PresenceMark {
                id: mark
                anchors.left: parent.left
                anchors.leftMargin: 12
                anchors.verticalCenter: parent.verticalCenter
                presence: choice.modelData.value
            }
            Column {
                id: labels
                anchors.left: mark.right
                anchors.leftMargin: 12
                anchors.right: check.left
                anchors.rightMargin: 12
                anchors.verticalCenter: parent.verticalCenter
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignLeft
                    textFormat: Text.PlainText
                    text: choice.modelData.label
                    wrapMode: Text.Wrap
                    color: Theme.ink1
                    font: Theme.type.setting
                    Accessible.ignored: true
                }
                Text {
                    width: parent.width
                    visible: choice.hint.length > 0
                    horizontalAlignment: Text.AlignLeft
                    textFormat: Text.PlainText
                    text: choice.hint
                    wrapMode: Text.Wrap
                    color: Theme.ink2
                    font: Theme.type.caption
                    Accessible.ignored: true
                }
            }
            // Its room is kept while hidden: choosing never rewraps a row.
            Icon {
                id: check
                anchors.right: parent.right
                anchors.rightMargin: 12
                anchors.verticalCenter: parent.verticalCenter
                visible: choice.chosen
                name: "check"
                size: Theme.iconLg
                color: Theme.ink1
            }
            TapHandler {
                id: tap
                onTapped: choice.pick()
            }
        }
    }

    // A presence as a light with a shape: online a full disc, idle half of
    // one, do not disturb a ring with a bar, invisible an empty ring.
    component PresenceMark: Rectangle {
        id: light
        property string presence
        readonly property color ink: Theme.presenceInk(presence)
        width: 16
        height: 16
        radius: 8
        color: presence === "online" ? ink : "transparent"
        border.width: 2
        border.color: ink
        Accessible.ignored: true

        Item {
            visible: light.presence === "idle"
            width: 8
            height: 16
            clip: true
            Rectangle {
                width: 16
                height: 16
                radius: 8
                color: light.ink
            }
        }
        Rectangle {
            visible: light.presence === "dnd"
            anchors.centerIn: parent
            width: 8
            height: 2
            color: light.ink
        }
    }
}
