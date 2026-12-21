pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import com.yap.native
import Yap.Ui

// The voice join cards' host: at most two (one per voice channel), bottom
// right above the composer, in the popup overlay so they cover every screen
// (Settings too), not one inside the chat view. The core's rules decide
// what shows (voice_join.rs); this only draws its events, keyed by card
// id, and says when a card closed (its time ran out, or Dismiss) or was
// clicked.
//
// `show` and `update` both write the card for that id: a card already up
// is rewritten in place (it never leaves and re-enters), else it is added.
// `dismiss` takes one down at once, with no report back.
Popup {
    id: root

    // The cards up, oldest first; `json` is the core's card view.
    readonly property ListModel cards: ListModel {}
    // The pointer is over the stack: every card's time holds.
    readonly property bool hold: stack.hovered

    // TODO(voice-join toast): the cards draw here whatever the window's
    // state. With the window not in front (behind a game, minimised, in the
    // tray) the card is to go to the Windows toast instead, when desktop
    // notifications are on, and never to both: route in Desktop.on_voice_join
    // (desktop.rs) by the window's active state, and leave this host alone.

    function indexOf(id) {
        for (let i = 0; i < cards.count; i++) {
            if (cards.get(i).cardId === id)
                return i
        }
        return -1
    }

    // One event from the core, as JSON.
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
        Desktop.voiceJoinCard(view.channelId, view.serverId, action)
    }

    Connections {
        target: Desktop
        function onVoiceJoin(json) { root.handle(json) }
    }
    // Signed out or switched account: nothing of the last one stays.
    Connections {
        target: Session
        function onPhaseChanged() {
            if (Session.phase !== Session.Ready)
                root.cards.clear()
        }
    }

    readonly property bool wanted: cards.count > 0
    onWantedChanged: {
        if (wanted) {
            closeLater.stop()
            open()
        } else {
            // The last card's exit plays first.
            closeLater.restart()
        }
    }
    Timer { id: closeLater; interval: 200; onTriggered: if (!root.wanted) root.close() }

    parent: Overlay.overlay
    // Over every other popup, Settings included.
    z: 1000
    padding: 0
    width: 356
    height: Math.max(1, stack.contentHeight)
    x: parent ? parent.width - width - 16 : 0
    y: parent ? parent.height - height - 84 : 0
    modal: false
    dim: false
    focus: false
    closePolicy: Popup.NoAutoClose
    enter: null
    exit: null
    background: null

    contentItem: ListView {
        id: stack
        interactive: false
        spacing: 8
        model: root.cards
        implicitWidth: 356
        implicitHeight: contentHeight
        property bool hovered: hoverArea.hovered
        HoverHandler { id: hoverArea; enabled: Theme.hoverUi }

        delegate: VoiceJoinCard {
            id: item
            required property string cardId
            required property string json
            view: JSON.parse(json)
            hold: root.hold
            onOpened: root.report(cardId, "open")
            onJoined: root.report(cardId, "join")
            onClosed: root.report(cardId, "closed")
        }

        // The toast's motion: rise its own height and fade in over 200 ms;
        // out over 140 ms. Under reduced motion only the fade (100 ms).
        add: Transition {
            ParallelAnimation {
                NumberAnimation { property: "opacity"; from: 0; to: 1; duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut }
                NumberAnimation {
                    property: "y"
                    from: Theme.reducedMotion ? ViewTransition.destination.y : ViewTransition.destination.y + 74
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
