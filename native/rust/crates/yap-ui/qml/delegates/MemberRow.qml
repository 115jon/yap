import QtQuick
import Yap.Ui
import Yap.Platform

// A Talk Tree leaf (ui/tree.tsx, ChannelSidebar.tsx VoiceOccupantLeaf):
// someone in a voice channel, hung off the trunk that drops from the
// channel's glyph (x 18). Each leaf draws its 1 px guide segments: up to
// its middle, an 8 px tick to its LED node, and down unless it is last.
// The path to you is lit in `path`; your unlit node fills in `path`, and a
// talk LED (speaking) paints over it. Then a 24 px avatar, the name (ink-1
// for you and anyone speaking), and the 14 px state glyphs.
Item {
    id: root

    // The Yap user id, for their profile card (click) and call menu (right
    // click), and the voice channel they are in.
    property string userId
    property string channelId
    required property string name
    required property string avatar
    required property bool muted
    required property bool deafened
    required property bool speaking
    required property bool live
    // Camera on (`self_video`).
    property bool video: false
    // Their share's still (a data: URL), for the stream card.
    property string preview: ""
    // Their voice session is coming back (voice-presence.ts): the leaf at
    // half strength, its LED out.
    property bool reconnecting: false
    opacity: reconnecting ? 0.5 : 1
    required property bool me
    required property bool first
    required property bool last
    // 0 off, 1 the trunk passes here on its way to you, 2 you.
    required property int lit
    // The display-name style (ChannelSidebar.tsx UserDisplayName), or empty.
    property string nameStyle

    // Rows are 26 + the list's 2 px spacing, so leaves sit on a 28 px pitch.
    readonly property int guideX: 18
    readonly property int mid: height / 2
    // The first leaf's trunk reaches up past the 8 px stem under the glyph.
    readonly property int reach: first ? 8 + 2 : 2

    height: Theme.occupantRow - 2
    Accessible.role: Accessible.ListItem
    Accessible.name: [name, me ? qsTr("you") : "", speaking ? qsTr("speaking") : "",
                      muted ? qsTr("muted") : "", deafened ? qsTr("deafened") : ""].filter(s => s.length > 0).join(", ")

    // A click opens their profile card beside the row (the member list's
    // popout), a right click their call menu: ours too (PeerMenu's own
    // rows: Profile, Mute, Deafen, Leave call). The phone's drawer keeps
    // its long press for the sheet and has no popout.
    readonly property bool canOpen: root.userId.length > 0 && !Theme.touch
    function openProfile() {
        streamCard.item?.close()
        ShellState.showProfile(root.userId, root, "right")
    }
    function openMenu(at) {
        streamCard.item?.close()
        ShellState.showPeerMenu(root.userId, root.name, root, at, root.channelId)
    }
    // The keyboard's click and right click (the tree's roving focus).
    readonly property string toggleKey: "row:" + root.channelId + ":" + root.userId
    function activate() { if (root.canOpen) ShellState.profileToggle.clickAs(root.toggleKey, root.openProfile) }
    function openMenuAt() { if (root.canOpen) root.openMenu(Qt.point(0, root.height / 2)) }
    Accessible.onPressAction: root.activate()
    TapHandler {
        enabled: root.canOpen
        acceptedButtons: Qt.LeftButton
        onPressedChanged: pressed ? ShellState.profileToggle.pressAs(root.toggleKey) : ShellState.profileToggle.release()
        onCanceled: ShellState.profileToggle.cancel()
        onTapped: ShellState.profileToggle.clickAs(root.toggleKey, root.openProfile)
    }
    TapHandler {
        // Not under a finger: a touch carries no button, so its tap would
        // pass for a right click.
        enabled: root.canOpen
        acceptedButtons: Qt.RightButton
        // A touchscreen's tap carries no button: only the left tap's.
        acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad | PointerDevice.Stylus
        onTapped: eventPoint => root.openMenu(eventPoint.position)
    }
    // A finger's right click: a long press (the phone's drawer opens its
    // sheet on ShellState.peerMenuRequested).
    TapHandler {
        enabled: Theme.touch && !root.me && root.userId.length > 0
        onLongPressed: ShellState.showPeerMenu(root.userId, root.name, root, point.position, root.channelId)
    }

    // Guides: up, tick, down.
    Rectangle {
        x: root.guideX
        y: -root.reach
        width: 1
        height: root.mid + root.reach
        color: root.lit > 0 ? Theme.path : Theme.guide
    }
    Rectangle {
        x: root.guideX
        y: root.mid
        width: 8
        height: 1
        color: root.lit === 2 ? Theme.path : Theme.guide
    }
    Rectangle {
        visible: !root.last
        x: root.guideX
        y: root.mid
        width: 1
        height: root.height - root.mid
        color: root.lit === 1 ? Theme.path : Theme.guide
    }

    // Hover: the row's own box from the node on (OCCUPANT_ROW).
    Rectangle {
        x: 34
        width: parent.width - x
        height: parent.height
        radius: Theme.radius
        color: hover.hovered ? Theme.tint1 : "transparent"
        Behavior on color { ColorAnimation { duration: Theme.dur1 } }
    }

    // Node: the LED; yours fills in path while unlit.
    Led {
        x: root.guideX + 8
        anchors.verticalCenter: parent.verticalCenter
        lit: root.speaking && !root.muted && !root.deafened
        color: Theme.talk
        Rectangle {
            anchors.fill: parent
            radius: width / 2
            visible: !parent.lit
            color: root.lit === 2 ? Theme.path : Theme.lineStrong
        }
    }

    Avatar {
        id: face
        x: 38
        anchors.verticalCenter: parent.verticalCenter
        size: 24
        initials: root.name
        source: root.avatar
        // The speaking ring: 2 px talk, inset.
        Rectangle {
            anchors.fill: parent
            visible: root.speaking
            color: "transparent"
            radius: Theme.radius
            border.width: 2
            border.color: Theme.talk
        }
    }
    DisplayName {
        anchors.left: face.right
        anchors.leftMargin: 8
        anchors.right: glyphs.left
        anchors.rightMargin: 4
        anchors.verticalCenter: parent.verticalCenter
        text: root.name
        nameStyle: root.nameStyle
        color: root.speaking || root.me || hover.hovered ? Theme.ink1 : Theme.ink2
        font: Theme.type.occupant
        ground: Theme.ply1
        playing: hover.hovered
    }
    Row {
        id: glyphs
        anchors.right: parent.right
        anchors.rightMargin: 8
        anchors.verticalCenter: parent.verticalCenter
        spacing: 4
        Icon {
            visible: root.live
            name: "screenShare"
            size: 14
            color: Theme.liveInk
        }
        Icon {
            visible: root.video
            name: "camera"
            variant: "active"
            size: 14
            color: Theme.liveInk
        }
        Icon {
            visible: root.muted
            name: "mic"
            variant: "off"
            size: 14
            color: Theme.mutedState
        }
        Icon {
            visible: root.deafened
            name: "deafen"
            variant: "off"
            size: 14
            color: Theme.mutedState
        }
    }
    HoverHandler {
        id: hover
        enabled: Theme.hoverUi
        cursorShape: root.canOpen ? Qt.PointingHandCursor : Qt.ArrowCursor
    }

    // Someone live: their stream card while the row or the card is hovered
    // (VoiceStreamHoverCard.tsx); it closes 90 ms after both are left.
    Loader {
        id: streamCard
        active: root.live && root.userId.length > 0
        sourceComponent: VoiceStreamHoverCard {
            anchorItem: root
            name: root.name
            me: root.me
            preview: root.preview
            onHeldChanged: if (!held) cardClose.restart()
            onWatchRequested: {
                close()
                ShellState.watchStream(root.channelId, root.userId)
            }
        }
    }
    Timer {
        id: cardClose
        interval: 90
        onTriggered: {
            if (streamCard.item && !hover.hovered && !streamCard.item.held)
                streamCard.item.close()
        }
    }
    Connections {
        target: hover
        function onHoveredChanged() {
            // Resting on the row loads the profile for its popout.
            // The next row's enter comes before this one's leave: leave
            // cancels only our own prefetch.
            if (root.canOpen && (hover.hovered || ShellState.prefetchId === root.userId))
                ShellState.prefetchProfile(hover.hovered ? root.userId : "", root.avatar)
            if (hover.hovered && streamCard.item) {
                cardClose.stop()
                streamCard.item.open()
            } else {
                cardClose.restart()
            }
        }
    }
}
