pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Templates as T
import Yap.Chrome
import com.yap.native
import Yap.Ui

// A voice channel's view. Before you join (voice/VoiceLanding.tsx): the
// still level meter, the channel, who is already in it and one Join key;
// nothing animates at rest. Joined (VoiceStage.tsx): the call's tiles in a
// fitted grid, or one tile on stage with everyone in a tray above the stage
// bar; the stage bar; fullscreen hides the rest of the shell.
Rectangle {
    id: root

    readonly property bool joined: Voice.channelId.length > 0 && Voice.channelId === Nav.voicePanelId
    readonly property int count: Nav.voicePanelCount
    // A tile on stage: the one clicked (pinned), else Speaker's speaker.
    readonly property bool focused: joined && ShellState.stageTile.length > 0
    // The More options menu's layout: grid, speaker or mosaic.
    readonly property string layoutMode: Audio.callLayout === "speaker" || Audio.callLayout === "mosaic"
        ? Audio.callLayout : "grid"
    // The tiles the layout shows ({ ids, index, count, anyVideo }).
    readonly property var shownTiles: callLayout.visibleTiles(tileRows, Audio.callShowAudioTiles, Audio.callShowOwnTile)
    // The call's tiles, { tileId, kind, me, video, videoKey }, in model
    // order; who is speaking is read when Speaker needs it.
    property var tileRows: []
    // Speaker's follow state (CallLayout.speakerStep).
    property var follow: callLayout.emptyFollow()
    // Our activity in this call (Daily Word takes the stage's place).
    readonly property string activity: joined ? (JSON.parse(Apps.state || "{}").activity ?? "") : ""
    // The members tray above the stage bar while a tile is on stage (the
    // dock's "Hide members"; VoiceStage.tsx `showMembers`, on by default).
    property bool membersShown: true
    // The stage bar's height: the floating players keep 8 px above it
    // (VoiceControls.tsx `data-floating-avoid`). Nothing while not joined.
    readonly property real avoidBottom: dock.height

    function openPopover(loader, key) {
        loader.active = true
        if (loader.status === Loader.Ready)
            loader.item.openAt(key)
    }

    color: Theme.ply0

    // The stage and fullscreen belong to this call's view.
    onJoinedChanged: {
        if (!joined) {
            soundboardPopup.item?.close()
            listenPopup.item?.close()
            activitiesPopup.item?.close()
            layoutMenu.item?.close()
            ShellState.focusedTile = ""
            ShellState.stageFullscreen = false
        }
    }
    Component.onDestruction: {
        ShellState.focusedTile = ""
        ShellState.autoStageTile = ""
        ShellState.stageFullscreen = false
        ShellState.stageParticipant = ""
        Voice.setStage("")
    }
    onFocusedChanged: {
        if (!focused) {
            ShellState.stageParticipant = ""
            ShellState.stageLabel = ""
            ShellState.stageName = ""
            ShellState.stageAvatar = ""
            ShellState.stageLive = false
            ShellState.stageQuality = ""
            ShellState.stageRemoteStream = false
        }
    }
    // Whose share audio is audible: the participant the user pinned. Speaker's
    // pick is only shown, never made audible (the audio is a choice to watch).
    function syncStageAudio() {
        Voice.setStage(ShellState.focusedTile.length > 0 ? ShellState.stageParticipant : "")
    }
    Connections {
        target: ShellState
        function onStageParticipantChanged() { root.syncStageAudio() }
        // After the stage's slot has followed the pin.
        function onFocusedTileChanged() { Qt.callLater(root.syncStageAudio) }
    }
    Shortcut {
        enabled: ShellState.stageFullscreen
        sequence: "Escape"
        onActivated: ShellState.stageFullscreen = false
    }

    // Header: 48, the channel glyph at 20 in ink-3, Bricolage 18/800.
    Item {
        id: header
        width: parent.width
        height: Theme.header
        Row {
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8
            Icon {
                anchors.verticalCenter: parent.verticalCenter
                name: "voiceChannel"
                size: Theme.iconLg
                color: Theme.ink3
            }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: Nav.voicePanelName
                color: Theme.ink1
                font: Theme.type.columnTitle
            }
            // The connection word (StreamingStatsPanel.tsx): opens the voice
            // details (VoiceDetailsPanel.tsx).
            Rectangle {
                id: detailsKey
                visible: root.joined
                anchors.verticalCenter: parent.verticalCenter
                width: detailsLabel.implicitWidth + 16
                height: 28
                radius: Theme.radius
                color: detailsHover.hovered ? Theme.tint1 : "transparent"
                EaseColor on color {}
                activeFocusOnTab: true
                Accessible.role: Accessible.Button
                Accessible.name: qsTr("Voice details")
                PopupToggle { id: detailsToggle; popup: details }
                function toggleDetails() { detailsToggle.click(() => details.toggleAt(detailsKey)) }
                Keys.onSpacePressed: toggleDetails()
                LedLabel {
                    id: detailsLabel
                    anchors.centerIn: parent
                    text: Voice.live ? qsTr("Connected") : (Voice.status || qsTr("Connecting"))
                    ledState: Voice.live ? "talk" : "idle"
                }
                HoverHandler { id: detailsHover; cursorShape: Qt.PointingHandCursor }
                TapHandler {
                    onPressedChanged: pressed ? detailsToggle.press() : detailsToggle.release()
                    onCanceled: detailsToggle.cancel()
                    onTapped: detailsKey.toggleDetails()
                }
            }
            // On stage: who, and Live for media (VoiceHeader.tsx).
            Rectangle {
                visible: root.focused
                anchors.verticalCenter: parent.verticalCenter
                width: 1
                height: 16
                color: Theme.lineStrong
            }
            Avatar {
                visible: root.focused
                anchors.verticalCenter: parent.verticalCenter
                size: 20
                initials: ShellState.stageName
                source: ShellState.stageAvatar
            }
            Text {
                visible: root.focused
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: ShellState.stageLabel
                color: Theme.ink1
                font.family: "Yap Bricolage Key Bold"
                font.pixelSize: 14
                font.weight: Font.Bold
            }
            // Its resolution and frame rate: text-num-xs, ink-3.
            Text {
                visible: root.focused && ShellState.stageLive && ShellState.stageQuality.length > 0
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: ShellState.stageQuality
                color: Theme.ink3
                font: Theme.type.numSm
            }
            Row {
                visible: root.focused && ShellState.stageLive
                anchors.verticalCenter: parent.verticalCenter
                spacing: 6
                Led {
                    anchors.verticalCenter: parent.verticalCenter
                    color: Theme.live
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: qsTr("Live")
                    color: Theme.liveInk
                    font: Theme.type.captionStrong
                }
            }
        }
        // The channel's text chat beside the view (VoiceLanding.tsx "Show
        // chat", no tooltip; VoiceHeader.tsx the "Chat" tooltip), hidden
        // while it is open.
        IconKey {
            id: chatKey
            visible: !Nav.voicePanelChat
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            size: 32
            tone: "muted"
            iconName: "chat"
            tip: root.joined ? qsTr("Chat") : ""
            tipSide: "bottom"
            Accessible.name: root.joined ? qsTr("Chat") : qsTr("Show chat")
            onClicked: Nav.showVoiceChat(true)
        }
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Theme.line
        }
    }

    ConnectionStrip {
        id: connection
        anchors.top: header.bottom
        width: parent.width
    }

    // The audio sentinels (RoomVoiceView.tsx, CallHealth): nothing goes out
    // from our unmuted mic, or nothing comes in while someone talks. Apart:
    // a muted mic is silent on purpose, and does not change what we hear.
    CallHealth {
        id: strip
        readonly property var calls: JSON.parse(Calls.view)
        anchors.top: connection.bottom
        width: parent.width
        micStalled: root.joined && !Voice.muted && strip.calls.micStalled === true
        inboundStalled: root.joined && strip.calls.inboundStalled === true
    }

    // Landing.
    Column {
        visible: !root.joined
        anchors.centerIn: body
        width: Math.min(body.width - 48, 480)
        spacing: 16

        // DitherGlyph "voice", md (3 px cells).
        Image {
            anchors.horizontalCenter: parent.horizontalCenter
            width: 27 * 3
            height: 20 * 3
            smooth: false
            source: "image://dither/voice/" + Theme.hex(Theme.ink3) + "/" + Theme.hex(Theme.accentInk)
            Accessible.ignored: true
        }
        Column {
            width: parent.width
            spacing: 4
            Text {
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                text: Nav.voicePanelName
                color: Theme.ink1
                font: Theme.type.dialogTitle
                lineHeight: Theme.type.dialogTitleLine
                lineHeightMode: Text.FixedHeight
                Accessible.role: Accessible.Heading
            }
            Text {
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                text: root.count === 0 ? qsTr("No one's here yet. Join and the others will see you in the channel.")
                    : root.count === 1 ? qsTr("1 person is in voice.")
                    : qsTr("%1 people are in voice.").arg(root.count)
                color: Theme.ink2
                font: Theme.type.description
            }
        }

        // Who is already in: up to six, on ply-1 with a seam.
        Rectangle {
            visible: root.count > 0
            anchors.horizontalCenter: parent.horizontalCenter
            width: 280
            height: people.height + 8
            radius: Theme.radius
            color: Theme.ply1
            border.width: 1
            border.color: Theme.line
            Column {
                id: people
                x: 4
                y: 4
                width: parent.width - 8
                // Builds only the rows it shows: six at most.
                ListView {
                    width: parent.width
                    height: Math.min(root.count, 6) * 32
                    interactive: false
                    cacheBuffer: 0
                    model: VoiceRosterModel
                    delegate: LandingMember {
                        width: people.width
                        height: 32
                    }
                }
                Text {
                    visible: root.count > 6
                    height: 32
                    leftPadding: 8
                    verticalAlignment: Text.AlignVCenter
                    textFormat: Text.PlainText
                    text: qsTr("and %1 more").arg(root.count - 6)
                    color: Theme.ink3
                    font: Theme.type.caption
                }
            }
        }

        NotchedKey {
            anchors.horizontalCenter: parent.horizontalCenter
            text: qsTr("Join voice")
            // In another call already: VoiceSwitchModal.tsx asks first,
            // unless "Don't ask again" was ticked.
            onClicked: {
                if (Voice.channelId.length > 0 && Voice.channelId !== Nav.voicePanelId && !Desktop.skipVoiceSwitch)
                    ShellState.voiceSwitchRequested(Nav.voicePanelId, Nav.voicePanelName, false)
                else
                    Voice.join(Nav.voicePanelId)
            }
        }

        // Why the last join failed; the next join clears it.
        Row {
            visible: Voice.error.length > 0
            anchors.horizontalCenter: parent.horizontalCenter
            spacing: 8
            // On the first line, even when the reason wraps.
            Led {
                y: 6
                color: Theme.dangerInk
            }
            Text {
                width: Math.min(implicitWidth, 420)
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                text: Voice.error
                color: Theme.dangerInk
                font: Theme.type.description
                Accessible.role: Accessible.AlertMessage
            }
        }
    }

    // Joined: one tile per person, fitted to the stage (ShellState.fitGrid,
    // grid-columns.ts fitGrid).
    function fitGrid(width, height, count) {
        return ShellState.fitGrid(width, height, count)
    }

    // The stagger of tiles made together (a join's first fill): each one
    // 30 ms after the one before, the sixth and later with the fifth; a tile
    // made on its own (someone joining) enters at once.
    property double tileEnterAt: 0
    property int tileEnterRank: 0
    function tileEnterDelay() {
        const now = Date.now()
        root.tileEnterRank = now - root.tileEnterAt < 100 ? root.tileEnterRank + 1 : 0
        root.tileEnterAt = now
        return Math.min(root.tileEnterRank, 5) * Theme.tileStagger
    }

    // The layout logic (filter, mosaic cells, Speaker's follow).
    CallLayout { id: callLayout }

    // The call's tiles as plain rows, rebuilt (once per change burst) when
    // a tile comes, goes or turns its video on or off; speaking is not in
    // them, so talking does not refilter the tiles.
    function refreshRows() {
        const out = []
        for (let i = 0; i < rowSource.count; i++) {
            const o = rowSource.objectAt(i)
            if (o)
                out.push({ tileId: o.tileId, kind: o.kind, me: o.me, video: o.video, videoKey: o.videoKey })
        }
        root.tileRows = out
        // A staged speaker leaving or a person joining: Speaker moves now.
        if (speakerFollow.running)
            root.followStep()
    }
    // The rows with who is speaking now, for Speaker.
    function speakingRows() {
        const out = []
        for (let i = 0; i < rowSource.count; i++) {
            const o = rowSource.objectAt(i)
            if (o)
                out.push({ tileId: o.tileId, kind: o.kind, me: o.me, video: o.video, videoKey: o.videoKey, speaking: o.speaking })
        }
        return out
    }
    Instantiator {
        id: rowSource
        model: root.joined ? VoiceTileModel : null
        delegate: QtObject {
            required property string tileId
            required property string kind
            required property bool me
            required property bool video
            required property string videoKey
            required property bool speaking
            onTileIdChanged: Qt.callLater(root.refreshRows)
            onKindChanged: Qt.callLater(root.refreshRows)
            onMeChanged: Qt.callLater(root.refreshRows)
            onVideoChanged: Qt.callLater(root.refreshRows)
            onVideoKeyChanged: Qt.callLater(root.refreshRows)
        }
        onObjectAdded: Qt.callLater(root.refreshRows)
        onObjectRemoved: Qt.callLater(root.refreshRows)
    }

    // One step of Speaker's follow.
    function followStep() {
        root.follow = callLayout.speakerStep(root.follow,
            callLayout.speakerCandidates(root.speakingRows(), root.shownTiles.ids), Date.now())
    }
    // Speaker: who is on stage follows the voices (CallLayout.speakerStep),
    // never us; it goes on under a pin (which wins on stage), so unpinning
    // lands on the current speaker. Daily Word takes the stage's place.
    Timer {
        id: speakerFollow
        interval: 250
        repeat: true
        triggeredOnStart: true
        running: root.joined && root.visible && root.layoutMode === "speaker" && root.activity !== "wordle"
        onRunningChanged: if (!running) root.follow = callLayout.emptyFollow()
        onTriggered: root.followStep()
    }
    Binding {
        target: ShellState
        property: "autoStageTile"
        value: speakerFollow.running ? root.follow.current : ""
        restoreMode: Binding.RestoreNone
    }

    // A new layout fades the stage in (none under reduced motion).
    property real stageFade: 1
    onLayoutModeChanged: {
        if (!Theme.reducedMotion)
            stageFadeIn.restart()
    }
    NumberAnimation {
        id: stageFadeIn
        target: root
        property: "stageFade"
        from: 0
        to: 1
        duration: Theme.dur2
        easing.type: Easing.OutCubic
    }

    // Watch stream from the sidebar's card: once that share's tile is in
    // the call, it goes on stage (`attemptPendingStreamFocus`); given up
    // after 10 s.
    Timer {
        id: pendingFocus
        property int tries: 0
        interval: 200
        repeat: true
        running: root.joined && ShellState.pendingStreamTile.length > 0
        onRunningChanged: tries = 0
        onTriggered: {
            if (root.tileRows.some(r => r.tileId === ShellState.pendingStreamTile)) {
                ShellState.focusedTile = ShellState.pendingStreamTile
                ShellState.pendingStreamTile = ""
                return
            }
            if (++tries >= 50)
                ShellState.pendingStreamTile = ""
        }
    }

    Flickable {
        id: stage
        visible: root.joined && !root.focused && root.layoutMode !== "mosaic" && root.activity !== "wordle"
        opacity: root.stageFade
        anchors.fill: body
        anchors.margins: 16
        readonly property var fit: root.fitGrid(width, height, root.shownTiles.count)
        contentWidth: width
        contentHeight: Math.max(height, grid.height)
        interactive: fit.scrolls
        clip: fit.scrolls
        boundsBehavior: Flickable.StopAtBounds

        Grid {
            id: grid
            anchors.horizontalCenter: parent.horizontalCenter
            y: stage.fit.scrolls ? 0 : Math.max(0, (stage.height - height) / 2)
            columns: stage.fit.cols
            spacing: 8
            // Tiles join with a staggered fade and grow (ParticipantCard.tsx),
            // which each tile plays itself (TileEnter): never the Grid's
            // populate/add, which a relayout cuts short (0.2.9's invisible
            // tiles). The web's glide of the others to new cells is not done:
            // a positioner's move also runs on every resize.
            Repeater {
                id: tiles
                model: root.joined && !root.focused && root.layoutMode !== "mosaic" ? VoiceTileModel : null
                delegate: VoiceTile {
                    id: tile
                    transform: Scale {
                        id: grow
                        origin.x: tile.width / 2
                        origin.y: tile.height / 2
                    }
                    TileEnter {
                        id: enter
                        target: tile
                        grow: grow
                    }
                    Component.onCompleted: enter.play(root.tileEnterDelay())
                    // Filtered out by the More options menu: the Grid skips
                    // an invisible tile.
                    shown: root.shownTiles.index[tileId] !== undefined
                    width: stage.fit.tileW
                    height: stage.fit.tileH !== undefined ? stage.fit.tileH : Math.round(stage.fit.tileW * 9 / 16)
                    solo: root.shownTiles.count === 1
                    // Scrolled out of the stage: its share still is not decoded.
                    inView: grid.y + y + height > stage.contentY && grid.y + y < stage.contentY + stage.height
                }
            }
        }
    }

    // Mosaic: the shown tiles edge to edge, 2 px apart and from the edge,
    // in the column count whose cells come closest to 16:9; a short last
    // row stretches its cells across the width.
    Item {
        id: mosaic
        visible: root.joined && !root.focused && root.layoutMode === "mosaic" && root.activity !== "wordle"
        opacity: root.stageFade
        anchors.fill: body
        anchors.margins: 2
        readonly property int gap: 2
        readonly property var fit: callLayout.mosaicFit(width, height, root.shownTiles.count, gap)
        Repeater {
            model: root.joined && !root.focused && root.layoutMode === "mosaic" ? VoiceTileModel : null
            delegate: VoiceTile {
                id: cell
                readonly property int slot: root.shownTiles.index[tileId] ?? -1
                readonly property var rect: slot >= 0
                    ? callLayout.mosaicRect(slot, root.shownTiles.count, mosaic.fit, mosaic.width, mosaic.height, mosaic.gap)
                    : ({ x: 0, y: 0, width: 0, height: 0 })
                transform: Scale {
                    id: cellGrow
                    origin.x: cell.width / 2
                    origin.y: cell.height / 2
                }
                TileEnter {
                    id: cellEnter
                    target: cell
                    grow: cellGrow
                }
                Component.onCompleted: cellEnter.play(root.tileEnterDelay())
                mosaic: true
                shown: slot >= 0
                x: rect.x
                y: rect.y
                width: rect.width
                height: rect.height
                solo: root.shownTiles.count === 1
            }
        }
    }

    // On stage: one slot per tile, only the one on stage built (pinned,
    // else Speaker's speaker). A pinned tile that goes away (their share
    // ended, they left) leaves the stage; Speaker moves on by itself.
    Item {
        id: focusArea
        visible: root.focused
        opacity: root.stageFade
        anchors.fill: body
        anchors.margins: 16
        Repeater {
            model: root.joined ? VoiceTileModel : null
            delegate: Loader {
                id: slot
                required property string tileId
                required property string kind
                required property string memberId
                required property string participantId
                required property string name
                required property string avatar
                required property string deco
                required property bool speaking
                required property bool me
                required property bool video
                required property string videoKey
                required property bool hasAudio
                required property string preview
                anchors.fill: parent
                active: tileId === ShellState.stageTile
                sourceComponent: FocusedStage { tile: slot }
            }
            onItemRemoved: (index, item) => {
                if (item.tileId === ShellState.focusedTile)
                    ShellState.focusedTile = ""
            }
        }
    }

    Item {
        id: body
        anchors.top: strip.bottom
        anchors.bottom: tray.top
        width: parent.width
    }

    Loader {
        anchors.fill: body
        active: root.activity === "wordle" && !root.focused
        sourceComponent: WordleStage {}
    }

    StickerOverlay {
        anchors.fill: body
        active: root.joined
        visible: root.joined
    }

    MembersTray {
        id: tray
        anchors.bottom: dock.top
        width: parent.width
        height: root.focused && root.membersShown ? implicitHeight : 0
        visible: root.focused && root.membersShown
        // The tile on stage is in the tray even when the filters hide it.
        shownIds: ShellState.stageTile.length > 0 && root.shownTiles.ids.indexOf(ShellState.stageTile) < 0
            ? root.shownTiles.ids.concat([ShellState.stageTile]) : root.shownTiles.ids
        z: 1
        Rectangle {
            anchors.fill: parent
            z: -1
            color: Theme.ply1
        }
    }

    // The stage bar (VoiceControls.tsx): ply-1 with a top seam, 48 px
    // square keys in the dock recipe (ui/dock.ts): camera, share, a
    // divider, activities, soundboard, GIF & sticker reactions (and Listen
    // Together, a native key), a divider, then Leave, the one solid danger
    // fill. Mic and deafen live on the account row, as on desktop web;
    // fullscreen hides that row, so the bar leads with them there
    // (VoiceControls.tsx `ownsMicDeafen`).
    Rectangle {
        id: dock
        anchors.bottom: parent.bottom
        width: parent.width
        height: root.joined ? 72 : 0
        visible: root.joined
        color: Theme.ply1
        Rectangle { width: parent.width; height: 1; color: Theme.line }
        Row {
            anchors.centerIn: parent
            spacing: 8
            IconKey {
                visible: ShellState.stageFullscreen
                size: 48
                iconName: "mic"
                tone: Voice.muted || Audio.noMicrophone ? "off" : "rest"
                enabled: !Audio.noMicrophone
                opacity: enabled ? 1 : 0.45
                tip: Audio.noMicrophone ? qsTr("No microphone detected")
                    : Voice.muted ? qsTr("Unmute") : qsTr("Mute")
                Accessible.checkable: true
                Accessible.checked: Voice.muted
                onClicked: Voice.requestMute(!Voice.muted)
            }
            IconKey {
                visible: ShellState.stageFullscreen
                size: 48
                iconName: "deafen"
                tone: Voice.deafened ? "off" : "rest"
                tip: Voice.deafened ? qsTr("Undeafen") : qsTr("Deafen")
                Accessible.checkable: true
                Accessible.checked: Voice.deafened
                onClicked: Voice.requestDeafen(!Voice.deafened)
            }
            IconKey {
                size: 48
                iconName: "camera"
                tone: Voice.cameraOn ? "live" : "rest"
                enabled: Camera.hasCamera
                opacity: enabled ? 1 : 0.45
                tip: !Camera.hasCamera ? qsTr("No camera detected")
                    : Voice.cameraOn ? qsTr("Turn off camera") : qsTr("Turn on camera")
                Accessible.checkable: true
                Accessible.checked: Voice.cameraOn
                onClicked: ShellState.toggleCamera()
            }
            IconKey {
                size: 48
                iconName: "screenShare"
                tone: Voice.sharing ? "live" : "rest"
                tip: Voice.sharing ? qsTr("Stop sharing") : qsTr("Share screen")
                Accessible.checkable: true
                Accessible.checked: Voice.sharing
                onClicked: ShellState.toggleShare()
            }
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 1
                height: 24
                color: Theme.line
            }
            IconKey {
                id: activitiesKey
                size: 48
                iconName: "activities"
                tone: root.activity.length > 0 ? "live" : activitiesPopup.item?.opened ? "toggled" : "rest"
                tip: qsTr("Activities")
                PopupToggle { id: activitiesToggle; popup: activitiesPopup.item }
                onPressed: activitiesToggle.press()
                onCanceled: activitiesToggle.cancel()
                onClicked: activitiesToggle.click(() => root.openPopover(activitiesPopup, activitiesKey))
            }
            IconKey {
                id: soundboardKey
                size: 48
                iconName: "soundboard"
                tone: soundboardPopup.item?.opened ? "toggled" : "rest"
                tip: qsTr("Soundboard")
                PopupToggle { id: soundboardToggle; popup: soundboardPopup.item }
                onPressed: soundboardToggle.press()
                onCanceled: soundboardToggle.cancel()
                onClicked: soundboardToggle.click(() => root.openPopover(soundboardPopup, soundboardKey))
            }
            IconKey {
                id: reactKey
                size: 48
                iconName: "sticker"
                tone: reactions.opened ? "toggled" : "rest"
                tip: qsTr("GIF & sticker reactions")
                PopupToggle { id: reactToggle; popup: reactions }
                onPressed: reactToggle.press()
                onCanceled: reactToggle.cancel()
                onClicked: reactToggle.click(() => reactions.openAt(reactKey))
            }
            IconKey {
                id: listenKey
                size: 48
                iconName: "music"
                tone: listenPopup.item?.opened ? "toggled" : "rest"
                tip: qsTr("Listen Together")
                PopupToggle { id: listenToggle; popup: listenPopup.item }
                onPressed: listenToggle.press()
                onCanceled: listenToggle.cancel()
                onClicked: listenToggle.click(() => root.openPopover(listenPopup, listenKey))
            }
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 1
                height: 24
                color: Theme.line
            }
            // Watching someone's share on stage: back to the grid.
            IconKey {
                visible: root.focused && ShellState.stageRemoteStream
                size: 48
                iconName: "streamOff"
                tone: "rest"
                tip: qsTr("Stop watching")
                onClicked: ShellState.focusedTile = ""
            }
            IconKey {
                id: leaveKey
                size: 48
                iconName: "disconnect"
                tip: qsTr("Leave call")
                onClicked: Voice.leave()
                background: Rectangle {
                    radius: Theme.radius
                    color: Theme.dangerFill
                    Rectangle {
                        anchors.fill: parent
                        radius: Theme.radius
                        color: Theme.dangerFillInk
                        opacity: leaveKey.down ? 0.14 : leaveKey.hovered ? 0.12 : 0
                    }
                }
                contentItem: Item {
                    Icon {
                        anchors.centerIn: parent
                        name: "disconnect"
                        size: Theme.iconXl
                        color: Theme.dangerFillInk
                    }
                }
            }
        }
        // Trailing (VoiceControls.tsx): More options (the layout), fullscreen,
        // then, with a tile on stage, "Hide members" / "Show members" last
        // (showMembersToggle).
        Row {
            anchors.right: parent.right
            anchors.rightMargin: 24
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8
            IconKey {
                id: layoutKey
                size: 48
                iconName: "more"
                tone: layoutMenu.item?.visible ? "toggled" : "rest"
                tip: qsTr("More options")
                Accessible.name: qsTr("More options")
                PopupToggle { id: layoutToggle; popup: layoutMenu.item }
                onPressed: layoutToggle.press()
                onCanceled: layoutToggle.cancel()
                onClicked: layoutToggle.click(() => root.openAbove(layoutMenu.load(), layoutKey))
            }
            IconKey {
                size: 48
                iconName: ShellState.stageFullscreen ? "minimize" : "maximize"
                tip: ShellState.stageFullscreen ? qsTr("Exit fullscreen") : qsTr("Fullscreen")
                onClicked: ShellState.stageFullscreen = !ShellState.stageFullscreen
            }
            IconKey {
                visible: root.focused
                size: 48
                iconName: "members"
                tone: root.membersShown ? "toggled" : "rest"
                tip: root.membersShown ? qsTr("Hide members") : qsTr("Show members")
                Accessible.checkable: true
                Accessible.checked: root.membersShown
                onClicked: root.membersShown = !root.membersShown
            }
        }
    }

    GifPicker {
        id: reactions
        voiceMode: true
        defaultMediaType: "stickers"
    }
    VoiceDetailsPopup { id: details }

    // A menu above its key, right edges aligned (CallPanel.qml openAbove):
    // its height is known only once its rows are laid out, so the position
    // follows it.
    function openAbove(menu, key) {
        if (!menu)
            return
        menu.parent = key
        menu.x = Qt.binding(() => key.width - menu.width)
        menu.y = Qt.binding(() => -menu.height - 8)
        menu.open()
    }
    // More options: the layout and who it shows. Every row changes a
    // setting in place and leaves the menu open; the choices are kept per
    // account (Audio's voice settings).
    LazyPopup {
        id: layoutMenu
        sourceComponent: MenuPanel {
            // Grown from the corner at its key.
            transformOrigin: T.Popup.BottomRight
            MenuLabel { text: qsTr("Layout") }
            MenuChoice {
                text: qsTr("Grid")
                selected: root.layoutMode === "grid"
                onActivated: { ShellState.focusedTile = ""; Audio.changeCallLayout("grid") }
            }
            MenuChoice {
                text: qsTr("Speaker")
                selected: root.layoutMode === "speaker"
                onActivated: { ShellState.focusedTile = ""; Audio.changeCallLayout("speaker") }
            }
            MenuChoice {
                text: qsTr("Mosaic")
                selected: root.layoutMode === "mosaic"
                onActivated: { ShellState.focusedTile = ""; Audio.changeCallLayout("mosaic") }
            }
            MenuRule {}
            MenuRow {
                text: qsTr("Show people without video")
                description: root.shownTiles.anyVideo ? "" : qsTr("Nobody has video on")
                switchable: true
                on: Audio.callShowAudioTiles
                onActivated: Audio.changeCallShowAudioTiles(!Audio.callShowAudioTiles)
            }
            MenuRow {
                text: qsTr("Show my own tile")
                switchable: true
                on: Audio.callShowOwnTile
                onActivated: Audio.changeCallShowOwnTile(!Audio.callShowOwnTile)
            }
        }
    }

    Loader {
        id: soundboardPopup
        active: false
        sourceComponent: SoundboardPicker {
            // VoiceDashboard.tsx openListenTogetherPicker: at the same key.
            onListenTogether: {
                listenPopup.active = true
                listenPopup.item?.openAt(soundboardKey)
            }
        }
    }
    Loader {
        id: listenPopup
        active: false
        sourceComponent: ListenPanel {}
    }
    Loader {
        id: activitiesPopup
        active: false
        sourceComponent: ActivitiesDialog {
            people: root.count
        }
    }
}
