pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The call's dock (DESIGN.md "Mobile call screen"): 64 plus the inset at
// the page's foot, or a 64 wide rail at its trailing edge on a landscape
// phone (`rail`). Five keys, 48 high, that share the width: mic, deafen,
// camera, More options, leave (danger-fill, last). Everything else the
// call can do is in the More options sheet (CallLayoutSheet); the More key
// carries a live LED while we share our screen, so a share is never out of
// sight. While ours rings them the dock is one wide "Cancel call" key; a
// call that failed leaves Close. The key sets trade places on opacity
// (dur-2); nothing here moves otherwise.
Rectangle {
    id: dock

    // "call": the five keys. "ringing": Cancel call. "ended": Close.
    property string mode: "call"
    property bool rail: false
    // The More options sheet is up.
    property bool moreOpen: false
    property real topInset: 0
    property real bottomInset: 0
    property real leftInset: 0
    property real rightInset: 0

    signal moreRequested()
    signal leaveRequested()
    signal cancelRequested()
    signal closeRequested()

    readonly property int gap: 8
    // Along the bar: the five share the width, 56 to 72 each (less on a
    // window narrower than a phone).
    readonly property real barRoom: width - leftInset - rightInset - 24
    readonly property int barKey: Math.max(44, Math.min(72, Math.floor((barRoom - 4 * gap) / 5)))
    // Down the rail: 48 squares, closer and lower when the window is short.
    readonly property real railRoom: height - topInset - bottomInset - 16
    readonly property int railKey: Math.max(36, Math.min(48, Math.floor((railRoom - 4 * gap) / 5)))
    readonly property int railGap: Math.max(gap, Math.min(16, Math.floor((railRoom - 5 * railKey) / 4)))
    readonly property int keyWidth: rail ? 48 : barKey
    readonly property int keyHeight: rail ? railKey : 48

    x: rail ? parent.width - width : 0
    y: rail ? 0 : parent.height - height
    width: rail ? 64 + rightInset : parent.width
    height: rail ? parent.height : 64 + bottomInset
    color: Theme.ply2

    // The edge it shares with the page.
    Rectangle {
        width: dock.rail ? 1 : parent.width
        height: dock.rail ? parent.height : 1
        color: Theme.line
    }

    // A key set: shown for its mode, faded in and out.
    component KeySet: Item {
        id: set
        required property string mode
        readonly property bool shown: dock.mode === mode
        x: dock.rail ? 0 : dock.leftInset
        y: dock.rail ? dock.topInset : 0
        width: dock.rail ? 64 : dock.width - dock.leftInset - dock.rightInset
        height: dock.rail ? dock.height - dock.topInset - dock.bottomInset : 64
        visible: opacity > 0
        opacity: shown ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: Theme.dur2 } }
    }
    component DangerPlate: Rectangle {
        required property bool down
        radius: Theme.radius
        color: Theme.dangerFill
        Rectangle {
            anchors.fill: parent
            radius: Theme.radius
            color: Theme.dangerFillInk
            opacity: parent.down ? 0.14 : 0
        }
    }

    KeySet {
        mode: "call"
        Grid {
            anchors.centerIn: parent
            columns: dock.rail ? 1 : 5
            spacing: dock.rail ? dock.railGap : dock.gap

            IconKey {
                width: dock.keyWidth
                height: dock.keyHeight
                size: 48
                hitWidth: width + dock.gap
                iconName: "mic"
                tone: Voice.muted ? "off" : "rest"
                tip: Voice.muted ? qsTr("Unmute") : qsTr("Mute")
                onClicked: {
                    Native.haptic(Native.Tick)
                    Native.callTouched()
                    Voice.requestMute(!Voice.muted)
                }
            }
            IconKey {
                width: dock.keyWidth
                height: dock.keyHeight
                size: 48
                hitWidth: width + dock.gap
                iconName: "deafen"
                tone: Voice.deafened ? "off" : "rest"
                tip: Voice.deafened ? qsTr("Undeafen") : qsTr("Deafen")
                onClicked: {
                    Native.haptic(Native.Tick)
                    Native.callTouched()
                    Voice.requestDeafen(!Voice.deafened)
                }
            }
            IconKey {
                width: dock.keyWidth
                height: dock.keyHeight
                size: 48
                hitWidth: width + dock.gap
                iconName: "camera"
                tone: CameraLink.on ? "live" : "rest"
                tip: CameraLink.on ? qsTr("Turn off camera") : qsTr("Turn on camera")
                Accessible.checkable: true
                Accessible.checked: CameraLink.on
                onClicked: {
                    Native.haptic(Native.Tick)
                    ShellState.toggleCamera()
                }
            }
            IconKey {
                id: moreKey
                width: dock.keyWidth
                height: dock.keyHeight
                size: 48
                hitWidth: width + dock.gap
                iconName: "more"
                tone: dock.moreOpen ? "toggled" : "rest"
                tip: ShareLink.on ? qsTr("More options, sharing your screen") : qsTr("More options")
                onClicked: {
                    Native.haptic(Native.Tick)
                    dock.moreRequested()
                }
                // Sharing: the share's key is in the sheet, its lamp here.
                Led {
                    anchors.top: parent.top
                    anchors.right: parent.right
                    anchors.margins: 8
                    visible: opacity > 0
                    opacity: ShareLink.on ? 1 : 0
                    Behavior on opacity { NumberAnimation { duration: Theme.dur2 } }
                    lit: ShareLink.on
                    color: Theme.live
                }
            }
            IconKey {
                id: leaveKey
                width: dock.keyWidth
                height: dock.keyHeight
                size: 48
                hitWidth: width + dock.gap
                iconName: "disconnect"
                tip: qsTr("Leave")
                plateInk: Theme.dangerFillInk
                background: DangerPlate { down: leaveKey.down }
                onClicked: dock.leaveRequested()
            }
        }
    }

    // Ours ringing them: the one thing to do, as wide as the dock allows.
    KeySet {
        mode: "ringing"
        KitButton {
            visible: !dock.rail
            anchors.centerIn: parent
            width: Math.min(parent.width - 24, 5 * 72 + 4 * dock.gap)
            variant: "danger"
            size: "lg"
            iconName: "disconnect"
            text: qsTr("Cancel call")
            onClicked: dock.cancelRequested()
        }
        IconKey {
            id: cancelKey
            visible: dock.rail
            anchors.centerIn: parent
            size: 48
            iconName: "disconnect"
            tip: qsTr("Cancel call")
            plateInk: Theme.dangerFillInk
            background: DangerPlate { down: cancelKey.down }
            onClicked: dock.cancelRequested()
        }
    }

    // A call that failed: nothing to control, one way out.
    KeySet {
        mode: "ended"
        KitButton {
            visible: !dock.rail
            anchors.centerIn: parent
            text: qsTr("Close")
            onClicked: dock.closeRequested()
        }
        IconKey {
            visible: dock.rail
            anchors.centerIn: parent
            size: 48
            iconName: "close"
            tone: "rest"
            tip: qsTr("Close")
            onClicked: dock.closeRequested()
        }
    }
}
