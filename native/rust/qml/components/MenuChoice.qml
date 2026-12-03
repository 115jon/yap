import QtQuick
import QtQuick.Templates as T
import com.yap.native
import Yap.Ui

// A radio row (DropdownMenuRadioItem): the 16 px check slot, the label,
// and an optional Martian hint at the right end in ink-3. A `keepOpen`
// choice (the default: a setting picked in place) leaves the menu open so
// its check moves to the new choice, read back through `selected`; it
// emits `activated`, not `triggered`, which Menu always closes on (see
// MenuRow). A picker whose field shows the choice sets keepOpen false and
// uses `triggered`.
T.MenuItem {
    id: control

    property bool selected: false
    property string hint: ""
    property bool keepOpen: true
    signal activated()
    // A mnemonic key clicks the item (QQuickMenu): act in place there too.
    onTriggered: if (keepOpen) activate()
    function activate() {
        if (control.enabled)
            control.activated()
    }

    implicitWidth: Math.max(200, implicitContentWidth + leftPadding + rightPadding)
    implicitHeight: 36
    leftPadding: 12
    rightPadding: 12

    Accessible.role: Accessible.RadioButton
    Accessible.checkable: true
    Accessible.checked: selected
    Accessible.onPressAction: control.keepOpen ? control.activate() : control.click()
    Accessible.onToggleAction: control.keepOpen ? control.activate() : control.click()

    Keys.onPressed: event => {
        if (!control.keepOpen)
            return
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
            event.accepted = true
            if (!event.isAutoRepeat)
                control.activate()
        }
    }
    Keys.onReleased: event => {
        if (control.keepOpen
                && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space))
            event.accepted = true
    }

    MouseArea {
        id: keepOpenArea
        anchors.fill: parent
        z: 1
        enabled: control.keepOpen && control.enabled
        acceptedButtons: Qt.LeftButton
        onClicked: control.activate()
    }

    contentItem: Row {
        spacing: 12
        Item {
            width: Theme.iconSm
            height: Theme.iconSm
            anchors.verticalCenter: parent.verticalCenter
            Icon {
                anchors.centerIn: parent
                visible: control.selected
                name: "check"
                size: Theme.iconSm
                color: Theme.ink1
            }
        }
        Text {
            anchors.verticalCenter: parent.verticalCenter
            width: control.availableWidth - Theme.iconSm - 12 - (hintText.visible ? hintText.implicitWidth + 12 : 0)
            textFormat: Text.PlainText
            text: control.text
            elide: Text.ElideRight
            color: Theme.ink1
            font: Theme.type.row
        }
        Text {
            id: hintText
            anchors.verticalCenter: parent.verticalCenter
            visible: control.hint.length > 0
            textFormat: Text.PlainText
            text: control.hint
            color: Theme.ink3
            font: Theme.type.numSm
        }
    }
    background: Rectangle {
        radius: Theme.radius
        color: control.highlighted || control.down || keepOpenArea.pressed ? Theme.tint2 : "transparent"
    }
}
