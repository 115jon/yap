pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import Yap.Platform
import Yap.Ui

// The call's video at phone size (the desktop's stage and grid,
// VoiceGrid.tsx): everyone else's camera that is on, every share, our own
// camera's self-view (from the tap that turns it on, mirrored for the
// front camera) and our own share as it is sent, as tiles from the shared
// VoiceTileModel, in the layout the More options sheet sets (CallLayout,
// shared with the desktop's call view, VoiceView.qml): Grid, two to a row
// at 16:9 (one to a row while a portrait phone has one or two), Speaker,
// whoever is talking on stage with the rest in a strip (alone, our own
// tile), or Mosaic, every tile edge to edge over the room the list has.
// A tap puts a tile on stage, full width above the rest (Grid: the rest
// below it, else in the strip), and a second tap takes it off; picking a
// layout takes it off too (`clearStage`). A stage with a strip takes the
// room the list has, as a Mosaic does. A camera is cropped to its tile, a
// share letterboxed on black. A share
// nobody here watches yet shows its owner's still under a scrim with
// Watch; a watched one has a key to stop, and ours a key to stop sharing.
// Our camera's tile has the key that flips it; a muted person's nameplate
// says so; a long press on someone else asks for their volume
// (`peerRequested`).
// The roster below still lists everyone; nothing shows here until a video
// does, then the tiles are everyone, or only those with video (`showAudio`)
// and without ours (`showOwn`). What is pulled, at which
// layer, follows each tile's size (seams/VideoSurface.qml).
Item {
    id: root

    // The More options sheet's choices (CallPage reads them from the voice
    // settings): `grid`, `speaker` or `mosaic`; the filters.
    property string layoutMode: "grid"
    property bool showAudio: true
    property bool showOwn: true
    // The page is taller than wide (the Grid's one tile to a row).
    property bool portrait: true
    // The tile on stage (`person:<seat>`, `screen:<seat>`) by a tap, or none.
    property string staged: ""
    readonly property real gap: 8

    // A long press on someone else's tile: their volume (the roster's long
    // press; the page opens the one sheet for both).
    signal peerRequested(string memberId, string name)

    // A key on a tile's picture (stop sharing, stop watching, flip the
    // camera): 32 at the tile's top trailing corner, white on the
    // nameplate's dark chip, so it reads over any picture in both themes.
    component MediaKey: IconKey {
        id: mediaKey
        anchors.top: parent.top
        anchors.right: parent.right
        // 8 in: the tile clips, and the 48 answer reaches 8 past the face.
        anchors.margins: 8
        size: 32
        tone: "onMedia"
        background: Rectangle {
            radius: Theme.radius
            color: Qt.rgba(0, 0, 0, mediaKey.down ? 0.78 : 0.6)
        }
    }
    // The height the list has for video (0: by width alone). A tile and the
    // stage are never taller than it, down to a floor, so a landscape phone
    // sees one whole; a wider row then holds three, and the rows below stay
    // a scroll away.
    property real maxStage: 0
    readonly property real fitHeight: maxStage > 0 ? Math.max(96, Math.round(maxStage)) : 0
    // The Grid: one tile to a row while a portrait phone shows one or two
    // (two half-width tiles leave most of the page empty), else two.
    readonly property bool oneUp: portrait && count <= 2
    readonly property real cell: {
        const most = oneUp ? width : Math.floor((width - gap) / 2)
        return fitHeight > 0 ? Math.min(most, Math.round(fitHeight * 16 / 9)) : most
    }
    // The stage. With a strip (Speaker, a tap in Mosaic) it takes the room
    // the list has above the strip, full width, so no row of the roster is
    // cut at the foot; the Grid's is 16:9, as its cells are.
    readonly property real stripRoom: useStrip && others.length > 0 ? stripHeight + gap : 0
    readonly property real stageHeight: {
        const natural = Math.round(width * 9 / 16)
        if (fitHeight <= 0)
            return natural
        return useStrip ? Math.max(96, fitHeight - stripRoom) : Math.min(natural, fitHeight)
    }
    readonly property real stageWidth: useStrip ? width : Math.min(width, Math.round(stageHeight * 16 / 9))

    // The strip of the others under the stage (Speaker, and a tap's stage in
    // Mosaic), 16:9, and a Mosaic's room and seams (the desktop's 2 px).
    readonly property real stripHeight: 72
    readonly property real stripWidth: Math.round(stripHeight * 16 / 9)
    readonly property real mosaicHeight: fitHeight > 0 ? fitHeight : Math.round(width * 9 / 16 * 2)
    readonly property int mosaicGap: 2

    implicitHeight: count > 0 ? column.implicitHeight : 0
    visible: count > 0

    // The layout logic, shared with the desktop (filter, mosaic cells,
    // Speaker's follow).
    CallLayout { id: layout }

    // The call's tiles as plain rows, { tileId, kind, me, video, videoKey }
    // in model order, rebuilt (once per change burst) when a tile comes,
    // goes or turns its video on or off. Ours counts as video from the tap
    // that turns the camera on, before the call has pushed it (the share is
    // in the model while it is live).
    property var tileRows: []
    function rows(withSpeaking) {
        const out = []
        for (let i = 0; i < grid.count; ++i) {
            const o = grid.itemAt(i)
            if (!o)
                continue
            const wanted = o.me && o.kind === "person" && Voice.cameraWanted
            const row = {
                tileId: o.tileId,
                kind: o.kind,
                me: o.me,
                video: o.video || wanted,
                videoKey: o.videoKey.length > 0 ? o.videoKey : (wanted ? "pending" : "")
            }
            if (withSpeaking)
                row.speaking = o.speaking
            out.push(row)
        }
        return out
    }
    function refreshRows() {
        tileRows = rows(false)
        // A person coming or going: Speaker moves now.
        if (follower.running)
            followStep()
        syncStage()
    }
    Connections {
        target: Voice
        function onCameraWantedChanged() {
            Qt.callLater(root.refreshRows)
        }
    }

    // The tiles the layout shows ({ ids, index, count, anyVideo }); nothing
    // shows until a video does.
    readonly property var plan: layout.visibleTiles(tileRows, showAudio, showOwn)
    readonly property bool anyVideo: plan.anyVideo
    readonly property int count: anyVideo ? plan.count : 0
    // A tapped tile that is no longer shown (their video ended, a filter
    // took it) leaves the stage.
    onPlanChanged: {
        if (staged.length > 0 && (!plan.anyVideo || plan.index[staged] === undefined))
            staged = ""
    }
    // A new layout takes the tap's stage off, and so does picking the one
    // in use (the page calls this on every pick, as the desktop's menu does).
    onLayoutModeChanged: staged = ""
    function clearStage() {
        staged = ""
    }

    // Speaker: who is on stage follows the voices (CallLayout.speakerStep),
    // never us while someone else is here; it goes on under a tap's stage
    // (which wins), so taking that off lands on the current speaker.
    property var follow: layout.emptyFollow()
    function followStep() {
        follow = layout.speakerStep(follow, layout.speakerCandidates(rows(true), plan.ids), Date.now())
    }
    Timer {
        id: follower
        interval: 250
        repeat: true
        triggeredOnStart: true
        running: root.visible && root.layoutMode === "speaker"
        onRunningChanged: if (!running) root.follow = layout.emptyFollow()
        onTriggered: root.followStep()
    }
    // Nobody else to follow (alone in the call): our own tile takes the
    // stage, the camera before our share, so Speaker never looks like Grid.
    readonly property string soloStage: {
        if (layoutMode !== "speaker" || !anyVideo || layout.speakerCandidates(tileRows, plan.ids).length > 0)
            return ""
        const mine = tileRows.filter(r => r.me && plan.index[r.tileId] !== undefined && layout.hasVideo(r))
        const camera = mine.find(r => r.kind !== "screen")
        return camera ? camera.tileId : mine.length > 0 ? mine[0].tileId : ""
    }
    readonly property string autoStage: layoutMode === "speaker" && anyVideo
        ? (follow.current.length > 0 ? follow.current : soloStage) : ""
    readonly property string stageId: staged.length > 0 ? staged : autoStage
    readonly property bool hasStage: stageId.length > 0 && count > 0
    onStageIdChanged: Qt.callLater(root.syncStage)

    // The core pulls the stage's video at its best layer.
    property string coreStage: ""
    function syncStage() {
        let participant = ""
        if (stageId.length > 0) {
            for (let i = 0; i < grid.count; ++i) {
                const o = grid.itemAt(i)
                if (o && o.tileId === stageId)
                    participant = o.participantId
            }
        }
        if (participant !== coreStage) {
            coreStage = participant
            Voice.setStage(participant)
        }
    }
    function stage(tileId) {
        staged = tileId
    }
    Component.onDestruction: Voice.setStage("")

    // Where each tile goes: the others (all but the stage) in model order,
    // as grid cells, mosaic cells, or the strip's.
    readonly property var others: plan.ids.filter(id => id !== stageId)
    readonly property var otherIndex: {
        const index = {}
        others.forEach((id, i) => { index[id] = i })
        return index
    }
    readonly property bool useStrip: hasStage && layoutMode !== "grid"
    readonly property bool useMosaic: !hasStage && layoutMode === "mosaic"
    readonly property int cols: Math.max(1, Math.floor((width + gap) / (cell + gap)))
    readonly property real cellHeight: Math.round(cell * 9 / 16)
    readonly property var fit: layout.mosaicFit(width, mosaicHeight, others.length, mosaicGap)
    readonly property real cellsHeight: {
        if (useStrip || others.length === 0)
            return 0
        if (useMosaic)
            return mosaicHeight
        const lines = Math.ceil(others.length / cols)
        return lines * cellHeight + (lines - 1) * gap
    }
    readonly property var noRect: ({ x: 0, y: 0, width: 0, height: 0 })
    // Cell `i` of the others, in the cells' box.
    function cellRect(i) {
        if (i < 0 || useStrip)
            return noRect
        if (useMosaic)
            return layout.mosaicRect(i, others.length, fit, width, mosaicHeight, mosaicGap)
        return { x: (i % cols) * (cell + gap), y: Math.floor(i / cols) * (cellHeight + gap), width: cell, height: cellHeight }
    }

    Column {
        id: column
        width: root.width
        spacing: root.gap

        // The stage: the face of the tile on it, full width.
        Item {
            id: stageSlot
            width: parent.width
            height: root.hasStage ? root.stageHeight : 0
            visible: height > 0
        }

        // The others beside a stage that is not the Grid's: a strip that
        // scrolls sideways.
        Flickable {
            id: strip
            width: parent.width
            // None under a stage that holds the only tile.
            height: root.useStrip && root.others.length > 0 ? root.stripHeight : 0
            visible: height > 0
            clip: true
            contentWidth: stripContent.width
            contentHeight: height
            flickableDirection: Flickable.HorizontalFlick
            boundsBehavior: Flickable.StopAtBounds
            Item {
                id: stripContent
                width: Math.max(0, root.others.length * (root.stripWidth + root.gap) - root.gap)
                height: strip.height
            }
        }

        // Grid and Mosaic cells.
        Item {
            id: cells
            width: parent.width
            height: root.cellsHeight
            visible: height > 0

            Repeater {
                id: grid
                model: VoiceTileModel
                onCountChanged: Qt.callLater(root.refreshRows)

                // Each delegate is a slot, at its cell while it has one
                // (none while on the stage or in the strip, or filtered
                // out). Its face is what moves: to the stage or the strip,
                // so its video keeps playing across the move, and back into
                // its own slot after; the face's size follows where it is,
                // so the video is never hidden mid-move.
                delegate: Item {
                    id: tile

                    required property string tileId
                    required property string kind
                    required property string memberId
                    required property string participantId
                    required property string name
                    required property string initials
                    required property string avatar
                    required property bool muted
                    required property bool speaking
                    required property bool me
                    required property bool video
                    required property string videoKey
                    required property bool watching
                    required property string preview

                    readonly property bool screen: kind === "screen"
                    // The layout's pick; the stage is built whatever the
                    // filters say (the desktop's too).
                    readonly property bool shown: root.anyVideo
                        && (root.plan.index[tileId] !== undefined || tileId === root.stageId)
                    // Ours counts from the tap that turns the camera on.
                    readonly property bool cameraOn: video || (me && !screen && Voice.cameraWanted)
                    readonly property bool onStage: shown && root.stageId === tileId
                    readonly property int place: root.otherIndex[tileId] ?? -1
                    readonly property bool inStrip: shown && !onStage && root.useStrip && place >= 0
                    readonly property var rect: shown && !onStage && place >= 0 ? root.cellRect(place) : root.noRect
                    // Ours shows as it is sent; anyone else's once watched.
                    readonly property bool watchPrompt: screen && !me && !watching
                    readonly property bool showsVideo: shown && (screen || cameraOn) && videoKey.length > 0 && (!screen || me || watching)
                    readonly property bool playing: showsVideo && surface.item !== null && surface.item.hasFrame
                    readonly property bool talking: speaking && !muted
                    // A person whose mic is off (a share has no mic).
                    readonly property bool micOff: muted && !screen

                    onTileIdChanged: Qt.callLater(root.refreshRows)
                    onKindChanged: Qt.callLater(root.refreshRows)
                    onMeChanged: Qt.callLater(root.refreshRows)
                    onVideoChanged: Qt.callLater(root.refreshRows)
                    onVideoKeyChanged: Qt.callLater(root.refreshRows)
                    Component.onCompleted: Qt.callLater(root.refreshRows)

                    visible: shown
                    x: rect.x
                    y: rect.y
                    width: rect.width
                    height: rect.height

                    Rectangle {
                        id: face
                        parent: tile.onStage ? stageSlot : tile.inStrip ? stripContent : tile
                        visible: tile.shown
                        // Centred on the stage when it is narrower than the page.
                        x: tile.onStage ? Math.round((root.width - width) / 2)
                            : tile.inStrip ? tile.place * (root.stripWidth + root.gap) : 0
                        y: 0
                        width: tile.onStage ? root.stageWidth : tile.inStrip ? root.stripWidth : tile.width
                        height: tile.onStage ? root.stageHeight : tile.inStrip ? root.stripHeight : tile.height
                        radius: Theme.radius
                        color: tile.playing && tile.screen ? "black" : Theme.ply2
                        border.width: 1
                        border.color: tile.onStage ? Theme.accentInk : Theme.line
                        clip: true
                        readonly property real plateStrip: nameplate.height + 6
                        Accessible.role: Accessible.Button
                        Accessible.name: tile.screen ? (tile.me ? qsTr("Your screen") : qsTr("%1's screen").arg(tile.name))
                            : !tile.cameraOn ? (tile.me ? qsTr("%1 (you)").arg(tile.name) : tile.name)
                            : tile.me ? qsTr("Your camera") : qsTr("%1's camera").arg(tile.name)
                        Accessible.description: [tile.micOff ? qsTr("Muted") : "",
                            tile.me || tile.screen ? "" : qsTr("Touch and hold for their volume")]
                            .filter(s => s.length > 0).join(". ")

                        // Before the first frame, and for a share not watched:
                        // the owner's face, or their share's still.
                        // Centred above the nameplate's strip, not under it.
                        Avatar {
                            anchors.horizontalCenter: parent.horizontalCenter
                            y: Math.round((face.height - face.plateStrip - size) / 2)
                            visible: !tile.playing && !(tile.screen && tile.preview.length > 0)
                            size: Math.min(64, Math.round((face.height - face.plateStrip) * 0.6))
                            initials: tile.initials.length > 0 ? tile.initials : tile.name
                            source: tile.avatar
                        }
                        Image {
                            anchors.fill: parent
                            anchors.margins: 1
                            visible: tile.screen && !tile.playing && tile.preview.length > 0
                            source: visible ? tile.preview : ""
                            fillMode: Image.PreserveAspectCrop
                            asynchronous: false
                            cache: false
                            retainWhileLoading: true
                            Accessible.ignored: true
                        }
                        Rectangle {
                            anchors.fill: parent
                            anchors.margins: 1
                            visible: tile.watchPrompt
                            color: Theme.ply2
                            opacity: 0.85
                        }

                        Loader {
                            id: surface
                            anchors.fill: parent
                            anchors.margins: 1
                            active: tile.showsVideo
                            sourceComponent: VideoSurface {
                                videoKey: tile.videoKey
                                crop: !tile.screen
                                // As a mirror shows us; everyone else sees
                                // it the right way round.
                                mirror: tile.me && !tile.screen && Native.cameraFront
                            }
                        }
                        Spinner {
                            anchors.centerIn: parent
                            running: tile.showsVideo && !tile.playing
                            onMedia: true
                        }

                        TapHandler {
                            onTapped: {
                                Native.haptic(Native.Tick)
                                if (root.staged === tile.tileId)
                                    root.stage("")
                                else
                                    root.stage(tile.tileId)
                            }
                            // Someone else: their volume (no tap follows a
                            // long press).
                            onLongPressed: {
                                if (!tile.me && !tile.screen)
                                    root.peerRequested(tile.memberId, tile.name)
                            }
                        }

                        // A share nobody here watches: Watch. Above the nameplate's
                        // strip, never on it; on a tile too short for the line and
                        // the key both, the key alone (the plate names the owner).
                        Column {
                            id: watchPrompt
                            visible: tile.watchPrompt
                            readonly property real room: face.height - face.plateStrip - 8
                            readonly property bool roomy: room >= watchWords.implicitHeight + spacing + watchKey.implicitHeight
                            anchors.horizontalCenter: parent.horizontalCenter
                            y: Math.max(4, Math.round((face.height - face.plateStrip - height) / 2))
                            width: parent.width - 16
                            spacing: 6
                            Text {
                                id: watchWords
                                visible: watchPrompt.roomy
                                width: parent.width
                                horizontalAlignment: Text.AlignHCenter
                                elide: Text.ElideRight
                                textFormat: Text.PlainText
                                text: qsTr("%1 is sharing").arg(tile.name)
                                color: Theme.ink1
                                font: Theme.type.captionStrong
                            }
                            KitButton {
                                id: watchKey
                                anchors.horizontalCenter: parent.horizontalCenter
                                size: "sm"
                                iconName: "screenShare"
                                text: qsTr("Watch")
                                onClicked: {
                                    Native.haptic(Native.Tick)
                                    Voice.watch(tile.participantId, true)
                                }
                            }
                        }

                        // Our share: stop sharing.
                        MediaKey {
                            visible: tile.screen && tile.me && !tile.inStrip
                            iconName: "close"
                            tip: qsTr("Stop sharing")
                            onClicked: {
                                Native.haptic(Native.Tick)
                                if (root.staged === tile.tileId)
                                    root.stage("")
                                Voice.stopShare()
                            }
                        }

                        // A watched share: stop watching.
                        MediaKey {
                            visible: tile.screen && !tile.me && tile.watching && !tile.inStrip
                            iconName: "close"
                            tip: qsTr("Stop watching")
                            onClicked: {
                                Native.haptic(Native.Tick)
                                if (root.staged === tile.tileId)
                                    root.stage("")
                                Voice.watch(tile.participantId, false)
                            }
                        }

                        // Our camera: the other one (front or back). On the
                        // tile it changes, not in the dock; not in the strip,
                        // where a tile is too small for a key.
                        MediaKey {
                            readonly property bool shown: tile.me && !tile.screen && tile.cameraOn && !tile.inStrip
                            visible: opacity > 0
                            opacity: shown ? 1 : 0
                            Behavior on opacity { NumberAnimation { duration: Theme.dur2 } }
                            iconName: "refresh"
                            tip: Native.cameraFront ? qsTr("Switch to the back camera") : qsTr("Switch to the front camera")
                            onClicked: {
                                Native.haptic(Native.Tick)
                                Native.flipCamera()
                            }
                        }

                        // The nameplate: the talk LED (a muted person: the
                        // mic-off glyph in its place) and the name on a dark
                        // chip. The chip is dark in both themes, so its inks are
                        // fixed: white, and the dark theme's muted-state red.
                        // The strip it takes at the foot is `plateStrip` (the
                        // Watch prompt stays above it).
                        Rectangle {
                            id: nameplate
                            x: 6
                            anchors.bottom: parent.bottom
                            anchors.bottomMargin: 6
                            width: Math.min(plate.implicitWidth + 12, parent.width - 12)
                            height: Math.max(22, plateName.implicitHeight + 6)
                            radius: Theme.radius
                            color: Qt.rgba(0, 0, 0, 0.6)
                            Row {
                                id: plate
                                x: 6
                                anchors.verticalCenter: parent.verticalCenter
                                spacing: 6
                                Item {
                                    id: plateState
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: tile.micOff ? Theme.iconSm : plateLed.width
                                    height: Theme.iconSm
                                    Led {
                                        id: plateLed
                                        anchors.centerIn: parent
                                        visible: !tile.micOff
                                        lit: tile.talking
                                        color: Theme.talk
                                    }
                                    Icon {
                                        anchors.centerIn: parent
                                        visible: tile.micOff
                                        name: "mic"
                                        variant: "off"
                                        size: Theme.iconSm
                                        color: "#ff6b6b"
                                    }
                                }
                                Text {
                                    id: plateName
                                    anchors.verticalCenter: parent.verticalCenter
                                    // Inside the chip: its 6 px sides and the Led.
                                    width: Math.max(0, Math.min(implicitWidth,
                                        face.width - 12 - 12 - plateState.width - plate.spacing))
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                    text: tile.name
                                    color: "white"
                                    font: Theme.type.captionStrong
                                }
                            }
                        }

                        // The speaking ring, as the roster's.
                        Rectangle {
                            anchors.fill: parent
                            color: "transparent"
                            radius: Theme.radius
                            border.width: 2
                            border.color: Theme.talk
                            opacity: tile.talking && !tile.screen ? 1 : 0
                            Behavior on opacity { NumberAnimation { duration: tile.talking ? Theme.speakOn : Theme.speakOff } }
                        }
                    }
                }
            }
        }
    }
}
