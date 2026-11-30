pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// Photo strip (widgets/Photos.tsx): one to four of the owner's pictures,
// cropped into fixed boxes so the plate never changes shape, with an
// optional caption. GIFs hold still until hovered (WidgetImage).
// A tap on a picture asks for it full screen (`photoRequested`: every photo
// of the widget and the tapped one's place; the app's viewer shows them),
// not while the board is being edited (`interactive`).
// S: one picture. M: stacked (one or two) or a 2 x 2 grid (three: the
// first across the top). L: side by side.
WidgetPlate {
    id: root

    required property var widget
    required property var boardData
    required property var ctx
    // false while editing: a press selects the widget, never a picture.
    property bool interactive: true

    // The widget's pictures as the viewers take them ({ url, name, mime,
    // gif, kind }) and the tapped one's index among them.
    signal photoRequested(var photos, int index)

    readonly property var photos: widget.cfg?.photos ?? []
    readonly property var shown: photos.slice(0, size === "S" ? 1 : 4)
    readonly property string caption: widget.cfg?.caption ?? ""
    readonly property bool showCaption: caption.length > 0 && size !== "S" && shown.length > 0
    readonly property int gap: 4

    kind: widget.type
    size: widget.size
    draft: widget.draft ?? false
    readout: photos.length > 0 ? String(photos.length) : ""

    // The widget's pictures for a viewer, and photo `at` of those shown.
    function viewerItems() {
        return photos.filter(p => (p.url ?? "").length > 0).map(p => ({
            url: p.url,
            // Empty: the viewer names a saved file from the link (an alt is
            // a sentence, not a file name).
            name: "",
            mime: "",
            gif: /\.gif(?:$|[?#])/i.test(p.url),
            kind: "image"
        }))
    }
    function openPhoto(at) {
        if (!interactive || !shown[at] || (shown[at].url ?? "").length === 0)
            return
        // `shown` leads `photos`, so its place among the ones with a link
        // is the count of those before it.
        let place = 0
        for (let i = 0; i < at; ++i) {
            if ((photos[i].url ?? "").length > 0)
                ++place
        }
        const items = viewerItems()
        if (items.length > 0)
            photoRequested(items, Math.min(place, items.length - 1))
    }

    // The box for photo `i` of `n` in a `w` x `h` area.
    function cellRect(i, n, w, h) {
        const g = gap
        if (size === "L") {
            const cw = (w - g * (n - 1)) / n
            return { x: i * (cw + g), y: 0, w: cw, h: h }
        }
        if (size === "M" && n > 2) {
            const cw = (w - g) / 2
            const ch = (h - g) / 2
            if (n === 3) {
                if (i === 0)
                    return { x: 0, y: 0, w: w, h: ch }
                return { x: (i - 1) * (cw + g), y: ch + g, w: cw, h: ch }
            }
            return { x: (i % 2) * (cw + g), y: Math.floor(i / 2) * (ch + g), w: cw, h: ch }
        }
        const rh = (h - g * (n - 1)) / n
        return { x: 0, y: i * (rh + g), w: w, h: rh }
    }

    WidgetEmpty {
        visible: root.shown.length === 0
        icon: "image"
        title: root.ctx?.isOwner ? qsTr("No photos yet") : qsTr("No photos")
        hint: root.ctx?.isOwner && root.size !== "S" ? qsTr("Add up to 4 in Edit board.") : ""
    }

    Item {
        id: strip
        visible: root.shown.length > 0
        width: parent.width
        height: parent.height - (root.showCaption ? captionText.height + 10 : 0)
        Accessible.role: Accessible.List
        Accessible.name: qsTr("Photos")

        Repeater {
            model: root.shown
            delegate: WidgetImage {
                id: photo
                required property var modelData
                required property int index
                readonly property var box: root.cellRect(index, root.shown.length, strip.width, strip.height)
                x: Math.round(box.x)
                y: Math.round(box.y)
                width: Math.round(box.x + box.w) - x
                height: Math.round(box.y + box.h) - y
                source: modelData.url ?? ""
                alt: modelData.alt ?? ""
                decodeWidth: Math.max(160, Math.min(960, Math.ceil(width * 2)))

                // A tap opens it; a scroll or a drag that starts on it is
                // not a tap (TapHandler's drag threshold cancels it).
                Accessible.role: root.interactive ? Accessible.Button : Accessible.Graphic
                Accessible.name: alt.length > 0 ? alt : qsTr("Photo %1 of %2").arg(index + 1).arg(root.photos.length)
                Accessible.onPressAction: root.openPhoto(index)
                TapHandler {
                    enabled: root.interactive && photo.source.length > 0
                    onTapped: root.openPhoto(photo.index)
                }
                HoverHandler {
                    enabled: root.interactive && photo.source.length > 0
                    cursorShape: Qt.PointingHandCursor
                }
            }
        }
    }

    Text {
        id: captionText
        visible: root.showCaption
        anchors.bottom: parent.bottom
        width: parent.width
        textFormat: Text.PlainText
        text: root.caption
        wrapMode: Text.Wrap
        maximumLineCount: 2
        elide: Text.ElideRight
        color: Theme.ink3
        font: Theme.type.caption
    }
}
