import QtQuick
import QtQuick.Controls.Basic
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The mobile shell: one full-screen window drawn edge to edge (the system
// bars float over it; SafeArea keeps content clear of them), the desktop's
// sign-in phases, and the navigation: Home's pager (drawer, chat, members)
// with pages and sheets stacked over it (a profile, Settings, Friends, the
// call), a DM call's incoming sheet over everything, and the platform's
// back gesture stepping through them. The pages are per platform; the rows
// inside them are the desktop's. Pages open by name through the router
// (Router.qml, openPage below), so a new page is a file, not a change here.
Window {
    id: window

    visible: true
    // Edge to edge: the window draws under the status and navigation bars.
    flags: Qt.Window | Qt.ExpandedClientAreaHint
    color: Theme.ply0
    title: "Yap"

    // The theme picked in Settings (kept on this device, or synced from the
    // account); "system", the phone's default, follows the light or dark
    // mode, live.
    Binding {
        target: Theme
        property: "themeId"
        value: Settings.theme.length > 0 && Settings.theme !== "system" ? Settings.theme
            : Application.styleHints.colorScheme === Qt.ColorScheme.Light ? "light" : "dark"
    }
    Binding {
        target: Theme
        property: "reducedMotion"
        // Also while the app is off screen (suspended, its surface gone):
        // Qt keeps running in the background (the manifest's
        // background_running, for a call's view updates), and a talk LED's
        // fade there would only tick the animation timer for a frame nobody
        // draws.
        value: Native.reducedMotion || Qt.application.state === Qt.ApplicationSuspended
    }
    // A phone: fingers, no hover, and the system's text size times this
    // phone's factor (Settings > Text size), within what the layouts take.
    Binding { target: Theme; property: "touch"; value: true }
    Binding { target: Theme; property: "hoverUi"; value: false }
    Binding {
        target: Theme
        property: "textScale"
        value: Math.max(0.85, Math.min(2.0, Native.fontScale * Prefs.textFactor))
    }
    // Dark status and navigation bar icons on the light themes (a picked
    // theme can differ from the system's mode).
    Binding {
        target: Native
        property: "lightBars"
        value: Theme.lightGround
    }
    // The account's media filter (Settings > Privacy and safety): "high"
    // hides sensitive media behind its frame (SensitiveMediaFrame), as the
    // desktop's Shell feeds it; "high" until the account says.
    Binding {
        target: ShellState
        property: "mediaFilter"
        value: Settings.mediaFilter.length > 0 ? Settings.mediaFilter : "high"
    }

    Component.onCompleted: {
        // The core starts out focused; say so before anything loads, or a
        // conversation restored under the drawer counts as read.
        Chat.setFocused(reading)
        Session.start()
    }

    readonly property bool ready: Session.phase === Session.Ready
    // The account waits for deletion: the restore screen covers the rest.
    readonly property bool pendingDeletion: Session.deletion.length > 0 && JSON.parse(Session.deletion).pending === true

    // Foreground / background: the core keeps the gateway as for a shown
    // window, and the snapshot cache is committed on the way out.
    Connections {
        target: Qt.application
        function onStateChanged() {
            const active = Qt.application.state === Qt.ApplicationActive
            Session.setVisible(active)
            if (!active)
                Native.flushCache()
        }
    }

    // The open conversation counts as read (and its mentions as seen) only
    // while it is on screen with nothing over it and the app in front, as
    // the desktop ties it to window focus.
    readonly property bool reading: ready && stack.depth === 1 && pager.chatShown
        && Qt.application.state === Qt.ApplicationActive
    onReadingChanged: Chat.setFocused(reading)

    // Push notifications: the conversation being read gets none (and its
    // notification goes), and a tapped one opens once signed in.
    Binding {
        target: Native
        property: "activeConversation"
        value: window.reading ? Nav.activeChannelId : ""
    }
    function openFromNotification() {
        if (!ready)
            return
        const request = Native.takeOpenRequest()
        if (!request.channelId)
            return
        closeTop(true)
        // The core opens a DM the list does not have yet once it answers;
        // the chat slides in when the conversation is the open one.
        window.openUnseen(() => Nav.openChannel(request.channelId, request.serverId))
        // A voice join's Join: the call, not its (text-less) channel view,
        // in the server the push named.
        if (request.join) {
            window.joinVoice(request.channelId, request.serverId)
            return
        }
        if (request.userId)
            pager.showDmWhenOpen(request.userId)
        else
            pager.showChannelWhenOpen(request.channelId)
    }
    Connections {
        target: Native
        function onOpenRequested() {
            window.openFromNotification()
        }
    }

    // Links the app was opened with (an invite or a chat link on the web
    // host, or yap://), once signed in: the core opens what they point at.
    // An invite raises its landing (Invites.landingRequested); a channel
    // link slides the chat in once that channel is the open one.
    function openFromLink() {
        if (!ready)
            return
        const url = Native.takeLinkRequest()
        if (url.length === 0)
            return
        const channelId = Invites.linkChannel(url)
        if (!Invites.openLink(url)) {
            console.warn("[link] not a link to Yap")
            return
        }
        if (channelId.length > 0) {
            closeTop(true)
            pager.showChannelWhenOpen(channelId)
        }
    }
    Connections {
        target: Native
        function onLinkRequested() {
            window.openFromLink()
        }
    }
    // Shares from another app (ShareActivity's pictures, videos, files and
    // text), once signed in: signed out, Native holds the latest until the
    // session is ready. The picker asks where it goes (SharePickerPage); a
    // newer share while it is open takes its place there.
    function openShare() {
        if (!ready)
            return
        const share = Native.takeShareRequest()
        if (share.files === undefined)
            return
        const open = stack.currentItem?.isSharePicker === true ? stack.currentItem : null
        if (open && !open.picked) {
            open.text = share.text
            open.files = share.files
            open.dropped = share.dropped
            return
        }
        closeTop(true)
        const page = openPage("SharePickerPage", { text: share.text, files: share.files, dropped: share.dropped },
            { whileBusy: true })
        if (page)
            page.targetPicked.connect(target => window.placeShare(target, page.text, page.files, page.dropped))
    }
    Connections {
        target: Native
        function onShareRequested() {
            window.openShare()
        }
        function onShareCopied(paths, failed) {
            // A share given up meanwhile (a sign-out, the minute passed).
            if (window.shareChannel.length === 0 || window.sharePaths !== null) {
                for (const path of paths)
                    Native.discardPicked(path)
                return
            }
            window.sharePaths = paths
            window.shareFailed = failed
            window.deliverShare()
        }
    }
    // The picked conversation, until its composer has the share: its files
    // are copied in (the account's limit: a bigger one is a sized stand-in,
    // the tray's too-big card) while it opens.
    property string shareChannel: ""
    property string shareText: ""
    property var sharePaths: null
    property int shareFailed: 0
    property int shareDropped: 0
    Timer {
        id: shareTimer
        interval: 60000
        onTriggered: window.dropPlacedShare()
    }
    function placeShare(target, text, files, dropped) {
        dropPlacedShare()
        shareChannel = target.channelId
        shareText = text
        shareDropped = dropped
        sharePaths = files > 0 ? null : []
        if (files > 0)
            Native.copyShare(Settings.attachmentLimit)
        else
            Native.dropShare()
        shareTimer.restart()
        closeTop(true)
        const channelId = target.channelId
        const serverId = target.serverId === "@me" ? "" : target.serverId
        if (Nav.activeChannelId !== channelId)
            openUnseen(() => Nav.openChannel(channelId, serverId))
        pager.showChannelWhenOpen(channelId)
        // After the composer put back the conversation's own draft.
        Qt.callLater(deliverShare)
    }
    function deliverShare() {
        if (!ready || shareChannel.length === 0 || sharePaths === null || Nav.activeChannelId !== shareChannel)
            return
        const paths = sharePaths
        const text = shareText
        const failed = shareFailed
        const dropped = shareDropped
        shareTimer.stop()
        shareChannel = ""
        shareText = ""
        sharePaths = null
        shareFailed = 0
        shareDropped = 0
        pager.acceptShare(text, paths, failed, dropped)
    }
    function dropPlacedShare() {
        shareTimer.stop()
        for (const path of sharePaths ?? [])
            Native.discardPicked(path)
        shareChannel = ""
        shareText = ""
        sharePaths = null
        shareFailed = 0
        shareDropped = 0
    }
    Connections {
        target: Nav
        function onActiveChannelIdChanged() {
            Qt.callLater(window.deliverShare)
        }
    }

    // An invite's landing, from a link here or one tapped in a message.
    Connections {
        target: Invites
        function onLandingRequested() {
            window.openLanding()
        }
    }
    function openLanding() {
        if (!ready || stack.currentItem?.isLanding === true)
            return
        closeTop(true)
        // Right after the pop above, so not held back by its animation.
        openPage("InviteLandingPage", {}, { whileBusy: true, transition: StackView.PushTransition })
    }

    // A conversation opened by the app (a notification, a profile's
    // Message): the core hears it was picked out of view, as a pick in the
    // drawer is, so whether it shows its unread divider does not depend on
    // which arrives first, the page or the chat sliding in (focus).
    function openUnseen(open) {
        Chat.setFocused(false)
        open()
        Qt.callLater(() => Chat.setFocused(window.reading))
    }

    // The page router (Router.qml): a page by its file's name over the
    // pager, so a new page needs no change here. One page per name and
    // `key` on top: the same one opened again (a second tap) does nothing.
    function openPage(name, props, options) {
        const opts = options ?? {}
        const route = name + "/" + (opts.key ?? "")
        if (stack.busy && opts.whileBusy !== true)
            return null
        if (stack.depth > 1 && stack.currentItem.objectName === route)
            return null
        Qt.inputMethod.hide()
        stack.sheet = opts.sheet === true
        const url = Qt.resolvedUrl(name + ".qml")
        const item = opts.transition !== undefined ? stack.push(url, props ?? {}, opts.transition)
            : stack.push(url, props ?? {})
        if (!item) {
            console.warn("[router] no page", name)
            return null
        }
        item.objectName = route
        wire(item)
        return item
    }
    Connections {
        target: Router
        function onOpenRequested(name, props, options) {
            window.openPage(name, props, options)
        }
    }
    // What a page asks of the shell, by the signal's name: the ones it has
    // are connected as it is pushed.
    function wire(item) {
        const on = (signalName, handler) => {
            if (item[signalName] && typeof item[signalName].connect === "function")
                item[signalName].connect(handler)
        }
        // Only while it is the page on top (a call can end under a profile
        // opened over it).
        on("closeRequested", () => {
            if (stack.currentItem === item)
                window.closeTop(false)
        })
        on("profileRequested", userId => window.openProfile(userId))
        on("profileEditRequested", () => window.openProfileEditor())
        // Back to the pager; the chat slides in once the DM (made now if
        // they never talked) is the open one.
        on("messageRequested", userId => {
            window.closeTop(true)
            window.openUnseen(() => Nav.openDm(userId))
            pager.showDmWhenOpen(userId)
        })
        // Back to the drawer, on the server's tree (an invite joined).
        on("serverOpened", () => {
            window.closeTop(true)
            pager.show("drawer")
        })
        // Back to the pager, the chat sliding in once that channel is the
        // open one (a search result: the core opens it and jumps).
        on("conversationRequested", channelId => {
            window.closeTop(true)
            pager.showChannelWhenOpen(channelId)
        })
    }

    // A profile, over whatever is showing; one sheet per person.
    function openProfile(userId) {
        if (userId.length > 0)
            openPage("ProfilePage", { userId: userId }, { sheet: true, key: userId })
    }
    // Settings' hub, and `page` (one of its categories) over it when named.
    function openSettings(page) {
        openPage("SettingsPage", {}, { whileBusy: true })
        if (page && page.length > 0)
            openPage(page, {}, { whileBusy: true, key: page })
    }
    // Edit profile, over Settings, your own profile or from the account
    // panel.
    function openProfileEditor() {
        openPage("ProfileEditPage")
    }
    // A message's thread, over the chat.
    function openThread(messageId) {
        if (messageId.length > 0)
            openPage("ThreadPage", { rootId: messageId }, { key: messageId })
    }
    function openFriends() {
        openPage("FriendsPage")
    }
    // Settings › Connections (the Steam link): its page, once on top.
    function openConnections() {
        if (ready)
            openPage("ConnectionsPage", {}, { whileBusy: true })
    }
    // A Connect's begin URL goes to a Custom Tab; the tab's outcome link
    // (yap://connection) or the Deadlock widget's Link Steam shows the page.
    ConnectionsModel {
        driver: true
        onOpenRequested: url => Native.openTab(url)
        onShowRequested: window.openConnections()
    }
    Connections {
        target: ShellState
        function onConnectionsRequested() {
            window.openConnections()
        }
    }
    // A voice channel's row: the call page if we are in it, else a join,
    // once the microphone is allowed (the system asks the first time).
    property string wantedVoice: ""
    // The server of a join from a notification or a card (the core joins
    // there, and refuses while in a call); empty for a row of the open server.
    property string wantedVoiceServer: ""
    function joinVoice(channelId, serverId) {
        if (channelId.length === 0)
            return
        if (Voice.channelId === channelId) {
            openCall()
            return
        }
        // Already in a call: a notification's or a card's Join only opens
        // the channel (the caller did), never leaves the call.
        if (serverId && Voice.channelId.length > 0)
            return
        afterMicrophone = null
        refusedMicrophone = null
        wantedVoice = channelId
        wantedVoiceServer = serverId ?? ""
        Native.requestMicrophone()
    }
    function openCall() {
        openPage("CallPage")
    }
    // The call page once the stack is still: an answer closes what is on
    // top first (a profile, a thread, Settings), and that pop animates.
    property bool callWanted: false
    function openCallSoon() {
        if (stack.busy) {
            callWanted = true
            return
        }
        callWanted = false
        openCall()
    }
    Connections {
        target: stack
        function onBusyChanged() {
            if (stack.busy || !window.callWanted)
                return
            window.callWanted = false
            if (window.ready)
                window.openCall()
        }
    }
    // What a DM call does once the microphone is allowed (joinVoice's
    // channel goes the same way).
    property var afterMicrophone: null
    // What a refusal does besides the microphone sheet (an answer declines).
    property var refusedMicrophone: null
    function withMicrophone(then, refused) {
        wantedVoice = ""
        wantedVoiceServer = ""
        afterMicrophone = then
        refusedMicrophone = refused ?? null
        Native.requestMicrophone()
    }
    Connections {
        target: Native
        function onMicrophoneAnswered(granted) {
            const channelId = window.wantedVoice
            const serverId = window.wantedVoiceServer
            const then = window.afterMicrophone
            const refused = window.refusedMicrophone
            window.wantedVoice = ""
            window.wantedVoiceServer = ""
            window.afterMicrophone = null
            window.refusedMicrophone = null
            // A DM call's step waits for sign-in itself (an answer from the
            // lock screen can come while the session still loads).
            if (!then && (channelId.length === 0 || !window.ready))
                return
            if (!granted) {
                if (refused)
                    refused()
                microphoneSheet.open()
                return
            }
            Native.haptic(Native.Confirm)
            if (then) {
                then()
                return
            }
            if (serverId.length > 0) {
                // The core joins in the push's server, and only when no call
                // runs by now (else it opens the channel and nothing more).
                const idle = Voice.channelId.length === 0
                Native.voiceJoinCard("join", channelId, serverId)
                if (idle)
                    window.openCall()
                return
            }
            Voice.join(channelId)
            window.openCall()
        }
    }

    // Settings > Voice & video: each call starts on the chosen output (the
    // shim routes it as the call's audio starts) and camera. Read once
    // signed in (the page passes changes on itself), and the camera again
    // as each call's audio starts (a flip in the last call stays there).
    function voicePrefs() {
        try {
            return JSON.parse(Settings.voiceSettings() || "{}")
        } catch (e) {
            return {}
        }
    }
    function applyVoicePrefs() {
        const voice = voicePrefs()
        Native.setPreferredAudioRoute(voice.outputDeviceId ?? "default")
        Native.setCameraFacing(voice.videoDeviceId !== "back")
    }
    property bool callStarted: false
    Connections {
        target: Native
        function onAudioRoutesChanged() {
            const started = Native.audioRoutes.length > 0
            if (started && !window.callStarted)
                Native.setCameraFacing(window.voicePrefs().videoDeviceId !== "back")
            window.callStarted = started
        }
    }

    // DM calls. The open DM's call and the one ringing us, as Yap.Ui's
    // model reads the core's (the desktop's call area reads the same).
    DmCallModel { id: dmCall }

    // The header's call key: join the call going on, else ask, then ring.
    function startDmCall() {
        const channelId = Nav.activeChannelId
        if (channelId.length === 0)
            return
        if (dmCall.existing) {
            withMicrophone(() => {
                Calls.join(channelId, false)
                window.openCall()
            })
            return
        }
        callConfirm.channelId = channelId
        callConfirm.name = Nav.activeChannelName
        callConfirm.leaves = Voice.channelId.length > 0 && !dmCall.inDmCall ? Voice.channelName : ""
        callConfirm.open()
    }
    function dmCallAction(action) {
        const channelId = Nav.activeChannelId
        if (action === "start")
            startDmCall()
        else if (action === "join")
            withMicrophone(() => {
                Calls.join(channelId, false)
                window.openCall()
            })
        else if (action === "answer")
            answerRing()
        else if (action === "decline")
            declineRing()
        else if (action === "open")
            openCall()
    }

    // The ring the incoming sheet shows: the core's (CALL_RING over the
    // gateway), else the shim's (a push the core never saw: the app started
    // from it, or the gateway is closed in the background).
    property string handledRing: ""
    readonly property var ringing: {
        if (dmCall.incoming && dmCall.callId.length > 0) {
            return {
                "callId": dmCall.callId,
                "channelId": dmCall.callChannelId,
                "callerId": dmCall.remote.id ?? "",
                "callerName": dmCall.remote.name ?? "",
                "callerAvatar": dmCall.remote.avatar ?? "",
                "core": true
            }
        }
        const shim = Native.incomingCall
        if ((shim.callId ?? "").length > 0)
            return Object.assign({ "core": false }, shim)
        return {}
    }
    readonly property var shownRing: (ringing.callId ?? "").length > 0 && ringing.callId !== handledRing ? ringing : ({})

    // The core's ring goes to the shim, which rings once per call id
    // whichever came first (the ringtone in front, else the notification),
    // and its end stops it there (a missed one leaves a notification).
    property string coreRingId: ""
    readonly property string coreRing: dmCall.incoming ? dmCall.callId : ""
    onCoreRingChanged: {
        if (coreRingId.length > 0 && coreRingId !== coreRing)
            Native.stopIncoming(coreRingId, dmCall.status === "active" ? "accepted"
                : dmCall.endReason.length > 0 ? dmCall.endReason : "ended")
        coreRingId = coreRing
        if (coreRing.length > 0)
            Native.ringIncoming(ringing)
    }

    // Answer in the sheet (or the strip): once the microphone is allowed.
    // The core's ring is answered over the gateway (it opens the DM and
    // joins when the server says accepted); the shim's over REST, then the
    // DM's call is joined here.
    function answerRing() {
        const ring = shownRing
        if ((ring.callId ?? "").length === 0)
            return
        withMicrophone(() => {
            // Stopped ringing while the system asked (cancelled, timed out):
            // nothing to answer, and a join would sit alone in its room.
            if ((window.ringing.callId ?? "") !== ring.callId)
                return
            window.handledRing = ring.callId
            if (ring.core && dmCall.incoming && dmCall.callId === ring.callId) {
                Native.answerIncoming(ring.callId, false)
                dmCall.accept(false)
                window.closeTop(true)
                window.openCallSoon()
            } else {
                // Over REST: the shim hands the call back (callAnswered)
                // only once the server took the answer, and says so if not.
                Native.answerIncoming(ring.callId, true)
            }
        }, () => {
            // No microphone, no call: the ring is declined, and the
            // microphone sheet shows (not under the incoming sheet).
            if ((window.ringing.callId ?? "") === ring.callId)
                window.declineRing()
        })
    }
    function declineRing() {
        const ring = shownRing
        if ((ring.callId ?? "").length === 0)
            return
        handledRing = ring.callId
        const core = ring.core && dmCall.incoming && dmCall.callId === ring.callId
        Native.declineIncoming(ring.callId, !core)
        if (core)
            dmCall.decline()
    }

    // A call answered over REST (its notification, the lock screen, or the
    // sheet for a ring the core never saw), which the server took: open its
    // DM and join its call once the DM is the open one and the core sees
    // the call there (a cold start's list may still load). The join waits
    // a minute at most (IncomingCalls.ANSWERED_JOIN_MS), and not past
    // another conversation opening or a sign-out: the microphone goes live
    // only for the call just answered.
    property string answeredChannel: ""
    property string answeredCaller: ""
    property string answeredCallId: ""
    // The conversation open when its DM was asked for (the core's answer
    // comes later): any other one opening before the DM is the user's.
    property string answeredFrom: ""
    property bool answeredOpening: false
    // Its DM was the open one: leaving it is the user's too.
    property bool answeredSeen: false
    Timer {
        id: answeredTimer
        interval: 60000
        onTriggered: window.dropAnswered()
    }
    function dropAnswered() {
        answeredTimer.stop()
        answeredChannel = ""
        answeredCaller = ""
        answeredCallId = ""
        answeredFrom = ""
        answeredOpening = false
        answeredSeen = false
    }
    function joinAnswered(call) {
        dropAnswered()
        if ((call.channelId ?? "").length === 0)
            return
        answeredChannel = call.channelId
        answeredCaller = call.callerId ?? ""
        answeredCallId = call.callId ?? ""
        // What is left of the shim's minute (a cold start took some).
        answeredTimer.interval = Math.max(1, Math.min(60000, call.leftMs ?? 60000))
        answeredTimer.restart()
        if (ready)
            openAnswered()
    }
    function openAnswered() {
        if (answeredChannel.length === 0)
            return
        closeTop(true)
        const channelId = answeredChannel
        answeredFrom = Nav.activeChannelId
        answeredOpening = true
        openUnseen(() => Nav.openChannel(channelId, ""))
        if (answeredCaller.length > 0)
            pager.showDmWhenOpen(answeredCaller)
        Qt.callLater(joinWhenOpen)
    }
    // The answered call still rings or goes on in its DM, as the core sees
    // it: that ring itself, or the DM's call area (someone in its call).
    // Another ring in the DM is a new call: joining it would answer it.
    function answeredLive(channelId, callId) {
        if (dmCall.callChannelId === channelId && dmCall.callId.length > 0 && dmCall.status !== "idle")
            return dmCall.callId === callId && (dmCall.status === "ringing_incoming" || dmCall.status === "active")
        return Nav.activeChannelId === channelId && dmCall.shown
    }
    function joinWhenOpen() {
        if (!ready || answeredChannel.length === 0)
            return
        const open = Nav.activeChannelId
        if (open !== answeredChannel) {
            if (answeredOpening && open.length > 0 && (answeredSeen || open !== answeredFrom))
                dropAnswered()
            return
        }
        answeredSeen = true
        // Not (yet) in the core's view: the view's next change asks again,
        // until the timer gives up.
        if (!answeredLive(answeredChannel, answeredCallId))
            return
        const channelId = answeredChannel
        const callId = answeredCallId
        dropAnswered()
        withMicrophone(() => {
            // Still there after the system's question.
            if (Nav.activeChannelId !== channelId || !window.answeredLive(channelId, callId))
                return
            Calls.join(channelId, false)
            window.openCallSoon()
        })
    }
    Connections {
        target: Nav
        function onActiveChannelIdChanged() { window.joinWhenOpen() }
    }
    Connections {
        target: dmCall
        function onShownChanged() { window.joinWhenOpen() }
        function onStatusChanged() { window.joinWhenOpen() }
    }
    function takeAnswered() {
        const call = Native.takeAnsweredCall()
        // Signed out: the answer went with the account.
        if ((call.callId ?? "").length === 0 || Session.phase === Session.SignedOut || Session.phase === Session.DeviceCode)
            return
        handledRing = call.callId
        joinAnswered(call)
    }
    Connections {
        target: Native
        function onCallAnswered() { window.takeAnswered() }
    }
    // A shared card's video asked for full screen (an X GIF's tile, the
    // viewer): Android's player (Player, cpp/videoplayer.h). An X GIF
    // (tweet_video, also inside a proxied URL) loops.
    Connections {
        target: ShellState
        function onVideoViewerRequested(source, position) {
            let decoded = String(source)
            try {
                decoded = decodeURIComponent(decoded)
            } catch (e) {
                // A stray % stays as it is.
            }
            Player.play(source, position, /\/tweet_video\//.test(decoded), "")
        }
    }
    // What the call notification shows, and where its Mute starts from.
    // Sent once per update of the core's: its properties change one after
    // another (a deafen mutes too), and the shim must not see the half-way
    // state as a change the user made.
    readonly property string callState: Voice.channelId + "\n" + Voice.channelName + "\n" + Voice.muted + Voice.deafened
    onCallStateChanged: Qt.callLater(window.sendCallState)
    function sendCallState() {
        Native.setCallState(Voice.channelName, Voice.muted, Voice.deafened)
    }

    // Close what is on top, or everything down to the pager.
    function closeTop(all) {
        accountPanel.close()
        if (stack.depth < 2)
            return
        stack.sheet = stack.currentItem.sheet === true
        if (all)
            stack.pop(null)
        else
            stack.pop()
    }

    // Back, in order: the account panel, a sheet or stacked page, then what
    // is over the chat (its image viewer), the pager's pages (members,
    // chat), then out of the app from the drawer.
    function goBack() {
        if (!ready) {
            Native.leave()
            return
        }
        if (accountPanel.shown) {
            accountPanel.close()
            return
        }
        // A join in flight holds the landing.
        if (stack.currentItem?.holdsBack === true) {
            stack.currentItem.backProgress = 0
            return
        }
        if (stack.depth > 1)
            closeTop(false)
        else if (!pager.back())
            Native.leave()
    }

    // Signed out (here or by the server): nothing stays stacked for the
    // next account.
    onReadyChanged: {
        if (ready) {
            applyVoicePrefs()
            openFromNotification()
            openFromLink()
            takeAnswered()
            openAnswered()
            openShare()
            return
        }
        dropAnswered()
        dropPlacedShare()
        callWanted = false
        accountPanel.close()
        mediaSheet.close()
        stack.pop(null, StackView.Immediate)
        pager.snap()
        if (Session.phase === Session.SignedOut)
            Native.forgetNotifications()
    }

    Item {
        id: content
        anchors.fill: parent
        // A freeform window's caption bar pushes the window down without
        // shrinking it (Native.clippedBottom): the pages end above the cut.
        anchors.bottomMargin: Native.clippedBottom

        Loader {
            anchors.fill: parent
            active: Session.phase === Session.Boot || Session.phase === Session.Loading
            sourceComponent: Item {
                Spinner {
                    anchors.centerIn: parent
                    running: true
                }
            }
        }

        Loader {
            anchors.fill: parent
            active: Session.phase === Session.SignedOut || Session.phase === Session.DeviceCode
            sourceComponent: SignInPage {}
        }

        StackView {
            id: stack
            anchors.fill: parent
            visible: window.ready
            // Under the player sheet nothing takes a touch: the chat's list
            // and the pager would take a drag on the sheet's handle (the
            // sheet's own scrim only stops what reaches it).
            enabled: visible && !(mediaSheet.up && !mediaSheet.closing)
            // A page pushed or popped from outside (a notification, a link,
            // an answered call) is not left under the player, whose view
            // Android draws over everything in the window.
            onDepthChanged: mediaSheet.close()

            // A sheet rises from the bottom edge and drops back; a page
            // slides and fades in from the right (Android's default
            // activity transition; iOS would push from the right edge).
            // Set before each push and pop, for the item that moves.
            property bool sheet: false

            initialItem: Pager {
                id: pager
                onProfileRequested: userId => window.openProfile(userId)
                onAccountRequested: plate => accountPanel.openFrom(plate)
                onFriendsRequested: window.openFriends()
                onVoiceRequested: channelId => window.joinVoice(channelId)
                onCallRequested: window.openCall()
                onDmCallRequested: action => window.dmCallAction(action)
                onThreadRequested: messageId => window.openThread(messageId)
                onServerMenuRequested: serverSheet.openServer()
                onChannelMenuRequested: (channelId, name, voice) => serverSheet.openChannel(channelId, name, voice)
                onDmMenuRequested: (channelId, name) => notifySheet.openFor("channel", channelId, name, false)
            }

            pushEnter: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; from: stack.sheet ? 0 : stack.width * 0.25; to: 0; duration: Theme.durSheet; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeDrawer }
                    NumberAnimation { property: "y"; from: stack.sheet ? stack.height : 0; to: 0; duration: Theme.durSheet; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeDrawer }
                    NumberAnimation { property: "opacity"; from: stack.sheet ? 1 : 0; to: 1; duration: Theme.durSheet; easing.type: Easing.OutCubic }
                }
            }
            pushExit: Transition {
                NumberAnimation { property: "opacity"; from: 1; to: 0.6; duration: Theme.durSheet }
            }
            popEnter: Transition {
                NumberAnimation { property: "opacity"; from: 0.6; to: 1; duration: Theme.durSheet }
            }
            popExit: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; to: stack.sheet ? 0 : stack.width * 0.25; duration: Theme.dur4Exit; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
                    NumberAnimation { property: "y"; to: stack.sheet ? stack.height : 0; duration: Theme.dur4Exit; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
                    NumberAnimation { property: "opacity"; to: stack.sheet ? 1 : 0; duration: Theme.dur4Exit; easing.type: Easing.OutCubic }
                }
            }
        }
    }

    // The open server's menu and a channel's: Invite people (through the
    // share sheet), Mark as read, a channel's Copy link.
    ServerSheet {
        id: serverSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        onNotifyRequested: (type, id, name, inServer) => notifySheet.openFor(type, id, name, inServer)
    }

    // A server's, channel's or DM's notification level and mute.
    NotifySheet {
        id: notifySheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
    }

    // Someone in a voice channel, from a long press on their row in the
    // drawer (MemberRow): Profile, and for a moderator "Move to".
    VoicePeerSheet {
        id: voicePeerSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        onProfileRequested: userId => window.openProfile(userId)
    }

    // A voice channel's status and vibe, from its status line in the
    // drawer, the call page or the channel's menu.
    VoiceStatusSheet {
        id: voiceStatusSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
    }

    Connections {
        target: ShellState
        function onPeerMenuRequested(userId, name, anchor, at, channelId) {
            Native.haptic(Native.LongPress)
            voicePeerSheet.show(userId, name, channelId)
        }
        function onVoiceStatusRequested(channelId, name, media, text) {
            voiceStatusSheet.openFor(channelId, name, media, text)
        }
    }

    // The microphone was refused: say what it is for, and where to allow it
    // (after a second refusal Android no longer shows its dialog).
    ConfirmSheet {
        id: microphoneSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        title: qsTr("Yap needs the microphone")
        body: qsTr("Voice channels use your microphone while you are in a call. Allow it for Yap in the system settings, then join again.")
        confirmText: qsTr("Open settings")
        onConfirmed: Native.openAppSettings()
    }

    // The camera refused (CameraLink): the system settings are where it
    // can be allowed once Android stops asking.
    Connections {
        target: CameraLink
        function onRefused() { cameraSheet.open() }
    }
    ConfirmSheet {
        id: cameraSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        title: qsTr("Yap needs the camera")
        body: qsTr("Your camera shows in calls only while you turn it on. Allow it for Yap in the system settings, then turn it on again.")
        confirmText: qsTr("Open settings")
        onConfirmed: Native.openAppSettings()
    }

    // A video or a web embed's player, in the app over the chat
    // (MediaLink, from the cards' seams).
    Connections {
        target: MediaLink
        function onVideoRequested(request) { mediaSheet.playVideo(request) }
        function onWebRequested(request) { mediaSheet.playWeb(request) }
    }
    MediaSheet {
        id: mediaSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
    }
    // The player's view is drawn over the whole scene: a ring or the
    // deletion notice closes it rather than sit under it.
    onShownRingChanged: if ((shownRing.callId ?? "").length > 0)
        mediaSheet.close()
    onPendingDeletionChanged: if (pendingDeletion)
        mediaSheet.close()

    // The share key (ShareLink): what goes with the screen, before
    // Android's own dialog (the whole screen or one app).
    Connections {
        target: ShareLink
        function onPickRequested() { shareSheet.open() }
    }
    BottomSheet {
        id: shareSheet
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        title: qsTr("Share your screen")
        contentHeight: shareColumn.implicitHeight
        // Sound from other apps needs API 29 and the microphone, which a
        // call already has.
        property bool audioOffered: false
        onUpChanged: if (up) audioOffered = Native.shareAudioSupported()

        Column {
            id: shareColumn
            width: parent.width
            spacing: 12
            bottomPadding: 16

            Text {
                x: 16
                width: parent.width - 32
                text: qsTr("Everyone in the call can watch what you share, notifications included. Android asks next whether to share your whole screen or one app.")
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                color: Theme.ink2
                font: Theme.type.dialogBody
            }
            // Sound from other apps (videos, games), never the call.
            Item {
                visible: shareSheet.audioOffered
                width: parent.width
                height: visible ? Math.max(Theme.controlLg, audioWords.implicitHeight + 16) : 0
                Accessible.role: Accessible.CheckBox
                Accessible.name: audioTitle.text
                Accessible.description: audioHint.text
                Accessible.checkable: true
                Accessible.checked: Prefs.shareAudio
                Accessible.onPressAction: audioSwitch.clicked()
                Column {
                    id: audioWords
                    anchors.left: parent.left
                    anchors.leftMargin: 16
                    anchors.right: audioSwitch.left
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text {
                        id: audioTitle
                        width: parent.width
                        textFormat: Text.PlainText
                        text: qsTr("Share sound from other apps")
                        color: Theme.ink1
                        font: Theme.type.setting
                    }
                    Text {
                        id: audioHint
                        width: parent.width
                        wrapMode: Text.Wrap
                        textFormat: Text.PlainText
                        text: qsTr("Videos, music and games you play. The call itself is never shared back.")
                        color: Theme.ink3
                        font: Theme.type.description
                    }
                }
                TapHandler { onTapped: audioSwitch.clicked() }
                SettingSwitch {
                    id: audioSwitch
                    anchors.right: parent.right
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    checked: Prefs.shareAudio
                    Accessible.ignored: true
                    onClicked: {
                        Native.haptic(Native.Tick)
                        Prefs.shareAudio = !Prefs.shareAudio
                    }
                }
            }
            KitButton {
                x: 16
                width: parent.width - 32
                size: "lg"
                variant: "primary"
                ground: Theme.ply3
                text: qsTr("Start sharing")
                onClicked: {
                    shareSheet.close()
                    ShareLink.start(shareSheet.audioOffered && Prefs.shareAudio)
                }
            }
            KitButton {
                x: 16
                width: parent.width - 32
                size: "lg"
                variant: "secondary"
                text: qsTr("Cancel")
                onClicked: shareSheet.close()
            }
        }
    }

    // Ring them? (StartCallModal.tsx): a call rings at once, and leaves a
    // voice channel's call we are in.
    ConfirmSheet {
        id: callConfirm
        property string channelId: ""
        property string name: ""
        property string leaves: ""
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        title: qsTr("Call %1?").arg(name)
        body: leaves.length > 0 ? qsTr("This rings %1 right away, and you leave %2.").arg(name).arg(leaves)
            : qsTr("This rings %1 right away.").arg(name)
        confirmText: qsTr("Start call")
        onConfirmed: {
            const channelId = callConfirm.channelId
            window.withMicrophone(() => {
                Calls.start(channelId)
                window.openCall()
            })
        }
    }

    // The account panel, grown out of the drawer's account plate: presence,
    // custom status, profile, theme and Settings.
    AccountPanel {
        id: accountPanel
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        onSettingsRequested: page => {
            accountPanel.close()
            window.openSettings(page)
        }
        onProfileRequested: userId => {
            accountPanel.close()
            window.openProfile(userId)
        }
        onProfileEditRequested: {
            accountPanel.close()
            window.openProfileEditor()
        }
        onCallRequested: {
            accountPanel.close()
            window.openCall()
        }
    }

    // Who joined a voice channel you are not in: cards at the top, over
    // the pages and sheets, under a ring. The body shows the server's
    // channels; Join goes the way a voice row's tap does.
    VoiceJoinHost {
        anchors.fill: parent
        // Over the sheets (100), under the ring (120).
        z: 110
        visible: window.ready && !window.pendingDeletion
        onOpenRequested: {
            window.closeTop(true)
            pager.show("drawer")
        }
        onJoinRequested: (channelId, serverId) => window.joinVoice(channelId, serverId)
    }

    // A DM call ringing us: over everything, the lock screen included.
    IncomingCallSheet {
        anchors.fill: parent
        call: window.shownRing
        // TalkBack reads only the ring while it rings (cpp/a11y.h).
        A11y.modal: shown
        onAnswerRequested: window.answerRing()
        onDeclineRequested: window.declineRing()
    }

    // An account waiting for deletion: the restore screen over everything
    // (the core holds the session, its gateway closed) until it is
    // restored or signed out.
    Loader {
        anchors.fill: parent
        anchors.bottomMargin: Native.clippedBottom
        active: window.pendingDeletion
        sourceComponent: PendingDeletionView {
            topInset: SafeArea.margins.top
            bottomInset: SafeArea.margins.bottom
        }
    }

    // The system back gesture and its predictive preview, through Native's
    // shim: the progress drives whichever is on top.
    Connections {
        target: Native
        function onBackProgressed(progress) {
            if (!window.ready || window.pendingDeletion)
                return
            // The shim ends a committed gesture with a progress of 0 before
            // it invokes Back: the panel leaves from where the finger left it.
            if (accountPanel.shown) {
                if (progress > 0)
                    accountPanel.backProgress = progress
            } else if (stack.depth > 1)
                stack.currentItem.backProgress = progress
            else
                pager.backPreview(progress)
        }
        function onBackCancelled() {
            if (!window.ready)
                return
            if (accountPanel.shown)
                accountPanel.backProgress = 0
            else if (stack.depth > 1)
                stack.currentItem.backProgress = 0
            else
                pager.backCancel()
        }
        function onBackInvoked() {
            window.goBack()
        }
    }
    // True only while something is above the drawer: at the root the system
    // plays its own back-to-home preview. Where it would finish the activity
    // instead (not started by the launcher, Android 14+), the shim still
    // takes Back and goBack() leaves by moving the task back.
    Binding {
        target: Native
        property: "handlesBack"
        value: window.ready && !window.pendingDeletion && (accountPanel.shown || stack.depth > 1 || pager.canGoBack)
    }
}
