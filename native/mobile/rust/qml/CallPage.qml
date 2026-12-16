pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Templates as T
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The call, one stacked page: the channel in the header, the call's state
// as an LED word (Connecting, Voice connected, Reconnecting) with the link
// quality beside it, everyone in the call as rows (the desktop's occupant
// leaf at phone size: square avatar with the 2 px talk ring, the name, the
// state glyphs, the talk LED) under their cameras and shares and our own
// self-view and our share's tile (CallVideo), and the one dock: mic,
// deafen, camera (and its flip while it is on), screen share (ShareLink),
// where it plays, the soundboard (a sheet: SoundboardSheet), More options
// (the video's layout: CallLayoutSheet), leave. Opened by joining a voice channel in the drawer
// and from the drawer's call bar; Back leaves the page, not the call. A DM
// call is the same page under the other person's name; while ours rings
// them (no room joined yet) it shows them ringing, with Cancel as its one
// key. Leave hangs a DM call up (the core's Calls.leave, which ends it).
Rectangle {
    id: root

    readonly property bool sheet: false
    // Main.qml: the page on top is the call (one at a time).
    readonly property bool isCall: true
    // The predictive back gesture's progress (0..1).
    property real backProgress: 0

    signal closeRequested()

    // The window's insets where this page meets its edges, read once here.
    readonly property real leftInset: SafeArea.margins.left
    readonly property real rightInset: SafeArea.margins.right
    readonly property real topInset: SafeArea.margins.top
    readonly property real bottomInset: Math.max(SafeArea.margins.bottom, Native.gestureInset)

    readonly property bool inCall: Voice.channelId.length > 0
    // Any camera or share tile is up (the roster's header sets it).
    property bool videoShown: false
    // A landscape phone with video up: the state and status rows give their
    // room to it (what is wrong still shows).
    readonly property bool compact: videoShown && height < 480
    // A list keeps its rows in place when its header or itself grows, which
    // would leave the video above the view. Both change in steps (the rows
    // above go, then the tile's cap), so each step asks; not under a finger.
    function showVideo() {
        if (videoShown && !roster.moving)
            Qt.callLater(roster.positionViewAtBeginning)
    }
    onVideoShownChanged: showVideo()
    // Someone has video up (CallVideo's gate: the tiles show only then).
    property bool anyVideo: false

    // The call's layout (the More options sheet), kept in the voice settings
    // under the desktop's keys: `callLayout`, `callShowAudioTiles`,
    // `callShowOwnTile`. No change signal: read when the page opens, then
    // from each setter.
    property var callSettings: parseSettings(Settings.voiceSettings())
    function parseSettings(json) {
        try {
            return json.length > 0 ? JSON.parse(json) : ({})
        } catch (e) {
            return ({})
        }
    }
    function setCallSetting(key, value) {
        Native.haptic(Native.Tick)
        callSettings = parseSettings(Settings.setVoiceValue(key, String(value)))
    }
    readonly property string callLayout: callSettings.callLayout === "speaker" || callSettings.callLayout === "mosaic"
        ? callSettings.callLayout : "grid"
    readonly property bool showAudioTiles: callSettings.callShowAudioTiles ?? true
    readonly property bool showOwnTile: callSettings.callShowOwnTile ?? true
    // A DM call (Yap.Ui's model): ours ringing them, or one we are in.
    DmCallModel {
        id: dmCall
        dmId: dmCall.callChannelId
    }
    readonly property bool ringingOut: dmCall.outgoing && !inCall
    readonly property bool dmCallOn: dmCall.inDmCall || dmCall.outgoing
    // Something to show: a call, or our ring.
    readonly property bool active: inCall || ringingOut
    // Who our ring was for, kept past its end (the view drops the ring).
    property string peerName: ""
    readonly property string remoteName: dmCall.remote.name ?? ""
    onRemoteNameChanged: if (remoteName.length > 0) peerName = remoteName
    // Our ring stopped before any call (they are busy, or take no calls):
    // why, until the page closes (the Expo app's unreachableText).
    property string ringEnd: ""
    onRingingOutChanged: if (!ringingOut && !inCall) ringEnd = dmCall.endReason
    // Refused before it rang (CALL_RING_STOP with no CALL_RINGING first).
    Connections {
        target: dmCall
        function onEndReasonChanged() {
            if (root.active || !root.awaiting || dmCall.endReason.length === 0)
                return
            root.ringEnd = dmCall.endReason
            root.awaiting = false
            settleLater.restart()
        }
    }
    // Refused before it rang, there was never a ring to name them: the
    // open DM is theirs (the call was started from it).
    readonly property string who: peerName.length > 0 ? peerName : Nav.activeChannelName
    readonly property string unreachable: ringEnd === "busy" ? qsTr("%1 is in another call").arg(who)
        : ringEnd === "unavailable" ? qsTr("%1 can't take calls right now").arg(who)
        : ringEnd === "invalid" ? qsTr("That call can't be made")
        : ringEnd === "blocked" ? qsTr("You can't call this user")
        : ringEnd === "not_accepting" ? qsTr("%1 isn't accepting calls from you").arg(who) : ""
    // The call's numbers (the desktop's voice details), every 5 s.
    readonly property var calls: {
        try {
            return JSON.parse(Calls.view)
        } catch (e) {
            return {}
        }
    }
    readonly property string quality: inCall && Voice.live && calls.stats ? (calls.stats.quality ?? "") : ""
    readonly property int rttMs: quality.length > 0 && calls.stats.rttMs ? Math.round(calls.stats.rttMs) : 0
    // A muted mic is silent on purpose.
    readonly property bool micStalled: inCall && !Voice.muted && calls.micStalled === true
    readonly property bool inboundStalled: inCall && calls.inboundStalled === true

    // Reconnecting and the like are amber; a live call is talk green.
    readonly property bool settled: Voice.live && Voice.status === "Connected"
    // Opened with the join: the core has not answered yet.
    property bool awaiting: !active
    readonly property bool failed: !active && !awaiting && (Voice.error.length > 0 || unreachable.length > 0)
    readonly property string word: ringingOut ? qsTr("Ringing")
        : !inCall ? (awaiting ? qsTr("Connecting") : failed ? qsTr("Call ended") : qsTr("Not in a call"))
        : settled ? qsTr("Voice connected")
        : Voice.status.length > 0 ? Voice.status : qsTr("Connecting")
    readonly property color wordInk: ringingOut ? Theme.warningInk
        : !inCall ? (awaiting ? Theme.warningInk : failed ? Theme.dangerInk : Theme.ink3)
        : settled ? Theme.successInk : Theme.warningInk
    Timer {
        interval: 10000
        running: root.awaiting
        onTriggered: root.awaiting = false
    }
    Connections {
        target: Voice
        function onErrorChanged() {
            if (Voice.error.length > 0)
                root.awaiting = false
        }
    }

    // The route in use, for the dock's key.
    readonly property var route: {
        const routes = Native.audioRoutes
        for (let i = 0; i < routes.length; ++i) {
            if (routes[i].active)
                return routes[i]
        }
        return null
    }
    function routeIcon(id) {
        return id === "speaker" ? "speakerHigh" : id === "earpiece" ? "call" : "headphones"
    }

    // The call ended elsewhere (left from the notification, moved out,
    // kicked; our ring cancelled or refused): nothing to show. A failed
    // call stays, with why.
    onActiveChanged: {
        if (active) {
            awaiting = false
            settleLater.stop()
            return
        }
        settleLater.restart()
    }
    // After the update's other properties (the error) landed, and past the
    // step from our ring to its call (the ring's end and the room's join
    // come as separate updates).
    Timer {
        id: settleLater
        interval: 500
        onTriggered: root.settle()
    }
    function settle() {
        if (!active && Voice.error.length === 0 && unreachable.length === 0)
            root.closeRequested()
    }
    function leave() {
        Native.haptic(Native.Confirm)
        if (root.dmCallOn)
            dmCall.leave()
        else
            Voice.leave()
        root.closeRequested()
    }

    color: Theme.ply0
    transform: [
        Scale {
            origin.x: root.width / 2
            origin.y: root.height / 2
            xScale: 1 - root.backProgress * 0.08
            yScale: 1 - root.backProgress * 0.08
        },
        Translate { x: root.backProgress * root.width * 0.1 }
    ]

    PageHeader {
        id: header
        z: 1
        title: root.dmCallOn && (dmCall.remote.name ?? "").length > 0 ? dmCall.remote.name
            : Voice.channelName.length > 0 ? Voice.channelName : qsTr("Voice")
        topInset: root.topInset
        leftInset: root.leftInset
        rightInset: root.rightInset
        onBackRequested: root.closeRequested()
    }

    // The call's state: an LED word, then the link quality in silkscreen.
    Item {
        id: statusRow
        anchors.top: header.bottom
        x: root.leftInset
        width: parent.width - root.leftInset - root.rightInset
        height: root.compact ? 0 : 40
        visible: !root.compact
        Accessible.role: Accessible.StaticText
        Accessible.name: root.quality.length > 0 ? qsTr("%1, %2").arg(root.word).arg(qualityWord.name) : root.word

        Led {
            id: stateLed
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            lit: root.active || root.awaiting
            color: root.settled ? Theme.talk : Theme.idle
        }
        Text {
            id: stateWord
            anchors.left: stateLed.right
            anchors.leftMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: root.word
            color: root.wordInk
            font: Theme.type.silk
        }
        Text {
            id: qualityWord
            visible: root.quality.length > 0
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            // The word, then the round trip to the media server when known.
            readonly property string name: root.quality === "good" ? qsTr("Good link")
                : root.quality === "warn" ? qsTr("Weak link") : qsTr("Poor link")
            text: root.rttMs > 0 ? qsTr("%1 · %2 ms").arg(name).arg(root.rttMs) : name
            color: root.quality === "good" ? Theme.ink3 : root.quality === "warn" ? Theme.warningInk : Theme.dangerInk
            font: Theme.type.silk
        }
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Theme.line
        }
    }

    // The voice channel's status and vibe, ours to change while we are in
    // it (the drawer's status line, at the call): the vibe's thumbnail (or
    // the sparkle) opens the vibe, the line the status (VoiceStatusSheet).
    Item {
        id: channelStatus
        readonly property bool shown: root.inCall && !root.compact && !root.dmCallOn && root.calls.channelStatusEditable === true
        readonly property string text: root.calls.channelStatus ?? ""
        readonly property string media: root.calls.channelStatusMedia ?? ""
        function edit(media) {
            Native.haptic(Native.Tick)
            ShellState.voiceStatusRequested(Voice.channelId, Voice.channelName, media, channelStatus.text)
        }
        VoiceStatusMedia {
            id: callVibe
            media: channelStatus.media
        }
        anchors.top: statusRow.bottom
        x: root.leftInset
        width: parent.width - root.leftInset - root.rightInset
        height: shown ? 56 : 0
        visible: shown

        Rectangle {
            anchors.fill: parent
            color: statusTap.pressed ? Theme.tint1 : "transparent"
            Behavior on color { ColorAnimation { duration: Theme.dur1 } }
        }
        Rectangle {
            id: vibeThumb
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            width: 40
            height: 40
            radius: Theme.radius
            color: vibeTap.pressed ? Theme.tint3 : Theme.tint1
            border.width: 1
            border.color: Theme.line
            clip: true
            Accessible.role: Accessible.Button
            Accessible.name: callVibe.info.url.length > 0 ? qsTr("Change the vibe") : qsTr("Set the vibe")
            Accessible.onPressAction: channelStatus.edit(true)
            Icon {
                visible: callVibe.info.url.length === 0
                anchors.centerIn: parent
                name: "sparkle"
                size: Theme.iconMd
                color: Theme.ink2
            }
            VibePicture {
                visible: callVibe.info.url.length > 0
                anchors.fill: parent
                anchors.margins: 1
                url: callVibe.info.url
                video: callVibe.info.video
                playing: root.visible && Qt.application.state === Qt.ApplicationActive
            }
            TapHandler {
                id: vibeTap
                onTapped: channelStatus.edit(true)
            }
        }
        Item {
            anchors.left: vibeThumb.right
            anchors.right: parent.right
            height: parent.height
            Accessible.role: Accessible.Button
            Accessible.name: channelStatus.text.length > 0 ? qsTr("Edit status: %1").arg(channelStatus.text) : qsTr("Set a channel status")
            Accessible.onPressAction: channelStatus.edit(false)
            Text {
                anchors.left: parent.left
                anchors.leftMargin: 12
                anchors.right: editGlyph.left
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: channelStatus.text.length > 0 ? channelStatus.text : qsTr("Set a channel status")
                color: channelStatus.text.length > 0 ? Theme.ink1 : Theme.ink3
                font: Theme.type.setting
            }
            Icon {
                id: editGlyph
                anchors.right: parent.right
                anchors.rightMargin: 20
                anchors.verticalCenter: parent.verticalCenter
                name: "edit"
                size: Theme.iconMd
                color: Theme.ink3
            }
            TapHandler {
                id: statusTap
                onTapped: channelStatus.edit(false)
            }
        }
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Theme.line
        }
    }

    // What is wrong, when something is (CallHealth, shared with the
    // desktop): a failed call's reason, a camera or a screen share that
    // would not start,
    // the call reconnecting, audio that stopped flowing one way, a poor
    // link.
    CallHealth {
        id: trouble
        anchors.top: channelStatus.bottom
        width: parent.width
        wrap: true
        textFont: Theme.type.description
        leftInset: root.leftInset
        rightInset: root.rightInset
        alert: !root.inCall ? (root.failed ? (root.unreachable.length > 0 ? root.unreachable : Voice.error) : "")
            : Voice.cameraError.length > 0 ? CameraLink.errorText(Voice.cameraError)
            : ShareLink.error.length > 0 ? ShareLink.errorText(ShareLink.error) : ""
        alertDanger: !root.inCall
        reconnecting: root.inCall && Voice.status === "Reconnecting"
        micStalled: root.micStalled
        inboundStalled: root.inboundStalled
        poorLink: root.quality === "bad"
        micText: qsTr("We can't hear you. Check that nothing else is using the microphone.")
        inboundText: qsTr("You can't hear anyone right now. Yap is trying to get the audio back.")
    }

    PlatformList {
        id: roster
        onHeightChanged: root.showVideo()
        anchors.top: trouble.bottom
        anchors.bottom: dock.top
        // Listen Together's bar lies over the dock's edge: never over a row
        // or a feed.
        anchors.bottomMargin: listen.barSpace
        x: root.leftInset
        width: parent.width - root.leftInset - root.rightInset
        topMargin: 8
        bottomMargin: 8
        clip: true
        model: VoiceRosterModel
        // Cameras and shares above everyone (nothing until one is on).
        header: Item {
            id: videoHeader
            readonly property bool hasVideo: callVideo.count > 0
            width: roster.width
            height: hasVideo ? callVideo.height + 12 : 0
            onHeightChanged: root.showVideo()
            // The page reads this for its notes (root.videoShown).
            Binding {
                target: root
                property: "videoShown"
                value: videoHeader.hasVideo
            }
            Binding {
                target: root
                property: "anyVideo"
                value: callVideo.anyVideo
            }
            CallVideo {
                id: callVideo
                x: 16
                width: parent.width - 32
                height: implicitHeight
                layoutMode: root.callLayout
                showAudio: root.showAudioTiles
                showOwn: root.showOwnTile
                // Tiles and the stage fit what the list shows (landscape).
                maxStage: Math.max(1, roster.height - roster.topMargin - roster.bottomMargin - 12)
            }
        }
        // Alone so far: say so after the one row, in the list's flow, so it
        // never lies over a row or a feed. Not once a video is on the page
        // (ours or theirs): the page is plainly in use.
        footer: Item {
            width: roster.width
            height: aloneNote.visible ? aloneNote.implicitHeight + 24 : 0
            Text {
                id: aloneNote
                visible: root.inCall && roster.count <= 1 && root.settled && !root.videoShown
                x: 16
                y: 16
                width: parent.width - 32
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                text: qsTr("Nobody else is here yet. The call stays open while you use the rest of Yap.")
                color: Theme.ink3
                font: Theme.type.description
            }
        }

        delegate: Item {
            id: person
            // Qt only culls a pooled delegate, and TalkBack still reads a culled
            // item: hide it until the list reuses it.
            ListView.onPooled: visible = false
            ListView.onReused: visible = true

            required property string memberId
            required property string name
            required property string initials
            required property string avatar
            required property bool muted
            required property bool deafened
            required property bool speaking
            required property bool me

            readonly property bool talking: speaking && !muted && !deafened
            // Our local mute for them (the volume sheet's Mute).
            readonly property bool silenced: !me && root.peersRevision >= 0 && Voice.peerMuted(memberId)

            function openVolume() {
                Native.haptic(Native.LongPress)
                peerSheet.show(person.memberId, person.name)
            }

            width: roster.width
            height: 56
            Accessible.role: me ? Accessible.ListItem : Accessible.Button
            Accessible.name: [name, me ? qsTr("you") : "", talking ? qsTr("speaking") : "",
                              muted ? qsTr("muted") : "", deafened ? qsTr("deafened") : "",
                              silenced ? qsTr("muted for you") : ""].filter(s => s.length > 0).join(", ")
            Accessible.description: me ? "" : qsTr("Touch and hold for their volume")
            Accessible.onPressAction: if (!me) openVolume()

            // Someone else: a long press opens their volume and mute (the
            // desktop's peer menu).
            Rectangle {
                anchors.fill: parent
                color: !person.me && personTap.pressed ? Theme.tint1 : "transparent"
                Behavior on color { ColorAnimation { duration: Theme.dur1 } }
            }
            TapHandler {
                id: personTap
                enabled: !person.me
                onLongPressed: person.openVolume()
            }

            Avatar {
                id: face
                x: 16
                anchors.verticalCenter: parent.verticalCenter
                size: 40
                initials: person.initials.length > 0 ? person.initials : person.name
                source: person.avatar
                // The speaking ring: 2 px talk, 60 ms on and 220 ms off.
                Rectangle {
                    anchors.fill: parent
                    color: "transparent"
                    radius: Theme.radius
                    border.width: 2
                    border.color: Theme.talk
                    opacity: person.talking ? 1 : 0
                    Behavior on opacity { NumberAnimation { duration: person.talking ? Theme.speakOn : Theme.speakOff } }
                }
            }
            Text {
                anchors.left: face.right
                anchors.leftMargin: 12
                anchors.right: glyphs.left
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: person.me ? qsTr("%1 (you)").arg(person.name) : person.name
                elide: Text.ElideRight
                color: person.talking || person.me ? Theme.ink1 : Theme.ink2
                font: Theme.type.rowUnread
            }
            Row {
                id: glyphs
                anchors.right: talkLed.left
                anchors.rightMargin: 12
                anchors.verticalCenter: parent.verticalCenter
                spacing: 8
                Icon {
                    visible: person.muted && !person.deafened
                    name: "mic"
                    variant: "off"
                    size: Theme.iconMd
                    color: Theme.mutedState
                }
                Icon {
                    visible: person.deafened
                    name: "deafen"
                    variant: "off"
                    size: Theme.iconMd
                    color: Theme.mutedState
                }
                // Muted for us only.
                Icon {
                    visible: person.silenced
                    name: "speakerOff"
                    size: Theme.iconMd
                    color: Theme.mutedState
                }
            }
            Led {
                id: talkLed
                anchors.right: parent.right
                anchors.rightMargin: 20
                anchors.verticalCenter: parent.verticalCenter
                lit: person.talking
                color: Theme.talk
            }
        }
    }

    // Ringing them: who, with the ringing ring, until they answer. In the
    // room between the call's strips and the dock, so it never sits on
    // either: the avatar gives way when that room is short (landscape,
    // large text), and what still does not fit is cut at the dock.
    Item {
        id: ringing
        visible: root.ringingOut
        anchors.top: trouble.bottom
        anchors.bottom: dock.top
        anchors.bottomMargin: listen.barSpace
        x: root.leftInset
        width: parent.width - root.leftInset - root.rightInset
        clip: true
        readonly property real faceSize: Math.max(48, Math.min(96,
            Math.floor(height - ringName.implicitHeight - ringColumn.spacing - 16 - 16)))
        Column {
            id: ringColumn
            anchors.horizontalCenter: parent.horizontalCenter
            y: Math.max(8, Math.min(56, Math.round((ringing.height - height) / 2)))
            width: parent.width - 48
            spacing: 16
            Item {
                anchors.horizontalCenter: parent.horizontalCenter
                width: ringing.faceSize + 16
                height: ringing.faceSize + 16
                Avatar {
                    id: ringFace
                    anchors.centerIn: parent
                    size: ringing.faceSize
                    initials: dmCall.remote.name ?? ""
                    source: dmCall.remote.avatar ?? ""
                }
                Rectangle {
                    anchors.centerIn: ringFace
                    width: ringing.faceSize + 16
                    height: ringing.faceSize + 16
                    radius: Theme.radius + 4
                    color: "transparent"
                    border.width: 2
                    border.color: Theme.talk
                    SequentialAnimation on opacity {
                        running: root.ringingOut && !Theme.reducedMotion
                        loops: Animation.Infinite
                        OpacityAnimator { from: 1; to: 0.15; duration: 900; easing.type: Easing.InOutSine }
                        OpacityAnimator { from: 0.15; to: 1; duration: 900; easing.type: Easing.InOutSine }
                    }
                }
            }
            Text {
                id: ringName
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                maximumLineCount: 2
                elide: Text.ElideRight
                text: qsTr("Ringing %1").arg(dmCall.remote.name ?? "")
                color: Theme.ink1
                font: Theme.type.pageTitle
            }
        }
    }

    // The dock: the call's controls, in this one place.
    Rectangle {
        id: dock
        anchors.bottom: parent.bottom
        width: parent.width
        height: 72 + root.bottomInset
        color: Theme.ply2

        Rectangle {
            width: parent.width
            height: 1
            color: Theme.line
        }
        Row {
            id: keys
            anchors.horizontalCenter: parent.horizontalCenter
            y: 12
            // Up to nine keys, 8 px in from each side; closer together on a
            // narrow phone, and smaller (36 at the least, 360 dp holds nine)
            // when they would not fit at 48. Under a finger a key answers
            // within 48 around its centre (IconKey).
            readonly property int count: flipKey.visible ? 9 : 8
            readonly property real room: root.width - root.leftInset - root.rightInset - 16
            readonly property int key: Math.max(36, Math.min(48, Math.floor((room - (count - 1) * 4) / count)))
            spacing: Math.max(2, Math.min(16, Math.floor((room - count * key) / (count - 1))))
            visible: root.inCall

            IconKey {
                size: keys.key
                hitWidth: keys.key + keys.spacing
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
                size: keys.key
                hitWidth: keys.key + keys.spacing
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
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "camera"
                tone: CameraLink.on ? "live" : "rest"
                tip: CameraLink.on ? qsTr("Turn off camera") : qsTr("Turn on camera")
                Accessible.name: tip
                Accessible.checkable: true
                Accessible.checked: CameraLink.on
                onClicked: {
                    Native.haptic(Native.Tick)
                    ShellState.toggleCamera()
                }
            }
            IconKey {
                id: flipKey
                visible: CameraLink.on
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "refresh"
                tone: "rest"
                tip: Native.cameraFront ? qsTr("Switch to the back camera") : qsTr("Switch to the front camera")
                Accessible.name: tip
                onClicked: {
                    Native.haptic(Native.Tick)
                    Native.flipCamera()
                }
            }
            IconKey {
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "screenShare"
                tone: ShareLink.on ? "live" : "rest"
                tip: ShareLink.on ? qsTr("Stop sharing") : qsTr("Share screen")
                Accessible.name: tip
                Accessible.checkable: true
                Accessible.checked: ShareLink.on
                onClicked: {
                    Native.haptic(Native.Tick)
                    ShellState.toggleShare()
                }
            }
            IconKey {
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: root.routeIcon(root.route ? root.route.id : "speaker")
                tone: "rest"
                enabled: Native.audioRoutes.length > 1
                opacity: enabled ? 1 : 0.45
                tip: root.route ? qsTr("Audio: %1").arg(root.route.name) : qsTr("Audio output")
                onClicked: routes.open()
            }
            IconKey {
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "soundboard"
                tone: soundboard.item && soundboard.item.up ? "toggled" : "rest"
                tip: qsTr("Soundboard")
                Accessible.name: tip
                onClicked: {
                    Native.haptic(Native.Tick)
                    soundboard.active = true
                    soundboard.item.open()
                }
            }
            IconKey {
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "more"
                tone: layoutSheet.up ? "toggled" : "rest"
                tip: qsTr("More options")
                Accessible.name: tip
                onClicked: {
                    Native.haptic(Native.Tick)
                    layoutSheet.open()
                }
            }
            IconKey {
                id: leaveKey
                size: keys.key
                hitWidth: keys.key + keys.spacing
                iconName: "disconnect"
                tip: qsTr("Leave")
                plateInk: Theme.dangerFillInk
                background: Rectangle {
                    radius: Theme.radius
                    color: Theme.dangerFill
                    Rectangle {
                        anchors.fill: parent
                        radius: Theme.radius
                        color: Theme.dangerFillInk
                        opacity: leaveKey.down ? 0.14 : 0
                    }
                }
                onClicked: root.leave()
            }
        }
        // Ours ringing them: Cancel.
        IconKey {
            id: cancelKey
            visible: root.ringingOut
            anchors.horizontalCenter: parent.horizontalCenter
            y: 12
            size: 48
            iconName: "disconnect"
            tip: qsTr("Cancel call")
            Accessible.name: tip
            plateInk: Theme.dangerFillInk
            background: Rectangle {
                radius: Theme.radius
                color: Theme.dangerFill
                Rectangle {
                    anchors.fill: parent
                    radius: Theme.radius
                    color: Theme.dangerFillInk
                    opacity: cancelKey.down ? 0.14 : 0
                }
            }
            onClicked: {
                Native.haptic(Native.Confirm)
                dmCall.cancel()
            }
        }
        // A call that failed: nothing to control, one way out.
        KitButton {
            visible: !root.active
            anchors.horizontalCenter: parent.horizontalCenter
            y: 16
            text: qsTr("Close")
            onClicked: root.closeRequested()
        }
    }

    // The soundboard (SoundboardSheet), made on first use.
    Loader {
        id: soundboard
        anchors.fill: parent
        z: 100
        active: false
        sourceComponent: SoundboardSheet {
            onListenTogether: listen.open()
        }
    }

    // Listen Together: a bar over the dock while the room plays, and its
    // sheet (ListenTogetherSheet).
    ListenTogetherSheet {
        id: listen
        anchors.fill: parent
        z: 99
        shown: root.inCall
        dockHeight: dock.height
    }

    // Bumped by each per-person volume or mute change, so what shows them
    // reads them again.
    property int peersRevision: 0

    // Someone's volume (0-200 %, a tick at 100 %) and our local mute for
    // them, both kept for later calls (the desktop's peer menu: "User
    // volume", "Mute"), and for a moderator "Move to" (MoveTargetRows).
    // The slider is heard as it moves and saved on release.
    BottomSheet {
        id: peerSheet
        property string userId: ""
        property string name: ""
        readonly property int volume: root.peersRevision >= 0 && userId.length > 0 ? Math.max(0, Voice.peerVolume(userId)) : 100
        readonly property bool silenced: root.peersRevision >= 0 && userId.length > 0 && Voice.peerMuted(userId)
        function show(userId, name) {
            peerSheet.userId = userId
            peerSheet.name = name
            peerSheet.open()
        }
        anchors.fill: parent
        title: name
        contentHeight: peerColumn.implicitHeight
        onClosed: userId = ""

        Column {
            id: peerColumn
            width: parent.width
            bottomPadding: 8

            Item {
                width: parent.width
                height: 32
                Text {
                    x: 16
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: qsTr("User volume")
                    color: Theme.ink2
                    font: Theme.type.captionStrong
                }
                Text {
                    anchors.right: parent.right
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: qsTr("%1%").arg(Math.round(volumeRange.pressed ? volumeRange.value : peerSheet.volume))
                    color: peerSheet.silenced ? Theme.ink3 : Theme.ink1
                    font: Theme.type.num
                }
            }
            T.Slider {
                id: volumeRange
                x: 16
                width: parent.width - 32
                height: 48
                from: 0
                to: 200
                stepSize: 1
                snapMode: T.Slider.SnapAlways
                opacity: peerSheet.silenced ? 0.45 : 1
                Accessible.role: Accessible.Slider
                Accessible.name: qsTr("Volume for %1").arg(peerSheet.name)
                Accessible.description: qsTr("%1%").arg(Math.round(value))
                Binding on value {
                    when: !volumeRange.pressed
                    value: Math.min(200, peerSheet.volume)
                    restoreMode: Binding.RestoreNone
                }
                // Near 100 % a drag lands on it.
                function snapped(v) {
                    return Math.abs(v - 100) <= 4 ? 100 : Math.round(v)
                }
                onMoved: {
                    const v = snapped(value)
                    if (v !== Math.round(value))
                        value = v
                    Voice.previewPeerVolume(peerSheet.userId, v)
                }
                onPressedChanged: {
                    if (pressed || peerSheet.userId.length === 0)
                        return
                    Native.haptic(Native.Tick)
                    Voice.setPeerVolume(peerSheet.userId, snapped(value))
                    root.peersRevision += 1
                }
                background: Rectangle {
                    x: volumeRange.leftPadding
                    y: (volumeRange.height - height) / 2
                    width: volumeRange.availableWidth
                    height: 6
                    radius: 1
                    color: Theme.tint3
                    Rectangle {
                        width: volumeRange.visualPosition * parent.width
                        height: parent.height
                        radius: 1
                        color: Theme.accentInk
                    }
                    // 100 %.
                    Rectangle {
                        x: parent.width / 2 - 1
                        y: -4
                        width: 2
                        height: parent.height + 8
                        color: Theme.ink3
                    }
                }
                handle: Rectangle {
                    x: volumeRange.leftPadding + volumeRange.visualPosition * (volumeRange.availableWidth - width)
                    y: (volumeRange.height - height) / 2
                    width: 14
                    height: 30
                    radius: Theme.radius
                    color: Theme.ink1
                }
            }
            // Mute, for us only.
            Item {
                width: parent.width
                height: Math.max(Theme.controlLg, muteWords.implicitHeight + 16)
                Accessible.role: Accessible.CheckBox
                Accessible.name: qsTr("Mute")
                Accessible.description: muteHint.text
                Accessible.checkable: true
                Accessible.checked: peerSheet.silenced
                Accessible.onPressAction: muteSwitch.clicked()
                Column {
                    id: muteWords
                    anchors.left: parent.left
                    anchors.leftMargin: 16
                    anchors.right: muteSwitch.left
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text {
                        width: parent.width
                        textFormat: Text.PlainText
                        text: qsTr("Mute")
                        color: Theme.ink1
                        font: Theme.type.setting
                    }
                    Text {
                        id: muteHint
                        width: parent.width
                        wrapMode: Text.Wrap
                        textFormat: Text.PlainText
                        text: qsTr("Only you stop hearing them.")
                        color: Theme.ink3
                        font: Theme.type.description
                    }
                }
                TapHandler { onTapped: muteSwitch.clicked() }
                SettingSwitch {
                    id: muteSwitch
                    anchors.right: parent.right
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    checked: peerSheet.silenced
                    Accessible.ignored: true
                    onClicked: {
                        Native.haptic(Native.Tick)
                        Voice.setPeerMuted(peerSheet.userId, !peerSheet.silenced)
                        root.peersRevision += 1
                    }
                }
            }
            // A moderator moves them to another voice channel.
            MoveTargetRows {
                userId: peerSheet.userId
                channelId: Voice.channelId
                shown: peerSheet.up
                onMoved: peerSheet.close()
            }
        }
    }

    // More options: the layout and who it shows; every row changes a
    // setting in place and leaves the sheet open.
    CallLayoutSheet {
        id: layoutSheet
        anchors.fill: parent
        layoutMode: root.callLayout
        showAudio: root.showAudioTiles
        showOwn: root.showOwnTile
        anyVideo: root.anyVideo
        onLayoutChosen: mode => root.setCallSetting("callLayout", mode)
        onShowAudioToggled: on => root.setCallSetting("callShowAudioTiles", on ? 1 : 0)
        onShowOwnToggled: on => root.setCallSetting("callShowOwnTile", on ? 1 : 0)
    }

    // Where the call plays (and which mic it uses): the system's routes.
    BottomSheet {
        id: routes
        anchors.fill: parent
        title: qsTr("Audio output")
        contentHeight: routeColumn.implicitHeight

        Column {
            id: routeColumn
            width: parent.width
            bottomPadding: 8
            Repeater {
                model: Native.audioRoutes
                SheetRow {
                    id: routeRow
                    required property var modelData
                    text: modelData.name
                    iconName: root.routeIcon(modelData.id)
                    hint: modelData.active ? qsTr("In use") : ""
                    onTriggered: {
                        Native.haptic(Native.Tick)
                        Native.setAudioRoute(routeRow.modelData.id)
                        routes.close()
                    }
                }
            }
        }
    }
}
