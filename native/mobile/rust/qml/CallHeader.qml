pragma ComponentBehavior: Bound
import QtQuick
import com.yap.mobile
import Yap.Ui

// The call page's one bar (DESIGN.md "Mobile call screen"): 56 high under
// the status bar (48 beside the landscape rail). Back, the vibe's thumb
// when the channel has one, the title with one line under it, and the
// link chip at the trailing end.
// - The line under the title is the call's state while it is not settled
//   (an LED word in its ink: Connecting, Reconnecting, Ringing, Call
//   ended), then the channel's status, or "Set a status" when it is ours
//   to set, or nothing (the title centres).
// - A tap on the title block edits the status, one on the thumb the vibe
//   (`statusRequested`), when the channel is ours to change.
// - The link chip shows once the call is settled: the LED (talk, amber on
//   a weak link, muted-state on a poor one) and the round trip. A tap
//   asks for the Connection sheet.
// One LED is lit in the bar at a time: the state word's until the call
// settles, the chip's after.
Item {
    id: root

    required property string title
    // The call's state word (also read out once settled) and its ink.
    property string word: ""
    property color wordInk: Theme.warningInk
    // The word's LED is lit (not for a call that ended).
    property bool wordLit: true
    property bool settled: false
    // The channel's status and vibe; `editable` when ours to change.
    property string status: ""
    property string vibeUrl: ""
    property bool vibeVideo: false
    property bool vibePlaying: false
    property bool editable: false
    // The link: "good", "warn", "bad" or none yet; the round trip in ms.
    property bool linkShown: false
    property string quality: ""
    property int rttMs: 0
    // Beside the landscape rail the bar is 48.
    property bool low: false
    property real topInset: 0
    property real leftInset: 0
    property real rightInset: 0

    signal backRequested()
    // `media`: the vibe, else the status text.
    signal statusRequested(bool media)
    signal connectionRequested()

    readonly property bool stateLine: !settled && word.length > 0
    readonly property bool statusLine: settled && (status.length > 0 || editable)
    readonly property string linkWord: quality === "warn" ? qsTr("Weak") : quality === "bad" ? qsTr("Poor")
        : quality === "good" ? qsTr("Good") : qsTr("Link")
    // "95 ms", "Weak \u00b7 180 ms"; the word alone before the first round trip.
    readonly property string linkText: rttMs <= 0 ? linkWord
        : quality === "warn" || quality === "bad" ? qsTr("%1 \u00b7 %2 ms").arg(linkWord).arg(rttMs)
        : qsTr("%1 ms").arg(rttMs)
    readonly property color linkInk: quality === "warn" ? Theme.warningInk : quality === "bad" ? Theme.dangerInk : Theme.ink2

    width: parent ? parent.width : 0
    height: topInset + (low ? 48 : 56)

    // The page's ground, so the list scrolled under the bar stays hidden.
    Rectangle {
        anchors.fill: parent
        color: Theme.ply0
    }

    Item {
        id: bar
        anchors.bottom: parent.bottom
        x: root.leftInset
        width: parent.width - root.leftInset - root.rightInset
        height: root.low ? 48 : 56

        IconKey {
            id: backKey
            x: 8
            anchors.verticalCenter: parent.verticalCenter
            iconName: "back"
            tip: qsTr("Back")
            onClicked: root.backRequested()
        }

        // The vibe: its picture, only when the channel has one.
        Item {
            id: vibe
            visible: root.vibeUrl.length > 0
            anchors.left: backKey.right
            anchors.leftMargin: 4
            width: visible ? 48 : 0
            height: parent.height
            Accessible.role: root.editable ? Accessible.Button : Accessible.Graphic
            Accessible.name: root.editable ? qsTr("Change the vibe") : qsTr("The channel's vibe")
            Accessible.onPressAction: if (root.editable) root.statusRequested(true)
            Rectangle {
                anchors.centerIn: parent
                width: 32
                height: 32
                radius: Theme.radius
                color: Theme.tint1
                border.width: 1
                border.color: vibeTap.pressed ? Theme.lineStrong : Theme.line
                clip: true
                VibePicture {
                    anchors.fill: parent
                    anchors.margins: 1
                    url: root.vibeUrl
                    video: root.vibeVideo
                    playing: root.vibePlaying
                }
            }
            TapHandler {
                id: vibeTap
                enabled: root.editable
                onTapped: root.statusRequested(true)
            }
        }

        // The title and the line under it; a tap edits the status.
        Item {
            id: block
            anchors.left: vibe.right
            anchors.leftMargin: vibe.visible ? 4 : 8
            anchors.right: link.left
            height: parent.height
            Accessible.role: root.editable ? Accessible.Button : Accessible.Heading
            Accessible.name: {
                const head = root.word.length > 0 ? qsTr("%1, %2").arg(root.title).arg(root.word) : root.title
                if (root.editable)
                    return root.status.length > 0 ? qsTr("%1. Edit status: %2").arg(head).arg(root.status)
                        : qsTr("%1. Set a channel status").arg(head)
                return root.status.length > 0 ? qsTr("%1. %2").arg(head).arg(root.status) : head
            }
            Accessible.onPressAction: if (root.editable) root.statusRequested(false)

            Rectangle {
                anchors.fill: parent
                anchors.topMargin: 6
                anchors.bottomMargin: 6
                anchors.leftMargin: -4
                radius: Theme.radius
                color: blockTap.pressed ? Theme.tint1 : "transparent"
                Behavior on color { ColorAnimation { duration: Theme.dur1 } }
            }
            Column {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                spacing: 1
                Text {
                    width: parent.width
                    textFormat: Text.PlainText
                    text: root.title
                    color: Theme.ink1
                    font: Theme.type.columnTitle
                    elide: Text.ElideRight
                }
                // Not settled: the state, an LED word.
                Row {
                    visible: root.stateLine
                    height: Theme.type.captionLine
                    spacing: 6
                    Led {
                        anchors.verticalCenter: parent.verticalCenter
                        lit: root.wordLit
                        color: Theme.idle
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: root.word
                        color: root.wordInk
                        font: Theme.type.silk
                    }
                }
                // Settled: the channel's status, or the offer to set one.
                Row {
                    visible: root.statusLine
                    width: parent.width
                    height: Theme.type.captionLine
                    spacing: 4
                    Text {
                        id: statusText
                        anchors.verticalCenter: parent.verticalCenter
                        width: Math.min(implicitWidth, parent.width - (editGlyph.visible ? editGlyph.width + 4 : 0))
                        textFormat: Text.PlainText
                        elide: Text.ElideRight
                        text: root.status.length > 0 ? root.status : qsTr("Set a status")
                        color: root.status.length > 0 ? Theme.ink2 : Theme.ink3
                        font: Theme.type.caption
                    }
                    Icon {
                        id: editGlyph
                        visible: root.editable
                        anchors.verticalCenter: parent.verticalCenter
                        name: "edit"
                        size: Theme.iconXs
                        color: Theme.ink3
                    }
                }
            }
            TapHandler {
                id: blockTap
                enabled: root.editable
                onTapped: root.statusRequested(false)
            }
        }

        // The link chip: 28 drawn, the bar's height under a finger.
        Item {
            id: link
            readonly property bool shown: root.linkShown
            anchors.right: parent.right
            width: shown ? plate.width + 20 : 8
            height: parent.height
            visible: opacity > 0
            opacity: shown ? 1 : 0
            Behavior on opacity { NumberAnimation { duration: Theme.dur2 } }
            Accessible.role: Accessible.Button
            Accessible.name: root.quality === "warn" ? (root.rttMs > 0 ? qsTr("Connection: weak link, %1 ms").arg(root.rttMs) : qsTr("Connection: weak link"))
                : root.quality === "bad" ? (root.rttMs > 0 ? qsTr("Connection: poor link, %1 ms").arg(root.rttMs) : qsTr("Connection: poor link"))
                : root.rttMs > 0 ? qsTr("Connection: good link, %1 ms").arg(root.rttMs) : qsTr("Connection")
            Accessible.onPressAction: root.connectionRequested()

            Rectangle {
                id: plate
                x: 8
                anchors.verticalCenter: parent.verticalCenter
                width: readout.implicitWidth + 20
                height: 28
                radius: Theme.radius
                color: linkTap.pressed ? Theme.tint3 : Theme.tint1
                Behavior on color { ColorAnimation { duration: Theme.dur1 } }
                Row {
                    id: readout
                    anchors.centerIn: parent
                    spacing: 7
                    Led {
                        anchors.verticalCenter: parent.verticalCenter
                        lit: root.settled
                        color: root.quality === "warn" ? Theme.idle : root.quality === "bad" ? Theme.mutedState : Theme.talk
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: root.linkText
                        color: root.linkInk
                        font: Theme.type.silk
                    }
                }
            }
            TapHandler {
                id: linkTap
                onTapped: root.connectionRequested()
            }
        }
    }
    Rectangle {
        anchors.bottom: parent.bottom
        width: parent.width
        height: 1
        color: Theme.line
    }
}
