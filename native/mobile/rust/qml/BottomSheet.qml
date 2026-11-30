import QtQuick
import Yap.Mobile
import Yap.Ui

// A bottom sheet (DESIGN.md "Dialogs, Sheets, Toasts": on a phone dialogs
// and menus are sheets): a float ply with a 4 px top corner over a scrim.
// Any phone surface can use it; put it in a full-window item and give it
// content:
//
//   BottomSheet {
//       id: sheet
//       anchors.fill: parent
//       title: qsTr("Delete message?")       // optional
//       contentHeight: column.implicitHeight
//       Column { id: column; width: parent.width; ... }
//   }
//   sheet.open()
//
// - It is as tall as its content when that fits in 80 % of the window.
//   Taller content rests at 60 % and a pull up takes it to full height
//   (under the status bar); `startFull` opens it there.
// - A drag down closes it (a fling does from anywhere), a tap on the scrim
//   closes it (a drag that sets off there does nothing), and so does Back.
//   The grip's touch reaches above the ply's edge, where a finger aiming
//   at the handle often lands. The predictive back gesture moves it
//   before it commits (Native's back layers).
// - A finger takes it at any frame, also on its way out after a drag, and
//   past its top detent it gives a little (DragSettle).
// - `flickable`: a list or Flickable inside that scrolls the content. It
//   scrolls only at the sheet's top detent, and a pull down from its top
//   edge moves the sheet instead (its top edge is the sheet's).
// - The keyboard pushes it up (Native.imeHeight); opening it hides a
//   keyboard that was up for something else.
FocusScope {
    id: sheet

    default property alias content: body.data
    property string title: ""
    // The content's height. The body is this tall, or what fits.
    property real contentHeight: 0
    property Flickable flickable: null
    property bool startFull: false
    // Light system bar icons while it is up (for a ground darker than the
    // themes' scrim leaves it).
    property bool darkBars: false

    // Up, or on its way in or out. Its own word: `visible` also goes false
    // when something above the sheet hides.
    property bool up: false
    readonly property bool opened: up
    signal closed()

    function open() {
        if (up && !closing)
            return
        closing = false
        thrown = false
        listPulls = false
        back = 0
        up = true
        Qt.inputMethod.hide()
        forceActiveFocus()
        Native.pushBackLayer(sheet)
        if (darkBars)
            Native.holdDarkBars(sheet)
        detent = startFull ? 2 : 1
        motion.settle(detentExtent(detent), motion.running ? motion.velocity : 0)
    }

    function close() {
        shut(motion.running ? motion.velocity : 0, false)
    }
    // `byDrag`: a drag let it go this way, and a finger may take it back.
    function shut(speed, byDrag) {
        if (!up || closing)
            return
        closing = true
        thrown = byDrag
        listPulls = false
        outerDrag = false
        detent = 0
        Native.popBackLayer(sheet)
        Native.releaseDarkBars(sheet)
        Qt.inputMethod.hide()
        motion.settle(0, speed)
    }

    // Native's back layer: the gesture's progress, its cancel, its commit.
    function backProgressed(progress) {
        backEase.stop()
        back = progress
    }
    function backCancelled() {
        backEase.restart()
    }
    function backInvoked() {
        close()
    }

    visible: up
    // TalkBack reads only the sheet while it is up (cpp/a11y.h).
    A11y.modal: up && !closing
    z: 100
    // Hidden from above while open (the page under it went away): gone at
    // once, and Back is given back.
    onVisibleChanged: if (!visible && up) {
        motion.jump(0)
        Native.popBackLayer(sheet)
        Native.releaseDarkBars(sheet)
        up = false
        closing = false
        thrown = false
        outerDrag = false
        detent = 0
        closed()
    }
    Component.onDestruction: {
        Native.popBackLayer(sheet)
        Native.releaseDarkBars(sheet)
    }

    // ---------- Geometry ----------
    readonly property real topGap: SafeArea.margins.top + 8
    readonly property real bottomPad: Math.max(SafeArea.margins.bottom, Native.gestureInset, Native.imeHeight)
    // On a tablet or in landscape the ply is at most 640 wide (Material's
    // bottom sheet), centred; the window's side insets count only where
    // it reaches them.
    readonly property real plyWidth: Math.min(width, 640)
    readonly property real plyX: Math.round((width - plyWidth) / 2)
    readonly property real insetLeft: Math.max(0, SafeArea.margins.left - plyX)
    readonly property real insetRight: Math.max(0, SafeArea.margins.right - plyX)
    readonly property real chrome: 20 + (title.length > 0 ? titleText.height + 12 : 0)
    readonly property real natural: chrome + contentHeight + bottomPad
    // The top detent: everything, or the window under the status bar.
    readonly property real full: Math.min(natural, height - topGap)
    // The resting detent: everything when it fits in 80 % of the window (a
    // menu's last row, often the destructive one, is not left under the
    // fold), else 60 % of the window; with the keyboard up, the top. So a
    // sheet whose content grows past 80 % while it is open drops to 60 %.
    readonly property real rest: Native.imeHeight > 0 || full <= Math.round(height * 0.8)
        ? full : Math.min(full, Math.round(height * 0.6))
    readonly property bool expandable: full > rest + 1
    readonly property bool atTop: detent === 2 || (detent === 1 && !expandable)

    // 0 closed, 1 resting, 2 full.
    property int detent: 0
    property bool closing: false
    // On its way out after a drag: a finger may still take it.
    property bool thrown: false
    readonly property bool takes: !closing || thrown
    // How much of the sheet shows, in px; `back` is the back gesture's
    // progress.
    property alias extent: motion.position
    property real back: 0
    readonly property real shown: Math.max(0, extent)

    readonly property bool dragging: drag.active || gripDrag.active || outerDrag
    // How far above the ply's edge the grip takes a touch.
    readonly property real gripAbove: 14

    DragSettle {
        id: motion
        direction: -1
        vertical: true
        high: sheet.full
        // Less than the ply goes past the window's foot (64).
        give: 40
        // A finger down on a moving sheet stops it there.
        surface: sheet.takes ? panel : null
        surfaceAbove: sheet.gripAbove
        onSettled: if (sheet.closing) {
            sheet.up = false
            sheet.closing = false
            sheet.thrown = false
            sheet.closed()
        }
    }

    function dragBegan(handler) {
        outerDrag = false
        caught()
        motion.grab(handler.centroid.scenePosition.y, handler.centroid.scenePressPosition.y, handler.dragThreshold)
    }
    // A drag Qt does not see: Android's, on a player's view over the ply
    // (MediaSheet). It moves the sheet as the grip's does; its speed is
    // Android's own (`velocity`, dp/s, down), and one taken away goes back.
    property bool outerDrag: false
    function outerDragBegan(at, press, threshold) {
        if (!up || !takes || dragging)
            return
        outerDrag = true
        caught()
        motion.grab(at, press, threshold)
    }
    function outerDragMoved(at) {
        if (outerDrag)
            motion.follow(at)
    }
    function outerDragEnded(velocity, cancelled) {
        if (!outerDrag)
            return
        outerDrag = false
        // Closed, or taken by a handler, under the finger.
        if (!up || closing || !motion.held || dragging)
            return
        if (cancelled) {
            goTo(Math.max(1, detent), 0)
            return
        }
        // DragSettle's rule: at an end it does not go on outward.
        const speed = -velocity
        const ended = (motion.position >= motion.dragHigh && speed > 0)
            || (motion.position <= motion.dragLow && speed < 0)
        motion.released = ended ? 0 : speed
        release()
    }
    // A sheet a drag sent away, taken back. Its detent is the lift's to say.
    function caught() {
        if (!closing)
            return
        // First: a layer that steps back over the sheet's (SoundboardSheet's)
        // is pushed when `closing` clears, and must end up above it.
        Native.pushBackLayer(sheet)
        closing = false
        thrown = false
        if (darkBars)
            Native.holdDarkBars(sheet)
    }
    // A drag something took away (`canceled`, right after it ends) is not
    // let go: it goes back where it was.
    property bool lost: false
    function dragEnded() {
        lost = false
        motion.release()
        Qt.callLater(letGo)
    }
    function letGo() {
        if (!up || closing || !motion.held || dragging)
            return
        if (lost)
            goTo(Math.max(1, detent), 0)
        else
            release()
    }

    function detentExtent(d) {
        return d === 2 ? full : d === 1 ? rest : 0
    }
    // Where a drag let go ends: the detent its speed carries it to, and a
    // fling always goes on its way.
    function release() {
        const stops = expandable ? [0, rest, full] : [0, rest]
        goTo(motion.pick(stops, Math.min(Math.max(1, detent), stops.length - 1), 0.4, 700), motion.released)
    }
    function goTo(d, speed) {
        if (d === 0) {
            shut(speed, true)
            return
        }
        detent = d
        motion.settle(detentExtent(d), speed)
    }
    // The content, the window or the keyboard changed under an open sheet.
    function refit() {
        if (!up || closing || motion.held)
            return
        if (detent === 2 && !expandable)
            detent = 1
        motion.retarget(detentExtent(detent))
    }
    onRestChanged: refit()
    onFullChanged: refit()

    NumberAnimation {
        id: backEase
        target: sheet
        property: "back"
        to: 0
        duration: Theme.dur2
        easing.type: Easing.BezierSpline
        easing.bezierCurve: Theme.easeOut
    }

    // ---------- Scrim ----------
    Rectangle {
        anchors.fill: parent
        color: Theme.scrim
        opacity: Math.min(1, sheet.shown / Math.max(1, sheet.rest)) * (1 - sheet.back * 0.4)
    }
    // Nothing under the sheet takes a touch; a tap off it closes it. A
    // drag that set off there is not a tap: it ends with the sheet up.
    MouseArea {
        anchors.fill: parent
        preventStealing: true
        property point from
        onPressed: mouse => from = Qt.point(mouse.x, mouse.y)
        onClicked: mouse => {
            if (Math.hypot(mouse.x - from.x, mouse.y - from.y) <= Qt.styleHints.startDragDistance)
                sheet.close()
        }
    }

    // ---------- The ply ----------
    Rectangle {
        id: panel
        // One px wider each side: at full width only the top edge of the
        // seam shows.
        x: sheet.plyX - 1
        width: sheet.plyWidth + 2
        y: parent.height - sheet.shown + sheet.back * 48
        // Past the window's foot, so a pull up never shows under it.
        height: sheet.full + 64
        color: Theme.ply3
        border.width: 1
        border.color: Theme.lineStrong
        topLeftRadius: Theme.radiusSheet
        topRightRadius: Theme.radiusSheet
        transformOrigin: Item.Bottom
        scale: 1 - sheet.back * 0.04

        // Touches on the ply stay on it.
        MouseArea { anchors.fill: parent }
        // A drag on the ply moves the sheet, unless an inner list has the
        // body (at the top detent); the handle and the title always do.
        DragHandler {
            id: drag
            target: null
            xAxis.enabled: false
            enabled: active || (sheet.takes && (sheet.flickable === null || !sheet.atTop))
            onActiveChanged: active ? sheet.dragBegan(drag) : sheet.dragEnded()
            onCentroidChanged: if (active) motion.follow(centroid.scenePosition.y)
            onCanceled: sheet.lost = true
        }
        // The grip: the handle and the title, and a strip above the ply's
        // edge (Material's 48 dp handle target, centred on the handle).
        Item {
            y: -sheet.gripAbove
            width: parent.width
            height: sheet.chrome + sheet.gripAbove
            // Its touches are the sheet's, not the scrim's.
            MouseArea { anchors.fill: parent }
            DragHandler {
                id: gripDrag
                target: null
                enabled: sheet.takes
                xAxis.enabled: false
                onActiveChanged: active ? sheet.dragBegan(gripDrag) : sheet.dragEnded()
                onCentroidChanged: if (active) motion.follow(centroid.scenePosition.y)
                onCanceled: sheet.lost = true
            }
        }

        // The handle (a squared grip).
        Rectangle {
            anchors.horizontalCenter: parent.horizontalCenter
            y: 8
            width: 32
            height: 4
            radius: Theme.radius
            color: Theme.inkOff
        }

        Text {
            id: titleText
            visible: sheet.title.length > 0
            x: 1 + 16 + sheet.insetLeft
            y: 24
            width: sheet.plyWidth - 32 - sheet.insetLeft - sheet.insetRight
            text: sheet.title
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            color: Theme.ink1
            // DESIGN.md: a sheet's title is 22 px Bricolage.
            font.family: Theme.type.sectionTitle.family
            font.weight: Theme.type.sectionTitle.weight
            font.pixelSize: Math.round(22 * Theme.textScale)
            font.letterSpacing: -0.22 * Theme.textScale
            Accessible.role: Accessible.Heading
        }

        Item {
            id: body
            x: 1 + sheet.insetLeft
            y: sheet.chrome
            width: sheet.plyWidth - sheet.insetLeft - sheet.insetRight
            height: Math.max(0, sheet.full - sheet.chrome - sheet.bottomPad)
            clip: true
        }
    }

    // ---------- The inner list ----------
    // It scrolls at the top detent only. A drag past its top edge there is
    // reported as overshoot with the content held in place (StopAtBounds),
    // and moves the sheet with the finger; letting go settles the sheet.
    // A Flickable drags past its bounds at half the finger's speed
    // (QQuickFlickable's handleMoveEvent), so the pull is twice the
    // overshoot: the sheet stays under the finger. From the top edge the
    // list's threshold is the sheet's to absorb (fling.cpp has lists drag in
    // step, threshold and all); one that scrolled there already spent it.
    Binding {
        target: sheet.flickable
        when: sheet.flickable !== null
        property: "interactive"
        value: sheet.atTop && !sheet.dragging && !sheet.closing
    }
    Binding {
        target: sheet.flickable
        when: sheet.flickable !== null
        property: "boundsBehavior"
        value: Flickable.DragOverBounds
    }
    Binding {
        target: sheet.flickable
        when: sheet.flickable !== null
        property: "boundsMovement"
        value: Flickable.StopAtBounds
    }
    // Content that fits still takes the drag, so its overshoot moves the
    // sheet (a Flickable's default only flicks what overflows).
    Binding {
        target: sheet.flickable
        when: sheet.flickable !== null
        property: "flickableDirection"
        value: Flickable.VerticalFlick
    }
    Connections {
        target: sheet.flickable
        enabled: sheet.up && !sheet.closing
        function onVerticalOvershootChanged() {
            sheet.listMoved()
        }
        function onContentYChanged() {
            sheet.listFresh = false
        }
        function onDraggingChanged() {
            const list = sheet.flickable
            if (list.dragging) {
                sheet.listFresh = list.atYBeginning
                sheet.listMoved()
                // It scrolls: the sheet goes on its way.
                if (!sheet.listPulls)
                    motion.carryOn()
                return
            }
            if (!sheet.listPulls)
                return
            sheet.listPulls = false
            if (!motion.held)
                return
            motion.release()
            // Back at its edge, the list had the finger again.
            if (sheet.extent === motion.base)
                sheet.goTo(sheet.detent, 0)
            else
                sheet.release()
        }
    }
    // The list's drag has not scrolled it yet; it moves the sheet.
    property bool listFresh: false
    property bool listPulls: false
    function listMoved() {
        const at = Math.max(0, -flickable.verticalOvershoot) * 2
        if (!flickable.dragging || (at === 0 && !listPulls))
            return
        if (!listPulls) {
            listPulls = true
            motion.grab(at, 0, listFresh ? Application.styleHints.startDragDistance : 0)
        } else {
            motion.follow(Math.max(at, motion.origin))
        }
    }
}
