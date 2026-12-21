pragma ComponentBehavior: Bound
import QtQuick
import com.yap.native
import Yap.Ui

// The tree panel (ChannelSidebar.tsx): the 48 px server header with its
// chevron and theme banner (it opens the server menu), then the Talk Tree
// (channels under silkscreen branch labels, everyone in each voice channel
// under it), the call strip and the account row. At Home the DM list takes
// the header and the tree. Right clicks open the channel, category and
// sidebar menus; with Manage channels a channel drags within its group,
// an accent line marking where it lands.
Rectangle {
    id: root

    color: Theme.ply1

    // A channel being dragged, and the row it would land on.
    property string dragId: ""
    property string dragCategory: ""
    property bool dragVoice: false
    property string dropId: ""
    property real dropY: -1
    // The open channel (text, or a voice channel's view).
    readonly property string openId: Nav.voicePanelId.length > 0 ? Nav.voicePanelId : Nav.activeChannelId

    function dragTo(scene) {
        const at = list.mapFromItem(null, scene.x, scene.y)
        const index = list.indexAt(list.width / 2, at.y + list.contentY)
        const target = index >= 0 ? list.itemAtIndex(index) : null
        // One group: a category, or the loose text or voice channels.
        const sameGroup = target && target.kind === "channel" && target.categoryId === dragCategory
            && (dragCategory.length > 0 || target.voice === dragVoice)
        if (sameGroup && target.itemId !== dragId) {
            const from = list.indexOfId(dragId)
            const dragged = from >= 0 ? list.itemAtIndex(from) : null
            dropId = target.itemId
            // Below the dragged row it lands after the target, above it before.
            dropY = target.y + (dragged && target.y > dragged.y ? target.height : 0)
        } else {
            dropId = ""
            dropY = -1
        }
    }
    // A sidebar click (useChatPageLogic.ts `handleSelectChannel` behind
    // ChatPageClient.tsx `guardedSelectChannel`): a voice channel joins as
    // it opens, promoting the landing's standby when one is held. The one
    // already joined, or the one already open, only shows. In another
    // voice session it asks first (VoiceSwitchModal) unless "Don't ask
    // again"; the channel opens once that is confirmed.
    function openChannel(channelId, voice, name) {
        const open = Nav.voicePanelId.length > 0 ? Nav.voicePanelId : Nav.activeChannelId
        if (!voice || channelId === open || Voice.channelId === channelId) {
            Nav.selectChannel(channelId)
            return
        }
        if (Voice.channelId.length > 0 && !Desktop.skipVoiceSwitch) {
            ShellState.voiceSwitchRequested(channelId, name, true)
            return
        }
        // Join first: opening an occupied channel while in no call would
        // otherwise start the landing's standby, and this join would then
        // promote one that is still connecting (the web skips the standby
        // when the select joins).
        Voice.join(channelId)
        Nav.selectChannel(channelId)
    }

    function endDrag() {
        if (dragId.length > 0 && dropId.length > 0)
            Admin.moveChannel(dragId, dropId)
        dragId = ""
        dragCategory = ""
        dropId = ""
        dropY = -1
    }

    // No server open and not at Home (the last server left, or none yet):
    // ChatPageClient.tsx's EmptyState sm in the column, "No server open".
    readonly property bool noServer: !Nav.home && Nav.activeServerId.length === 0
    Item {
        visible: root.noServer
        width: parent.width - 1
        anchors.top: parent.top
        anchors.bottom: callPanel.top
        z: 1
        Rectangle { anchors.fill: parent; color: Theme.ply1 }
        PageState {
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - 32
            x: 16
            small: true
            title: qsTr("No server open")
            message: qsTr("Pick a server from the rail, or open Direct messages.")
        }
    }
    // Seam to the chat column.
    Rectangle {
        anchors.right: parent.right
        width: 1
        height: parent.height
        color: Theme.line
        z: 1
    }

    // Server header: Bricolage 17/800, chevron on the far edge; it opens
    // the server menu.
    Rectangle {
        id: header
        visible: !Nav.home && !root.noServer
        width: parent.width - 1
        height: Theme.header
        color: (serverMenu.item?.visible ?? false) ? Theme.tint2 : headerHover.hovered ? Theme.tint1 : "transparent"
        Behavior on color { ColorAnimation { duration: Theme.dur1 } }
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: qsTr("Open server menu")
        PopupToggle { id: serverToggle; popup: serverMenu.item }
        function toggleMenu() { serverToggle.click(() => serverMenu.load()?.popup(header, 8, header.height + 4)) }
        Accessible.onPressAction: toggleMenu()
        Keys.onReturnPressed: toggleMenu()
        Keys.onSpacePressed: toggleMenu()

        Text {
            anchors.left: parent.left
            anchors.leftMargin: 16
            anchors.right: chevron.left
            anchors.rightMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: Nav.activeServerName
            elide: Text.ElideRight
            color: Theme.ink1
            font: Theme.type.serverTitle
        }
        Icon {
            id: chevron
            z: 1
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            name: "chevronDown"
            size: Theme.iconSm
            color: Theme.ink2
        }
        HoverHandler { id: headerHover; cursorShape: Qt.PointingHandCursor }
        // A click opens it at the pointer (ChannelSidebar.tsx openMenu);
        // the keyboard opens it under the header.
        TapHandler {
            onPressedChanged: pressed ? serverToggle.press() : serverToggle.release()
            onCanceled: serverToggle.cancel()
            onTapped: eventPoint => serverToggle.click(
                () => serverMenu.load()?.popup(header, eventPoint.position.x, eventPoint.position.y))
        }
        Rectangle {
            anchors.fill: parent
            visible: header.activeFocus
            color: "transparent"
            border.width: 2
            border.color: Theme.focus
        }

        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Theme.line
        }
        // ThemeBanner: a 2 px brand rule, brand to 70 % then brand-2, and
        // the theme glyph at the inline end.
        Row {
            visible: Theme.hasBanner
            anchors.bottom: parent.bottom
            width: parent.width
            height: 2
            Rectangle { width: parent.width * 0.7; height: 2; color: Theme.brand }
            Rectangle { width: parent.width * 0.3; height: 2; color: Theme.brand2 }
        }
        // Under the chevron, as on the web (right-3, chevron z-10).
        Image {
            visible: Theme.hasBanner
            anchors.right: parent.right
            anchors.rightMargin: 12
            anchors.verticalCenter: parent.verticalCenter
            width: 16
            height: 16
            sourceSize: Qt.size(16, 16)
            source: Theme.bannerGlyph
            opacity: 0.8
        }
    }

    ListView {
        id: list
        visible: !Nav.home
        anchors.top: header.bottom
        anchors.bottom: callPanel.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.rightMargin: 9
        // Rows sit 8 px in as a content margin (inside the clip), so the
        // unread pill can reach back to the panel edge.
        leftMargin: 8
        flickableDirection: Flickable.VerticalFlick
        bottomMargin: 8
        spacing: 2
        clip: true
        model: ChannelTreeModel
        boundsBehavior: Flickable.StopAtBounds
        // A channel drag owns the pointer; the list does not scroll under it.
        interactive: root.dragId.length === 0
        reuseItems: true

        // Roving focus: the list is the one Tab stop (while focus is not
        // already in it), and on arrival hands the focus to the cursor row.
        // The real focus sits on that row's role-bearing part, so a screen
        // reader hears it; its keys bubble up to this list, Tab included
        // (Qt's own Tab from a part that is no stop wraps round the window).
        // The view's own key navigation is off, or it would step again.
        activeFocusOnTab: !activeFocus && count > 0 && !root.noServer
        keyNavigationEnabled: false
        highlightFollowsCurrentItem: false
        Accessible.role: Accessible.List
        Accessible.name: qsTr("Channels")
        // A press clears the ring (keyboard focus only); a key brings it back.
        property bool pointer: false
        readonly property bool ring: activeFocus && !pointer
        // The id under the cursor, to find its row again after a reset.
        property string cursorId: ""
        // The list or a bare row holds the focus (the view hands it to the
        // current row itself): Tab or Backtab arrived. A row's own part, or
        // a key in it, holding it is a focus coming back (a popup closed,
        // the window came forward) or a click on that key: the cursor stays.
        function landed() {
            const held = Window.window?.activeFocusItem
            return held === list || held?.parent === contentItem
        }
        onActiveFocusChanged: {
            if (activeFocus) {
                if (landed()) {
                    pointer = false
                    enter()
                }
                return
            }
            // Left for good, or a popup took it (and gives it back to the
            // row itself): the next Tab starts again at the open channel,
            // not on the row last held.
            const row = Window.window?.active ? itemAtIndex(currentIndex) : null
            if (row?.stop)
                row.stop.focus = false
        }

        // The row's delegate, laid out first when it is out of view.
        function rowAt(i) {
            let row = itemAtIndex(i)
            if (!row) {
                positionViewAtIndex(i, ListView.Contain)
                row = itemAtIndex(i)
            }
            return row
        }
        // The first row from `from` on, stepping `dir` (1 or -1), that a
        // collapsed category has not folded away; -1 when there is none.
        function visibleFrom(from, dir) {
            for (let i = from; i >= 0 && i < count; i += dir) {
                const row = rowAt(i)
                if (row && !row.hidden)
                    return i
            }
            return -1
        }
        // The cursor to row `i`, in view, with the focus on it.
        function moveTo(i) {
            if (i < 0)
                return
            currentIndex = i
            positionViewAtIndex(i, ListView.Contain)
            const row = itemAtIndex(i)
            cursorId = row?.itemId ?? ""
            if (activeFocus)
                row?.stop?.forceActiveFocus(Qt.TabFocusReason)
        }
        // On entry the cursor is on the open channel, else the first row.
        function enter() {
            const open = ChannelTreeModel.indexOfId(root.openId)
            const row = open >= 0 ? rowAt(open) : null
            moveTo(row && !row.hidden ? open : visibleFrom(0, 1))
        }
        // After the rows changed under the cursor (a reset, its row removed):
        // its row again by id, else the open channel.
        function settle() {
            const at = cursorId.length > 0 ? ChannelTreeModel.indexOfId(cursorId) : -1
            if (!activeFocus) {
                currentIndex = at
                return
            }
            const row = at >= 0 ? rowAt(at) : null
            if (row && !row.hidden)
                moveTo(at)
            else
                enter()
        }
        // The row that held the focus went (the view hands it to a bare row):
        // the cursor row's part takes it again.
        function rehome() {
            forceLayout()
            if (activeFocus && landed())
                settle()
        }
        // Tab or Backtab on the cursor row's part leaves the tree for the
        // next (or previous) stop; a key inside a row has Qt's own.
        function leave(forward) {
            const held = Window.window?.activeFocusItem
            const row = currentIndex >= 0 ? itemAtIndex(currentIndex) : null
            if (!held || held !== row?.stop)
                return false
            const next = nextItemInFocusChain(forward)
            if (next && next !== list)
                next.forceActiveFocus(forward ? Qt.TabFocusReason : Qt.BacktabFocusReason)
            return true
        }
        // The row under the cursor, unless it is folded away.
        function cursorRow() {
            const row = currentIndex >= 0 && currentIndex < count ? rowAt(currentIndex) : null
            return row && !row.hidden ? row : null
        }
        readonly property var treeKeys: [Qt.Key_Up, Qt.Key_Down, Qt.Key_Home, Qt.Key_End,
            Qt.Key_Return, Qt.Key_Enter, Qt.Key_Space, Qt.Key_Menu, Qt.Key_F10]
        Keys.onPressed: event => {
            if (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) {
                event.accepted = leave(event.key === Qt.Key_Tab)
                return
            }
            const plain = !(event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier))
            event.accepted = plain && list.treeKeys.includes(event.key)
            if (!event.accepted)
                return
            if (currentIndex < 0 || currentIndex >= count)
                enter()
            switch (event.key) {
            case Qt.Key_Up:
                moveTo(visibleFrom(currentIndex - 1, -1))
                break
            case Qt.Key_Down:
                moveTo(visibleFrom(currentIndex + 1, 1))
                break
            case Qt.Key_Home:
                moveTo(visibleFrom(0, 1))
                break
            case Qt.Key_End:
                moveTo(visibleFrom(count - 1, -1))
                break
            // Exactly what a left click does.
            case Qt.Key_Return:
            case Qt.Key_Enter:
            case Qt.Key_Space:
                if (!event.isAutoRepeat)
                    cursorRow()?.activate()
                break
            // What a right click does, at the row's left edge.
            case Qt.Key_Menu:
                cursorRow()?.openMenuAt()
                break
            case Qt.Key_F10:
                if (event.modifiers & Qt.ShiftModifier) {
                    cursorRow()?.openMenuAt()
                } else {
                    event.accepted = false
                }
                break
            }
            pointer = false
        }

        // Rows that join after the tree has painted (someone entering a
        // voice channel, a new channel, a category opening) fade in and
        // rise 4 px (tree.tsx join motion, motion.css list-row). Never on
        // the first fill or a server switch: the list arms itself 400 ms
        // after.
        //
        // The entrance is the row's own (ListEnter on a Translate), and the
        // list has no view transitions at all: rows below an insert or a
        // removal take their place at once, and a leaving row goes at once.
        // While a ListView transition runs, the view parks that row's next
        // position, and a relayout in the meantime (a voice status GIF
        // arriving, another join, a resize) was lost: 0.2.9's add/displaced
        // left rows overlapping or with a gap under them, and its remove
        // fade, cut short, left the leaving row half drawn over the next.
        property bool armed: false
        // The row ranges the model has just inserted (one update can insert
        // several), which enter as the list makes them; a row made by
        // scrolling does not.
        property var entering: []
        function shouldEnter(row) {
            if (!list.armed)
                return false
            const now = Date.now()
            return list.entering.some(r => now - r.at < 500 && row >= r.first && row <= r.last)
        }
        Timer {
            id: treeArm
            interval: 400
            running: true
            onTriggered: list.armed = true
        }
        function disarm() {
            list.armed = false
            treeArm.restart()
        }
        Connections {
            target: Nav
            function onActiveServerIdChanged() { list.disarm() }
            function onHomeChanged() { list.disarm() }
        }
        Connections {
            target: ChannelTreeModel
            function onModelReset() {
                list.disarm()
                Qt.callLater(list.settle)
            }
            function onRowsRemoved() { Qt.callLater(list.rehome) }
            function onRowsInserted(parent, first, last) {
                const now = Date.now()
                list.entering = list.entering.filter(r => now - r.at < 500)
                    .concat([{ first: first, last: last, at: now }])
            }
        }

        // The id of a row the list has created, for the drop line.
        function indexOfId(id) {
            for (let i = 0; i < count; ++i) {
                const item = itemAtIndex(i)
                if (item && item.itemId === id)
                    return i
            }
            return -1
        }

        delegate: TreeRow {
            id: treeRow
            width: list.width - list.leftMargin
            activeId: root.openId
            callId: Voice.channelId
            onSelected: channelId => root.openChannel(channelId, treeRow.voice, treeRow.name)
            function remember() {
                if (treeRow.kind === "channel" && treeRow.voice)
                    ShellState.voiceChannelNames[treeRow.itemId] = treeRow.name
            }
            transform: Translate { id: lift }
            ListEnter {
                id: entrance
                target: treeRow
                lift: lift
                // Finished, cut short or the row pooled: always fully shown
                // and in place.
                onStopped: {
                    treeRow.opacity = 1
                    lift.y = 0
                }
            }
            function enterIfNew() {
                if (list.shouldEnter(treeRow.index))
                    entrance.restart()
            }
            Component.onCompleted: {
                remember()
                enterIfNew()
            }
            ListView.onPooled: entrance.stop()
            ListView.onReused: {
                remember()
                enterIfNew()
            }
            onSettingsRequested: ShellState.channelSettingsRequested(treeRow.itemId)
            onMenuRequested: (row, at) => {
                if (treeRow.kind === "channel")
                    treeMenu.load()?.openFor("channel", treeRow.itemId, treeRow.name, treeRow.voice, treeRow.categoryId, treeRow.manage, row, at.x, at.y)
                // The loose groups' labels are not categories: no menu.
                else if (treeRow.kind === "label" && !treeRow.itemId.startsWith("__"))
                    treeMenu.load()?.openFor("category", treeRow.itemId, treeRow.name, false, "", treeRow.manage, row, at.x, at.y)
            }
            onDragMoved: scene => {
                if (root.dragId !== treeRow.itemId) {
                    root.dragId = treeRow.itemId
                    root.dragCategory = treeRow.categoryId
                    root.dragVoice = treeRow.voice
                }
                root.dragTo(scene)
            }
            onDragEnded: root.endDrag()

            // The keyboard cursor: 2 px, inset 1 px, on the row proper.
            Rectangle {
                visible: list.ring && list.currentIndex === treeRow.index && !treeRow.hidden && treeRow.part !== null
                x: (treeRow.part?.x ?? 0) + 1
                y: (treeRow.part?.y ?? 0) + 1
                z: 1
                width: (treeRow.part?.width ?? 0) - 2
                height: (treeRow.part?.height ?? 0) - 2
                radius: Theme.radius
                color: "transparent"
                border.width: 2
                border.color: Theme.focus
            }
        }

        // Where a dragged channel lands (in content coordinates).
        Rectangle {
            visible: root.dropY >= 0
            x: 0
            y: root.dropY - 1
            z: 2
            width: list.width - list.leftMargin
            height: 2
            color: Theme.accentInk
        }
    }

    // A press of the pointer hides the focus ring until the next key.
    PointHandler {
        acceptedButtons: Qt.AllButtons
        onActiveChanged: if (active)
            list.pointer = true
    }

    // The sidebar's own menu, from a right click on the tree off its rows.
    TapHandler {
        acceptedButtons: Qt.RightButton
        onTapped: eventPoint => {
            if (Nav.home)
                return
            const at = list.mapFromItem(root, eventPoint.position.x, eventPoint.position.y)
            const inside = at.y >= 0 && at.y <= list.height && at.x >= 0 && at.x <= list.width
            if (inside && list.indexAt(at.x + list.contentX, at.y + list.contentY) < 0)
                treeMenu.load()?.openFor("sidebar", "", "", false, "", false, list, at.x, at.y)
        }
    }

    LazyPopup { id: serverMenu; sourceComponent: ServerMenu {} }
    LazyPopup { id: treeMenu; sourceComponent: TreeMenu {} }

    // Home: the DM list in the same column.
    DmSidebar {
        visible: Nav.home
        anchors.top: parent.top
        anchors.bottom: callPanel.top
        width: parent.width - 1
    }

    CallPanel {
        id: callPanel
        anchors.bottom: account.top
        width: parent.width - 1
    }
    // The call strip, for the floating players to keep clear of (the web's
    // VoiceDashboard section marks itself `data-floating-avoid`).
    readonly property real callStripTop: callPanel.y
    readonly property real callStripHeight: callPanel.visible ? callPanel.height : 0

    // The account row, then the 8 px spacer under it.
    AccountRow {
        id: account
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 8
        width: parent.width - 1
    }
}
