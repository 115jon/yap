import QtQuick
import QtQuick.Templates as T
import Yap.Ui

// An icon-only key (ui/IconButton.tsx and the dock recipe, ui/dock.ts).
//   tone "ghost"  ink-2, ink-1 on hover          (quiet rest)
//   tone "muted"  ink-3, ink-1 on hover          (header actions)
//   tone "rest"   tint-1, ink-1                  (dock rest)
//   tone "off"    muted-state tint and ink, the glyph's off partner
//   tone "toggled" tint-2, ink-1, the Fill glyph (a panel it opens is open)
//   tone "live"   live tint and ink, the Fill glyph (camera on, sharing)
//   tone "onMedia" white over a video's scrim (player controls)
// 24/28 keys take a 16 px glyph, 32 an 18, 40 a 20, 48 a 24. Under a finger
// a smaller key answers within Theme.hitMin around its centre, drawn and
// laid out at `size`.
T.Button {
    id: control

    required property string iconName
    property string tone: "ghost"
    property int size: 40
    property string iconVariant: tone === "off" ? "off" : tone === "live" || tone === "toggled" ? "active" : "idle"
    property string tip: ""
    property bool square: false
    property string tipSide: "top"
    // Ink that beats the tone's: the mobile call keys on a filled background.
    property color plateInk: "transparent"

    property int glyph: size >= 48 ? Theme.iconXl : size >= 40 ? Theme.iconLg : size >= 32 ? Theme.iconMd : Theme.iconSm
    readonly property color ink: plateInk.a > 0 ? plateInk
        : tone === "onMedia" ? (hovered || down ? "#ffffff" : "#e6e6e6")
        : tone === "off" ? Theme.mutedState
        : tone === "live" ? Theme.liveInk
        // IconButton `destructive`: ink-3, danger ink hovered or focused.
        : tone === "destructive" ? (hovered || down || visualFocus ? Theme.dangerInk : Theme.ink3)
        : tone === "rest" || tone === "toggled" || hovered || down ? Theme.ink1
        : tone === "muted" ? Theme.ink3 : Theme.ink2

    implicitWidth: size
    implicitHeight: size
    padding: 0
    hoverEnabled: Theme.hoverUi
    containmentMask: Theme.hitMin > Math.min(width, height) ? hit : null
    Item {
        id: hit
        anchors.centerIn: parent
        width: Math.max(control.width, Theme.hitMin)
        height: Math.max(control.height, Theme.hitMin)
    }
    scale: down ? Theme.scalePressIcon : 1
    Behavior on scale { NumberAnimation { duration: Theme.dur1; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut } }

    // Space presses a button by itself. Return and Enter press it too, once a
    // hold, and go no further. They press on release: the click may focus a
    // text field, where a held key's repeats would send or save. Windows
    // releases before each repeat, so those releases are not the end.
    property bool enterHeld: false
    function enterDown(event) {
        if (!event.isAutoRepeat)
            enterHeld = true
    }
    function enterUp(event) {
        if (event.key !== Qt.Key_Return && event.key !== Qt.Key_Enter)
            return
        event.accepted = true
        if (enterHeld && !event.isAutoRepeat) {
            enterHeld = false
            clicked()
        }
    }
    Keys.onReturnPressed: event => enterDown(event)
    Keys.onEnterPressed: event => enterDown(event)
    Keys.onReleased: event => enterUp(event)
    onActiveFocusChanged: if (!activeFocus) enterHeld = false

    Accessible.role: Accessible.Button
    Accessible.name: tip

    LazyPopup {
        // Made while hovered.
        when: control.hovered && control.tip.length > 0
        sourceComponent: Tooltip {
            visible: control.hovered && control.tip.length > 0
            text: control.tip
            side: control.tipSide
        }
    }

    contentItem: Item {
        Icon {
            anchors.centerIn: parent
            name: control.iconName
            variant: control.iconVariant
            size: control.glyph
            color: control.ink
        }
    }

    background: Rectangle {
        radius: control.square ? 0 : Theme.radius
        color: control.tone === "off" ? Theme.mutedStateTint
             : control.tone === "live" ? Theme.liveTint
             : control.tone === "rest" ? Theme.tint1
             : control.tone === "toggled" ? Theme.tint2
             : "transparent"
        Rectangle {
            anchors.fill: parent
            radius: parent.radius
            color: control.ink
            opacity: control.down ? 0.14 : control.hovered ? 0.08 : 0
            Behavior on opacity { NumberAnimation { duration: Theme.dur1 } }
        }
        Rectangle {
            anchors.fill: parent
            anchors.margins: control.square ? 2 : -2
            visible: control.visualFocus
            color: "transparent"
            radius: Theme.radius
            border.width: 2
            border.color: Theme.focus
        }
    }

    HoverHandler { cursorShape: Qt.PointingHandCursor }
}
