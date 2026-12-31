import QtQuick
import QtQuick.Controls.Basic
import com.yap.native
import Yap.Ui

// The incoming call card (IncomingCallModal.tsx): a 320 float at the top
// right with no scrim, shown while a call rings for us and its DM is not
// the open one (there the DM's call area answers). The caller as a tile
// (avatar with the ringing ring, Bricolage 18/800 name, the "Incoming
// voice call" LED word), then Decline (danger) and Accept (talk green).
// Accept opens the DM.
//
// A call may come while someone is typing, so no key or click meant for the
// app answers it. The card takes the focus only when nothing has it, and then
// itself, not a button; F8 brings the focus over; Escape declines inside only.
Popup {
    id: root

    // Yap.Ui, shared with the phone's incoming sheet.
    readonly property DmCallModel call: DmCallModel {}
    readonly property var calls: call.view
    readonly property bool wanted: call.incomingElsewhere

    // F8 brought the focus here. Escape on a card that only took a free
    // focus is left to the app.
    property bool reached: false
    property Item returnFocus: null
    // Announced once: the card closes and opens again as its DM is opened
    // and left while it rings.
    property string announcedCall
    signal announcing(string text)
    onAnnouncing: text => body.Accessible.announce(text, Accessible.Assertive)
    readonly property bool holdsFocus: {
        // A window in the background has no focus item, only the one it
        // goes back to.
        if (!body.Window.active)
            return reached && (body.parent?.focus ?? false)
        for (let at = body.Window.activeFocusItem; at; at = at.parent) {
            if (at === body)
                return true
        }
        return false
    }
    // The user's own F8 keybind wins.
    readonly property bool f8Free: !JSON.parse(Hotkeys.bindings || "[]").some(binding => binding.keys === "F8")

    onWantedChanged: wanted ? open() : close()
    // Made as the call rings (LazyPopup).
    Component.onCompleted: if (wanted) open()

    parent: Overlay.overlay
    x: parent ? parent.width - width - 16 : 0
    y: 48
    width: 320
    padding: 0
    modal: false
    closePolicy: Popup.NoAutoClose
    onAboutToShow: {
        // A window in the background gives its focus back once it is in front.
        const focused = body.Window.activeFocusItem
        if (body.Window.active && (!focused || focused === body.Window.contentItem))
            body.forceActiveFocus()
        else if (announcedCall !== call.callId)
            announcing((f8Free ? qsTr("Incoming voice call from %1. Press F8 to answer or decline.")
                : qsTr("Incoming voice call from %1")).arg(calls.remote.name ?? ""))
        announcedCall = call.callId
    }
    onAboutToHide: {
        if (!holdsFocus)
            returnFocus = null
        returnFocus?.forceActiveFocus()
        reached = false
    }
    // Again: as the exit ends, Qt moves a focus the card had to the window's
    // content, past an open dialog.
    onClosed: {
        returnFocus?.forceActiveFocus()
        returnFocus = null
    }

    Shortcut {
        sequence: "F8"
        context: Qt.ApplicationShortcut
        enabled: root.wanted && root.f8Free
        onActivated: {
            root.reached = true
            if (root.holdsFocus)
                return
            root.returnFocus = body.Window.activeFocusItem
            body.forceActiveFocus(Qt.ShortcutFocusReason)
        }
    }

    background: Rectangle {
        radius: 2
        color: Theme.ply3
        border.width: 1
        border.color: Theme.lineStrong
        FloatShadow {}
        Rectangle { width: parent.width; height: 2; color: Theme.ink1 }
        Rectangle {
            anchors.fill: parent
            anchors.margins: -4
            visible: root.reached && body.activeFocus
            color: "transparent"
            radius: Theme.radius
            border.width: 2
            border.color: Theme.focus
        }
    }
    // IncomingCallModal.tsx: fade in and drop the last 8 px over 200 ms
    // (slide-in-from-top-2, the house ease-out); out, a 100 ms fade.
    enter: Transition {
        ParallelAnimation {
            NumberAnimation { property: "opacity"; from: 0; to: 1; duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
            NumberAnimation { property: "y"; from: 48 - Theme.callShift; to: 48; duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
        }
    }
    exit: Transition {
        NumberAnimation { property: "opacity"; to: 0; duration: Theme.dur2Exit; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
    }

    contentItem: Column {
        id: body
        Accessible.role: Accessible.Dialog
        Accessible.name: qsTr("Incoming voice call from %1").arg(root.calls.remote.name ?? "")
        readonly property bool takesEscape: root.reached || !activeFocus
        // Before the app's own Escape shortcuts (leaving fullscreen).
        Keys.onShortcutOverride: event => event.accepted = event.key === Qt.Key_Escape && takesEscape
        Keys.onEscapePressed: event => {
            event.accepted = takesEscape
            if (event.accepted)
                root.call.decline()
        }
        Rectangle {
            width: root.width
            height: 72
            color: Theme.ply2
            Accessible.role: Accessible.AlertMessage
            Accessible.name: qsTr("Incoming voice call from %1").arg(root.calls.remote.name)
            Row {
                x: 16
                anchors.verticalCenter: parent.verticalCenter
                spacing: 12
                Item {
                    width: 40
                    height: 40
                    anchors.verticalCenter: parent.verticalCenter
                    Avatar {
                        id: face
                        size: 40
                        initials: root.calls.remote.name ?? ""
                        source: root.calls.remote.avatar ?? ""
                    }
                    Rectangle {
                        anchors.centerIn: face
                        width: 48
                        height: 48
                        radius: Theme.radius + 2
                        color: "transparent"
                        border.width: 2
                        border.color: Theme.talk
                        SequentialAnimation on opacity {
                            running: root.opened && !Theme.reducedMotion
                            loops: Animation.Infinite
                            OpacityAnimator { from: 1; to: 0.15; duration: 900; easing.type: Easing.InOutSine }
                            OpacityAnimator { from: 0.15; to: 1; duration: 900; easing.type: Easing.InOutSine }
                        }
                    }
                }
                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text {
                        width: root.width - 100
                        elide: Text.ElideRight
                        textFormat: Text.PlainText
                        text: root.calls.remote.name ?? ""
                        color: Theme.ink1
                        font.family: "Yap Bricolage Key ExtraBold"
                        font.pixelSize: 18
                        font.weight: Font.ExtraBold
                        font.letterSpacing: -0.36
                    }
                    LedLabel {
                        text: qsTr("Incoming voice call")
                        ledState: "idle"
                    }
                }
            }
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.line }
        }
        Row {
            padding: 12
            spacing: 8
            KitButton {
                width: (root.width - 32) / 2
                variant: "danger"
                iconName: "disconnect"
                text: qsTr("Decline")
                onClicked: root.call.decline()
            }
            KitButton {
                width: (root.width - 32) / 2
                variant: "talk"
                iconName: "call"
                text: qsTr("Accept")
                onClicked: root.call.accept(false)
            }
        }
    }
}
