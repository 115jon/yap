pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Templates as T
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The call, one stacked page (DESIGN.md "Mobile call screen"):
// - CallHeader: one bar with the channel, the call's state while it is not
//   settled (Connecting, Reconnecting, Ringing) and the channel's status
//   after, the vibe's thumb, and the link chip (the Connection sheet).
// - What is wrong, when something is (CallHealth).
// - Everyone in the call as rows (the desktop's occupant leaf at phone
//   size: square avatar with the 2 px talk ring, the name, the state
//   glyphs, the talk LED) under their cameras and shares and our own
//   self-view and our share's tile (CallVideo).
// - Listen Together's strip, attached above the dock while the room plays.
// - CallDock: mic, deafen, camera, More options, leave; a trailing rail on
//   a landscape phone. More options (CallLayoutSheet) holds the rest:
//   screen share, the camera's flip, where the call plays, the soundboard
//   (SoundboardSheet), Listen Together, the connection, the video's
//   layout, the channel's status and vibe.
// Opened by joining a voice channel in the drawer and from the drawer's
// call bar; Back leaves the page, not the call. A DM call is the same page
// under the other person's name; while ours rings them (no room joined
// yet) it shows them ringing, with Cancel call as its one key. Leave hangs
// a DM call up (the core's Calls.leave, which ends it).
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
    // A landscape phone: the dock is a rail at the trailing edge and the
    // header is 48, so the video keeps the height.
    readonly property bool rail: height < 480 && width > height
    // What it leaves free at its foot: the dock, or the inset beside the rail.
    readonly property real foot: rail ? bottomInset : dock.height
    // What the page's content leaves free at its trailing edge.
    readonly property real trailing: rail ? dock.width : rightInset
    // A list keeps its rows in place when its header or itself grows, which
    // would leave the video above the view. Both change in steps (the rows
    // above go, then the tile's cap), so each step asks; not under a finger.
    function showVideo() {
        if (videoShown && !roster.moving)
            Qt.callLater(root.videoToTop)
    }
    // positionViewAtBeginning stops at the header's edge, a top margin short
    // of the list's top: the video would sit against the line above it, and
    // the first row would show a sliver at the foot of a Mosaic.
    function videoToTop() {
        roster.positionViewAtBeginning()
        roster.contentY = roster.originY - roster.topMargin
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
    // A layout was picked in the More options sheet, the one in use too:
    // the tile a tap put on stage comes off (the desktop's menu does it).
    signal layoutPicked()
    // Someone's volume sheet, from a long press on their row or their tile.
    function openPeer(memberId, name) {
        Native.haptic(Native.LongPress)
        peerSheet.show(memberId, name)
    }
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
    // The link in a line, for the More options sheet.
    readonly property string linkLine: {
        if (!settled || quality.length === 0)
            return word
        const name = quality === "good" ? qsTr("Good link") : quality === "warn" ? qsTr("Weak link") : qsTr("Poor link")
        return rttMs > 0 ? qsTr("%1 \u00b7 %2 ms").arg(name).arg(rttMs) : name
    }
    // The voice channel's status and vibe, ours to change while we are in
    // it (the drawer's status line, at the call): the header's line and
    // thumb, and the More options sheet's Status and Vibe
    // (VoiceStatusSheet, through ShellState).
    readonly property bool statusEditable: inCall && !dmCallOn && calls.channelStatusEditable === true
    readonly property string statusText: inCall && !dmCallOn ? (calls.channelStatus ?? "") : ""
    VoiceStatusMedia {
        id: callVibe
        media: root.inCall && !root.dmCallOn ? (root.calls.channelStatusMedia ?? "") : ""
    }
    function editStatus(media) {
        if (statusEditable)
            ShellState.voiceStatusRequested(Voice.channelId, Voice.channelName, media, statusText)
    }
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

    // The route in use, for the More options sheet's key.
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

    CallHeader {
        id: header
        z: 1
        width: parent.width - (root.rail ? dock.width : 0)
        title: root.dmCallOn && (dmCall.remote.name ?? "").length > 0 ? dmCall.remote.name
            : Voice.channelName.length > 0 ? Voice.channelName : qsTr("Voice")
        word: root.word
        wordInk: root.wordInk
        wordLit: root.active || root.awaiting
        settled: root.settled
        status: root.statusText
        editable: root.statusEditable
        vibeUrl: callVibe.info.url
        vibeVideo: callVibe.info.video
        vibePlaying: root.visible && Qt.application.state === Qt.ApplicationActive
        linkShown: root.inCall && root.settled
        quality: root.quality
        rttMs: root.rttMs
        low: root.rail
        topInset: root.topInset
        leftInset: root.leftInset
        rightInset: root.rail ? 0 : root.rightInset
        onBackRequested: root.closeRequested()
        onStatusRequested: media => {
            Native.haptic(Native.Tick)
            root.editStatus(media)
        }
        onConnectionRequested: {
            Native.haptic(Native.Tick)
            connection.open()
        }
    }

    // What is wrong, when something is (CallHealth, shared with the
    // desktop): a failed call's reason, a camera or a screen share that
    // would not start,
    // the call reconnecting, audio that stopped flowing one way, a poor
    // link.
    CallHealth {
        id: trouble
        anchors.top: header.bottom
        width: parent.width - (root.rail ? dock.width : 0)
        wrap: true
        textFont: Theme.type.description
        leftInset: root.leftInset
        rightInset: root.rail ? 0 : root.rightInset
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
        anchors.bottom: parent.bottom
        // Above the dock (the page's foot beside the rail) and Listen
        // Together's strip: neither lies over a row or a feed.
        anchors.bottomMargin: root.foot + listen.barSpace
        x: root.leftInset
        width: parent.width - root.leftInset - root.trailing
        topMargin: 8
        bottomMargin: 8
        clip: true
        model: VoiceRosterModel
        // Cameras and shares above everyone (nothing until one is on).
        header: Item {
            id: videoHeader
            readonly property bool hasVideo: callVideo.count > 0
            // Under the video, before the first row.
            readonly property real foot: 8
            width: roster.width
            height: hasVideo ? callVideo.height + foot : 0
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
                x: 8
                width: parent.width - 16
                height: implicitHeight
                layoutMode: root.callLayout
                showAudio: root.showAudioTiles
                showOwn: root.showOwnTile
                portrait: root.height >= root.width
                // Tiles and the stage fit what the list shows; a Mosaic and
                // a stage with its strip take exactly that, down to the
                // list's foot, so the first row starts below the fold and
                // none is cut there.
                maxStage: Math.max(1, roster.height - roster.topMargin - videoHeader.foot)
                onPeerRequested: (memberId, name) => root.openPeer(memberId, name)
                Connections {
                    target: root
                    function onLayoutPicked() {
                        callVideo.clearStage()
                    }
                }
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
                root.openPeer(person.memberId, person.name)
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
        anchors.bottom: parent.bottom
        anchors.bottomMargin: root.foot + listen.barSpace
        x: root.leftInset
        width: parent.width - root.leftInset - root.trailing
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

    // The dock: the five keys a call needs under a thumb; the rest is in
    // More options.
    CallDock {
        id: dock
        mode: root.inCall ? "call" : root.ringingOut ? "ringing" : "ended"
        rail: root.rail
        moreOpen: layoutSheet.up
        topInset: root.topInset
        bottomInset: root.bottomInset
        leftInset: root.leftInset
        rightInset: root.rightInset
        onMoreRequested: layoutSheet.open()
        onLeaveRequested: root.leave()
        onCancelRequested: {
            Native.haptic(Native.Confirm)
            dmCall.cancel()
        }
        onCloseRequested: root.closeRequested()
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

    // Listen Together: a strip attached above the dock while the room
    // plays, and its sheet (ListenTogetherSheet).
    ListenTogetherSheet {
        id: listen
        anchors.fill: parent
        z: 99
        shown: root.inCall
        dockHeight: root.foot
        trailing: root.rail ? dock.width : 0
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

    // More options: what left the dock (share, flip, output, soundboard,
    // Listen Together, connection), the layout and who it shows, and the
    // channel's status and vibe. A key that changes something in place
    // leaves the sheet open; one with a sheet of its own closes this one
    // on the way.
    CallLayoutSheet {
        id: layoutSheet
        anchors.fill: parent
        layoutMode: root.callLayout
        showAudio: root.showAudioTiles
        showOwn: root.showOwnTile
        anyVideo: root.anyVideo
        sharing: ShareLink.on
        cameraOn: CameraLink.on
        cameraFront: Native.cameraFront
        routeName: root.route ? root.route.name : qsTr("Speaker")
        routeIcon: root.routeIcon(root.route ? root.route.id : "speaker")
        routeChoice: Native.audioRoutes.length > 1
        listenLine: listen.summary
        linkLine: root.linkLine
        editable: root.statusEditable
        status: root.statusText
        vibeSet: callVibe.info.url.length > 0
        onLayoutChosen: mode => {
            root.layoutPicked()
            // The rail ticked already.
            root.callSettings = root.parseSettings(Settings.setVoiceValue("callLayout", mode))
        }
        onShowAudioToggled: on => root.setCallSetting("callShowAudioTiles", on ? 1 : 0)
        onShowOwnToggled: on => root.setCallSetting("callShowOwnTile", on ? 1 : 0)
        onShareToggled: ShellState.toggleShare()
        onFlipRequested: Native.flipCamera()
        onRoutesRequested: {
            layoutSheet.close()
            routes.open()
        }
        onSoundboardRequested: {
            layoutSheet.close()
            soundboard.active = true
            soundboard.item.open()
        }
        onListenRequested: {
            layoutSheet.close()
            listen.open()
        }
        onConnectionRequested: {
            layoutSheet.close()
            connection.open()
        }
        onStatusRequested: media => {
            layoutSheet.close()
            root.editStatus(media)
        }
    }

    // The connection: the call's state and the link's numbers.
    CallConnectionSheet {
        id: connection
        anchors.fill: parent
        word: root.word
        wordInk: root.wordInk
        settled: root.settled
        stats: root.inCall && root.calls.stats ? root.calls.stats : null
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
