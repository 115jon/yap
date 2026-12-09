import QtQuick
import Yap.Ui
import Yap.Wear

// The watch's list (Wear's ScalingLazyColumn, the Yap way): one column
// whose rows keep their size and ride the bezel's curve instead of
// shrinking, and fade into the black at the top and bottom. The fades are
// two ground-coloured scrims over the list, so no row pays for them.
// The crown scrolls it: crown(px), or the ListView by objectName "wearList".
Item {
    id: root

    property alias model: view.model
    property alias delegate: view.delegate
    property alias header: view.header
    property alias footer: view.footer
    property alias spacing: view.spacing
    property alias reuseItems: view.reuseItems
    property alias cacheBuffer: view.cacheBuffer
    property alias interactive: view.interactive
    // A list that lives at its end (a conversation): while it is there,
    // new rows keep it there.
    property bool follow: false
    property bool pinned: true
    readonly property alias count: view.count
    readonly property alias view: view
    readonly property bool atEnd: view.atYEnd

    // The side margin for content centred on `cy` (in the list's content
    // coordinates: a delegate's y + height / 2) that reaches `half` above
    // and below it. Bind a row's inset to it and the row follows the bezel.
    function curveAt(cy, half) {
        return WatchTheme.curve(Math.abs(cy - view.contentY - view.height / 2) + half)
    }

    // The crown: `px` > 0 moves toward the end. Ticks retarget a short
    // glide, so a turn reads as one movement.
    function crown(px) {
        const min = view.originY
        const max = Math.max(min, view.originY + view.contentHeight - view.height)
        const to = Math.max(min, Math.min(max, (glide.running ? glide.to : view.contentY) + px))
        glide.stop()
        pinned = to >= max - 1
        if (Theme.reducedMotion) {
            view.contentY = to
            view.returnToBounds()
            return
        }
        glide.from = view.contentY
        glide.to = to
        glide.start()
    }
    function toEnd() {
        glide.stop()
        view.positionViewAtEnd()
        pinned = true
    }

    ListView {
        id: view
        objectName: "wearList"
        anchors.fill: parent
        boundsBehavior: Flickable.StopAtBounds
        cacheBuffer: 96
        reuseItems: true
        pixelAligned: true
        onMovementStarted: {
            glide.stop()
            root.pinned = false
        }
        onMovementEnded: root.pinned = atYEnd
        onContentHeightChanged: if (root.follow && root.pinned) Qt.callLater(root.toEnd)
        // A list resting at its start stays there when its header grows
        // (it is laid out late; the call row comes and goes).
        property real restOrigin: 0
        onOriginYChanged: {
            if (!moving && !glide.running && Math.abs(contentY - restOrigin) < 1)
                contentY = originY
            restOrigin = originY
        }
    }
    NumberAnimation {
        id: glide
        target: view
        property: "contentY"
        duration: 90
        easing.type: Easing.OutQuad
        // Row heights are estimates until rows exist: never rest past an end.
        onFinished: view.returnToBounds()
    }

    // Top: solid under the time, then lets go in 12 dp, so a header at
    // WatchTheme.listTop rests clear of it. Bottom: the last 38 dp.
    readonly property color clear: Qt.rgba(WatchTheme.ground.r, WatchTheme.ground.g, WatchTheme.ground.b, 0)
    Rectangle {
        width: parent.width
        height: WatchTheme.timeBand + 12
        gradient: Gradient {
            GradientStop { position: 0; color: WatchTheme.ground }
            GradientStop { position: WatchTheme.timeBand / (WatchTheme.timeBand + 12); color: WatchTheme.ground }
            GradientStop { position: 1; color: root.clear }
        }
    }
    Rectangle {
        anchors.bottom: parent.bottom
        width: parent.width
        height: WatchTheme.edge + 4
        gradient: Gradient {
            GradientStop { position: 0; color: root.clear }
            GradientStop { position: 0.6; color: WatchTheme.ground }
            GradientStop { position: 1; color: WatchTheme.ground }
        }
    }
}
