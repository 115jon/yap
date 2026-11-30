pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui
import Yap.Platform

// TikTok and Instagram (LinkEmbed.tsx TikTokEmbed :1176, InstagramEmbed
// :3971): a compact 400 card. The header, the author (32 px avatar, name,
// verified mark), then the media on black at the post's aspect (portrait
// stops at 560 and pillarboxes): a carousel with chevrons and dots when
// there is more than one (a finger swipes it sideways), videos playing in
// place through the API's media proxy, pictures opening the viewer. Then likes, comments and views, the
// caption (Instagram leads with the author), "View all N comments" and the
// sound chip. The card asks the server for fresh media when it shows; with
// nothing playable TikTok falls back to its own player (WebEmbedPlayer).
Rectangle {
    id: root

    required property var embed
    property int maxWidth: 640
    property Item clipTo: null

    signal openLink(string url)
    signal openImage(var images, int index)
    signal expandVideo(string source, int position)

    property int index: 0
    readonly property var media: embed.media ?? []
    // More than one picture or video: the stage swipes and pages.
    readonly property bool paging: media.length > 1
    // The slides' offset from the finger's drag (px), and a settle under way.
    property real dragX: 0
    property bool settling: false
    readonly property var current: media.length > 0 ? media[Math.min(index, media.length - 1)] : null
    readonly property real stageAspect: current && current.w > 0 && current.h > 0 ? current.w / current.h : embed.aspect

    width: Math.min(maxWidth, 400)
    height: body.implicitHeight + 24
    radius: Theme.radius
    color: Theme.ply2
    border.width: 1
    border.color: Theme.line

    // Asks for fresh media once per post: when the card shows, and again when
    // a pooled row is reused for another one.
    property bool hydrated: false
    property string hydratedPage: ""
    function hydrate() {
        const page = embed.page
        if (hydrated && page === hydratedPage)
            return
        hydrated = true
        hydratedPage = page
        index = 0
        Embeds.hydrate(embed.provider.toLowerCase(), page)
    }
    Component.onCompleted: hydrate()
    onEmbedChanged: {
        // A pooled row handed another post starts at rest.
        resetSwipe()
        hydrate()
    }
    onPagingChanged: if (!paging) resetSwipe()

    function goTo(at) {
        resetSwipe()
        index = Math.max(0, Math.min(media.length - 1, at))
    }
    function step(by) {
        goTo(index + by)
    }
    // At rest, at the slide it is on: a swipe's own state is dropped.
    function resetSwipe() {
        // Also called while the card is still being made.
        if (settleAnim)
            settleAnim.stop()
        settling = false
        dragX = 0
    }
    // The finger drags `t` px from where the swipe began: the slides follow
    // it, resisting past the first and last (the rubber band).
    function dragBy(t) {
        const w = stage.width
        if ((t > 0 && index <= 0) || (t < 0 && index >= media.length - 1)) {
            const room = w * 0.4
            dragX = Math.sign(t) * room * (1 - 1 / (Math.abs(t) * 0.6 / room + 1))
        } else {
            dragX = Math.max(-w, Math.min(w, t))
        }
    }
    // The finger let go (or was taken away: `lost`) at `speed` px/s: a flick
    // or past half goes to the next slide that way, otherwise it comes back.
    function settleSwipe(speed, lost) {
        const w = stage.width
        const at = dragX
        if (w <= 0 || !paging) {
            resetSwipe()
            return
        }
        const fling = 450
        let dir = 0
        if (!lost && at !== 0) {
            if (Math.abs(speed) > fling)
                dir = Math.sign(speed) === Math.sign(at) ? -Math.sign(at) : 0
            else if (Math.abs(at) > w / 2)
                dir = -Math.sign(at)
        }
        if (index + dir < 0 || index + dir >= media.length)
            dir = 0
        if (at === 0 && dir === 0)
            return
        settling = true
        if (Theme.reducedMotion || at === 0) {
            finishSwipe(dir)
            return
        }
        settleAnim.stop()
        settleAnim.dir = dir
        settleAnim.from = at
        settleAnim.to = -dir * w
        settleAnim.restart()
    }
    function finishSwipe(dir) {
        settling = false
        if (dir !== 0)
            index = Math.max(0, Math.min(media.length - 1, index + dir))
        dragX = 0
    }
    NumberAnimation {
        id: settleAnim
        property int dir: 0
        target: root
        property: "dragX"
        duration: Theme.dur3
        easing.type: Easing.BezierSpline
        easing.bezierCurve: Theme.easeOut
        onFinished: root.finishSwipe(dir)
    }

    // A neighbour of the slide on screen while it is dragged in: a picture,
    // or a video's poster under the play disc (never a second video).
    component PosterSlide: Item {
        id: poster
        property var slide: null
        property bool loadable: true
        readonly property string src: !slide ? "" : slide.type === "image" ? slide.src : (slide.poster ?? "")
        Accessible.ignored: true
        Image {
            anchors.fill: parent
            visible: poster.src.length > 0
            source: poster.loadable ? poster.src : ""
            fillMode: Image.PreserveAspectFit
            asynchronous: true
            sourceSize: Qt.size(Math.ceil(width * 2), Math.ceil(height * 2))
        }
        PlayDisc {
            anchors.centerIn: parent
            visible: !!poster.slide && poster.slide.type === "video"
        }
    }

    function images() {
        return media.filter(m => m.type === "image").map(m => ({ url: m.src, name: "", size: "", kind: "image" }))
    }
    function openPicture(at) {
        const list = media.filter(m => m.type === "image")
        const i = list.indexOf(media[at])
        root.openImage(images(), Math.max(0, i))
    }

    Column {
        id: body
        x: 12
        y: 12
        width: parent.width - 24
        spacing: 8

        EmbedHeader {
            width: parent.width
            provider: root.embed.provider
            colour: root.embed.color
            timestamp: root.embed.timestamp ?? ""
            openTip: root.embed.open
            url: root.embed.url
            onOpenLink: url => root.openLink(url)
        }

        // SocialAuthorRow
        Row {
            visible: root.embed.authorName.length > 0
            width: parent.width
            spacing: 8
            Rectangle {
                width: 32
                height: 32
                radius: Theme.radius
                color: Theme.tint3
                clip: true
                Image {
                    anchors.fill: parent
                    source: root.embed.authorAvatar
                    fillMode: Image.PreserveAspectCrop
                    asynchronous: true
                    sourceSize: Qt.size(64, 64)
                }
            }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                width: Math.min(implicitWidth, parent.width - 32 - 8 - (verified.visible ? 24 : 0))
                textFormat: Text.PlainText
                text: root.embed.authorName
                elide: Text.ElideRight
                color: Theme.ink1
                font.family: Theme.type.panelTitle.family
                font.pixelSize: 13
                font.underline: authorHover.hovered && root.embed.authorUrl.length > 0
                HoverHandler { id: authorHover; cursorShape: root.embed.authorUrl.length > 0 ? Qt.PointingHandCursor : Qt.ArrowCursor }
                TapHandler { enabled: root.embed.authorUrl.length > 0; onTapped: root.openLink(root.embed.authorUrl) }
            }
            Icon {
                id: verified
                anchors.verticalCenter: parent.verticalCenter
                visible: root.embed.verified === true
                name: "verified"
                variant: "active"
                size: Theme.iconSm
                color: Theme.accentInk
            }
        }

        // The media: a carousel on black. A touch swipes it sideways (the
        // slide follows the finger, the next one beside it; a flick or past
        // half settles, the ends give); chevrons, dots and keys page too.
        Rectangle {
            id: stage
            visible: root.embed.renderable
            width: parent.width
            height: Math.min(root.embed.maxHeight, Math.round(width / Math.max(0.2, root.stageAspect)))
            radius: Theme.radiusSheet * 2
            color: "#000000"
            clip: true

            // What CarouselClaims reads: the gestures around the card
            // (swipe to reply, the pager's pan) decline a touch that began
            // here while the stage can page.
            readonly property bool claimsTouch: root.paging && visible
            readonly property Item clipTo: root.clipTo
            Component.onCompleted: CarouselClaims.add(stage)
            Component.onDestruction: CarouselClaims.remove(stage)
            onVisibleChanged: if (!visible) root.resetSwipe()

            // One picture is not a thing to page: no node, no actions.
            Accessible.ignored: !root.paging
            Accessible.role: Accessible.Grouping
            Accessible.name: root.paging ? qsTr("Media %1 of %2").arg(root.index + 1).arg(root.media.length) : ""
            Accessible.onIncreaseAction: root.step(1)
            Accessible.onDecreaseAction: root.step(-1)
            Accessible.onScrollLeftAction: root.step(1)
            Accessible.onScrollRightAction: root.step(-1)

            // The slides sit side by side and move together with the
            // finger. The one on screen is the real one (a video plays or
            // shows its poster, a picture opens); the neighbours are pictures
            // only (a video's is its poster), so no second video is made.
            Item {
                id: track
                width: stage.width
                height: stage.height
                x: root.dragX

                PosterSlide {
                    x: -stage.width
                    width: stage.width
                    height: stage.height
                    visible: root.dragX > 0
                    slide: root.paging && root.index > 0 ? root.media[root.index - 1] : null
                    loadable: stage.visible && (Theme.touch || root.dragX !== 0)
                }
                PosterSlide {
                    x: stage.width
                    width: stage.width
                    height: stage.height
                    visible: root.dragX < 0
                    slide: root.paging && root.index < root.media.length - 1 ? root.media[root.index + 1] : null
                    loadable: stage.visible && (Theme.touch || root.dragX !== 0)
                }

                Item {
                    id: currentSlide
                    width: stage.width
                    height: stage.height

                    Loader {
                        anchors.fill: parent
                        active: root.current !== null && root.current.type === "video"
                        sourceComponent: InlineVideo {
                            source: root.current.src
                            poster: root.current.poster
                            aspect: root.stageAspect
                            durationHint: root.current.duration
                            animated: root.current.gif === true
                            framed: false
                            clipTo: root.clipTo
                            name: root.embed.title
                            link: root.embed.url
                            onExpandRequested: (source, position) => root.expandVideo(source, position)
                        }
                    }
                    Image {
                        anchors.fill: parent
                        visible: root.current !== null && root.current.type === "image"
                        source: visible ? root.current.src : ""
                        fillMode: Image.PreserveAspectFit
                        asynchronous: true
                        sourceSize: Qt.size(Math.ceil(width * 2), Math.ceil(height * 2))
                        // A tap opens it; a swipe that starts on it is the
                        // carousel's, not a tap (the drag threshold ends it).
                        TapHandler {
                            onTapped: root.openPicture(root.index)
                        }
                        HoverHandler { cursorShape: Qt.PointingHandCursor }
                        Accessible.role: Accessible.Button
                        Accessible.name: qsTr("Open picture")
                        Accessible.onPressAction: root.openPicture(root.index)
                        Text {
                            anchors.centerIn: parent
                            visible: parent.status === Image.Error
                            textFormat: Text.PlainText
                            text: qsTr("Media unavailable")
                            color: "#b4b4ba"
                            font: Theme.type.captionStrong
                        }
                    }
                }
            }

            // The touch swipe, over the slides and under the chevrons and
            // dots (their taps keep the point). A layer of its own so it
            // sees a touch before the picture's or the video's handlers,
            // which it then takes the touch from once it moves sideways.
            Item {
                anchors.fill: parent
                DragHandler {
                    id: swipe

                    // Which way the touch set off, decided once per touch
                    // from its first steps: a vertical one is the list's
                    // (it scrolls) and this never takes it; a sideways one
                    // is this carousel's, whatever the finger does after.
                    property bool decided: false
                    property bool refused: false
                    // The drag was taken away: it settles back, not on.
                    property bool lost: false
                    property var samples: []

                    target: null
                    // Fingers only: a mouse keeps the chevrons and keys.
                    acceptedDevices: PointerDevice.TouchScreen
                    enabled: root.paging && stage.visible && !root.settling
                    yAxis.enabled: false
                    // No axis, so no drag, until the touch is decided sideways.
                    xAxis.enabled: active || (decided && !refused)
                    // Once it holds the touch nothing else takes it: not
                    // the list, the row's swipe to reply or the pager's pan
                    // (they also decline it, by CarouselClaims). It may
                    // take it from the picture's or the video's own tap.
                    grabPermissions: PointerHandler.CanTakeOverFromItems
                        | PointerHandler.CanTakeOverFromHandlersOfDifferentType
                        | PointerHandler.ApprovesCancellation

                    function decide() {
                        if (decided)
                            return
                        const dx = centroid.scenePosition.x - centroid.scenePressPosition.x
                        const dy = centroid.scenePosition.y - centroid.scenePressPosition.y
                        if (Math.abs(dx) < 6 && Math.abs(dy) < 6)
                            return
                        refused = Math.abs(dy) > Math.abs(dx)
                        decided = true
                    }
                    // Each touch starts undecided; a lift ends what it was.
                    onGrabChanged: transition => {
                        if (transition !== PointerDevice.GrabExclusive) {
                            decided = false
                            refused = false
                        }
                    }
                    onCentroidChanged: if (!active) decide()
                    onActiveTranslationChanged: {
                        if (!active)
                            return
                        samples.push({ t: Date.now(), x: activeTranslation.x })
                        if (samples.length > 12)
                            samples.shift()
                        root.dragBy(activeTranslation.x)
                    }
                    // Its drag holds the list still.
                    property bool holding: false
                    onCanceled: lost = true
                    onActiveChanged: {
                        // Set here, not bound: a binding that read `interactive`
                        // would loop with the hold below.
                        holding = active && root.clipTo !== null && "interactive" in root.clipTo
                        if (active) {
                            lost = false
                            samples = []
                            return
                        }
                        // `canceled` follows this when the touch was taken.
                        const speed = swipe.speed()
                        Qt.callLater(() => {
                            if (swipe.active)
                                return
                            const taken = swipe.lost
                            swipe.lost = false
                            root.settleSwipe(taken ? 0 : speed, taken)
                        })
                    }
                    // The finger's speed at the lift, px/s (sideways, signed):
                    // over the last 100 ms of its path; 0 if it had stopped.
                    function speed() {
                        const n = samples.length
                        if (n < 2)
                            return 0
                        const last = samples[n - 1]
                        if (Date.now() - last.t > 80)
                            return 0
                        let first = samples[0]
                        for (let i = n - 2; i >= 0; --i) {
                            if (last.t - samples[i].t > 100)
                                break
                            first = samples[i]
                        }
                        const span = last.t - first.t
                        return span > 0 ? (last.x - first.x) / span * 1000 : 0
                    }
                }
                // The list holds still while a slide is dragged (as under a
                // message's swipe to reply), whatever the finger drifts.
                Binding {
                    target: root.clipTo
                    when: swipe.holding
                    property: "interactive"
                    value: false
                    restoreMode: Binding.RestoreBindingOrValue
                }
            }

            // CarouselControls: ply-3 chevrons and position dots. Their taps
            // take the point (ReleaseWithinBounds), so a touch does not also
            // reach the slide under them.
            Rectangle {
                visible: root.media.length > 1 && root.index > 0
                x: 8
                anchors.verticalCenter: parent.verticalCenter
                width: 32
                height: 32
                radius: 16
                color: prevHover.hovered ? Theme.ply4 : Theme.ply3
                EaseColor on color {}
                border.width: 1
                border.color: Theme.line
                Icon { anchors.centerIn: parent; name: "chevronLeft"; size: Theme.iconSm; color: Theme.ink1 }
                HoverHandler { id: prevHover; cursorShape: Qt.PointingHandCursor }
                TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: root.step(-1) }
                Accessible.role: Accessible.Button
                Accessible.name: qsTr("Previous media")
                Accessible.onPressAction: root.step(-1)
            }
            Rectangle {
                visible: root.media.length > 1 && root.index < root.media.length - 1
                anchors.right: parent.right
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                width: 32
                height: 32
                radius: 16
                color: nextHover.hovered ? Theme.ply4 : Theme.ply3
                EaseColor on color {}
                border.width: 1
                border.color: Theme.line
                Icon { anchors.centerIn: parent; name: "chevronRight"; size: Theme.iconSm; color: Theme.ink1 }
                HoverHandler { id: nextHover; cursorShape: Qt.PointingHandCursor }
                TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: root.step(1) }
                Accessible.role: Accessible.Button
                Accessible.name: qsTr("Next media")
                Accessible.onPressAction: root.step(1)
            }
            Row {
                visible: root.media.length > 1
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 8
                spacing: 6
                Repeater {
                    model: root.media.length
                    Rectangle {
                        required property int index
                        width: 6
                        height: 6
                        radius: 3
                        color: Theme.ink1
                        opacity: index === root.index ? 1 : 0.45
                        scale: index === root.index ? 1 : 0.8
                        HoverHandler { cursorShape: Qt.PointingHandCursor }
                        TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: root.goTo(parent.index) }
                    }
                }
            }
            focus: false
            Keys.onLeftPressed: root.step(-1)
            Keys.onRightPressed: root.step(1)
        }

        // Nothing playable: the cover while it loads, then TikTok's player.
        Item {
            visible: !root.embed.renderable
            width: parent.width
            height: Math.min(root.embed.maxHeight, Math.round(width * 16 / 9))
            WebEmbedPlayer {
                anchors.fill: parent
                visible: root.embed.iframe.length > 0 && (root.embed.state === "iframe" || root.embed.state === "ready")
                url: root.embed.iframe
                link: root.embed.url
                poster: root.embed.cover
                label: root.embed.title
                clipTo: root.clipTo
            }
            Rectangle {
                anchors.fill: parent
                visible: !(root.embed.iframe.length > 0 && (root.embed.state === "iframe" || root.embed.state === "ready"))
                radius: Theme.radiusSheet * 2
                color: "#000000"
                clip: true
                Image {
                    anchors.fill: parent
                    source: root.embed.cover
                    fillMode: Image.PreserveAspectCrop
                    opacity: root.embed.state === "loading" ? 0.5 : 1
                    asynchronous: true
                    sourceSize: Qt.size(Math.ceil(width * 2), Math.ceil(height * 2))
                }
                PlayDisc {
                    anchors.centerIn: parent
                    visible: root.embed.state !== "loading"
                }
                Rectangle {
                    anchors.centerIn: parent
                    visible: root.embed.state === "loading"
                    width: 48
                    height: 48
                    radius: 24
                    color: Theme.ply3
                    border.width: 1
                    border.color: Theme.line
                    Spinner {
                        anchors.centerIn: parent
                        running: root.embed.state === "loading"
                        size: Theme.iconLg
                        color: Theme.ink1
                        Accessible.ignored: true
                    }
                    Accessible.role: Accessible.Indicator
                    Accessible.name: qsTr("Loading %1").arg(root.embed.provider)
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.openLink(root.embed.url)
                }
            }
        }

        // SocialMetrics
        Row {
            visible: root.embed.renderable && (root.embed.likes.length > 0 || root.embed.comments.length > 0 || root.embed.views.length > 0)
            spacing: 16
            Repeater {
                model: [
                    { icon: "like", value: root.embed.likes, tip: qsTr("Likes") },
                    { icon: "chat", value: root.embed.comments, tip: qsTr("Comments") },
                    { icon: "eye", value: root.embed.views, tip: qsTr("Views") }
                ].filter(m => m.value.length > 0)
                Row {
                    required property var modelData
                    spacing: 6
                    Accessible.role: Accessible.StaticText
                    Accessible.name: modelData.tip + " " + modelData.value
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: parent.modelData.icon; size: Theme.iconSm; color: Theme.ink2 }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: parent.modelData.value
                        color: Theme.ink2
                        font: Theme.type.num
                    }
                }
            }
        }

        Text {
            visible: root.embed.renderable && root.embed.caption.length > 0
            width: parent.width
            textFormat: Text.PlainText
            text: (root.embed.captionAuthor.length > 0 ? root.embed.captionAuthor + " " : "") + root.embed.caption
            wrapMode: Text.Wrap
            color: Theme.ink1
            font: Theme.type.description
            lineHeight: 20
            lineHeightMode: Text.FixedHeight
        }

        Text {
            visible: root.embed.renderable && root.embed.commentsLink.length > 0
            textFormat: Text.PlainText
            text: root.embed.commentsLink
            color: commentsHover.hovered ? Theme.ink1 : Theme.ink3
            EaseColor on color {}
            font: Theme.type.caption
            HoverHandler { id: commentsHover; cursorShape: Qt.PointingHandCursor }
            TapHandler { onTapped: root.openLink(root.embed.url) }
        }

        SocialAudioChip {
            visible: root.embed.renderable && root.embed.audio !== null
            width: parent.width
            audio: root.embed.audio
            clipTo: root.clipTo
        }
    }
}
