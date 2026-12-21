import QtQuick
import QtQuick.Templates as T
import com.yap.native
import Yap.Ui

// A 10 x 40 caret beside a dock key; it opens (and closes) its device menu.
T.AbstractButton {
    id: caret

    required property string label
    // Its device menu, made as it opens (a LazyPopup of a DeviceMenu).
    required property LazyPopup menu
    readonly property bool menuOpen: menu.item?.visible ?? false

    implicitWidth: 10
    implicitHeight: 40
    focusPolicy: Qt.StrongFocus
    hoverEnabled: Theme.hoverUi
    Accessible.role: Accessible.ButtonMenu
    Accessible.name: label
    PopupToggle { id: popupToggle; popup: caret.menu.item }
    onPressed: popupToggle.press()
    onCanceled: popupToggle.cancel()
    onClicked: popupToggle.click(() => caret.menu.load()?.openAbove(caret))

    // The chevron's ink; the hover and pressed wash below takes the same
    // ink, as IconKey's does.
    readonly property color ink: caret.hovered || caret.down || caret.menuOpen ? Theme.ink1 : Theme.ink3

    contentItem: Item {
        Icon {
            anchors.centerIn: parent
            name: "chevronDown"
            size: 10
            color: caret.ink
        }
    }
    background: Rectangle {
        radius: Theme.radius
        color: "transparent"
        Rectangle {
            anchors.fill: parent
            radius: parent.radius
            color: caret.ink
            opacity: caret.down ? 0.14 : caret.hovered ? 0.08 : 0
            Behavior on opacity { NumberAnimation { duration: Theme.dur1 } }
        }
        Rectangle {
            anchors.fill: parent
            radius: parent.radius
            color: "transparent"
            border.width: 2
            border.color: Theme.focus
            visible: caret.visualFocus
        }
    }

    HoverHandler { cursorShape: Qt.PointingHandCursor }
}
