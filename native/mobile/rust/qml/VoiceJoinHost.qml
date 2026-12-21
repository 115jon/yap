pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The voice join cards' host: at most two (one per voice channel), at the
// top under the status bar, over every page and sheet but under an
// incoming call. The core's rules decide what shows (voice_join.rs: not
// you, not the channel on screen, not muted, ...); this only draws its
// events (Native.voiceJoin), keyed by card id, and tells the core when a
// card closed (its time ran out, or Dismiss) or was tapped. With the app
// in the background its pushes say it instead: a card arriving then is
// closed at once.
//
// `show` and `update` both write the card for that id: a card already up
// is rewritten in place, else it is added. `dismiss` takes one down at
// once, with no report back.
Item {
    id: root

    readonly property real topInset: SafeArea.margins.top

    // The card's body: the channel (switching servers when needed).
    signal openRequested(string channelId, string serverId)
    // Join: the shell's own join, the microphone asked for first.
    signal joinRequested(string channelId, string serverId)

    // The cards up, oldest first; `json` is the core's card view.
    readonly property ListModel cards: ListModel {}

    function indexOf(id) {
        for (let i = 0; i < cards.count; i++) {
            if (cards.get(i).cardId === id)
                return i
        }
        return -1
    }

    function handle(text) {
        let event
        try {
            event = JSON.parse(text)
        } catch (e) {
            return
        }
        const at = indexOf(event.id)
        if (event.kind === "dismiss") {
            if (at >= 0)
                cards.remove(at)
        } else if (Qt.application.state !== Qt.ApplicationActive || !root.visible) {
            if (at >= 0)
                cards.remove(at)
            Native.voiceJoinCard("closed", event.channelId, event.serverId)
        } else if (at >= 0) {
            cards.setProperty(at, "json", text)
        } else {
            cards.append({ cardId: event.id, json: text })
        }
    }

    // A card's own report: the core hears the channel and what was asked.
    function report(id, action) {
        const at = indexOf(id)
        if (at < 0)
            return
        const view = JSON.parse(cards.get(at).json)
        cards.remove(at)
        if (action === "join") {
            // The core opens the channel; the call starts once the
            // microphone is allowed.
            Native.voiceJoinCard("open", view.channelId, view.serverId)
            root.joinRequested(view.channelId, view.serverId)
        } else {
            Native.voiceJoinCard(action, view.channelId, view.serverId)
            if (action === "open")
                root.openRequested(view.channelId, view.serverId)
        }
    }

    // Every card up is over (the app left the front, or signed out).
    function closeAll() {
        while (cards.count > 0)
            report(cards.get(0).cardId, "closed")
    }

    Connections {
        target: Native
        function onVoiceJoin(json) { root.handle(json) }
    }
    Connections {
        target: Qt.application
        function onStateChanged() {
            if (Qt.application.state !== Qt.ApplicationActive)
                root.closeAll()
        }
    }
    // Signed out or switched account: nothing of the last one stays.
    Connections {
        target: Session
        function onPhaseChanged() {
            if (Session.phase !== Session.Ready)
                root.cards.clear()
        }
    }
    onVisibleChanged: if (!visible) closeAll()

    ListView {
        id: stack
        x: Math.round((root.width - width) / 2)
        y: root.topInset + 8
        width: Math.min(root.width - 16, 480)
        height: contentHeight
        interactive: false
        spacing: 8
        model: root.cards

        delegate: VoiceJoinCard {
            required property string cardId
            required property string json
            width: stack.width
            view: JSON.parse(json)
            onOpened: root.report(cardId, "open")
            onJoined: root.report(cardId, "join")
            onClosed: root.report(cardId, "closed")
        }

        // Drops in from above and fades in over 200 ms; out over 140 ms.
        // Under reduced motion only the fade.
        add: Transition {
            ParallelAnimation {
                NumberAnimation { property: "opacity"; from: 0; to: 1; duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
                NumberAnimation {
                    property: "y"
                    from: Theme.reducedMotion ? ViewTransition.destination.y : ViewTransition.destination.y - 74
                    duration: Theme.dur3
                    easing.type: Easing.BezierSpline
                    easing.bezierCurve: Theme.easeOut
                }
            }
        }
        remove: Transition {
            NumberAnimation { property: "opacity"; to: 0; duration: Theme.dur3Exit; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
        }
        displaced: Transition {
            NumberAnimation { property: "y"; duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
        }
    }
}
