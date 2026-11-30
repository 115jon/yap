pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// A list's placeholder: `count` rows of `rowHeight` (spaced by `gap`), each
// an optional leading `avatar` (its size, 0 for none) and one or two lines.
// `header` leaves a strip of that height above, with a short line in it,
// where the list has its section's heading. `rules` draws the hairline
// between rows. Put it in a LoadingView, which names it, delays it and
// fades it out.
Item {
    id: root

    property int count: 3
    property int rowHeight: Theme.treeRow
    property int gap: 0
    property int avatar: 0
    property int avatarGap: 12
    property int lines: 1
    property int lineHeight: 12
    property int inset: 0
    property int header: 0
    property bool rules: false
    // The longest line, before the row's own share of it.
    property int maxLine: 320

    readonly property real textWidth: Math.max(0, Math.min(maxLine,
        width - 2 * inset - (avatar > 0 ? avatar + avatarGap : 0)))

    implicitWidth: parent ? parent.width : 0
    implicitHeight: header + count * rowHeight + Math.max(0, count - 1) * gap
    Accessible.ignored: true

    SkeletonBlock {
        visible: root.header > 0
        x: root.inset
        y: Math.round((root.header - height) / 2)
        width: Math.min(72, root.width - 2 * root.inset)
        height: 10
    }
    Repeater {
        model: root.count
        delegate: Item {
            id: row
            required property int index
            y: root.header + index * (root.rowHeight + root.gap)
            width: root.width
            height: root.rowHeight

            SkeletonBlock {
                id: face
                visible: root.avatar > 0
                variant: "avatar"
                x: root.inset
                y: Math.round((row.height - height) / 2)
                width: root.avatar
                height: root.avatar
            }
            Item {
                x: root.inset + (root.avatar > 0 ? root.avatar + root.avatarGap : 0)
                y: Math.round((row.height - height) / 2)
                width: root.textWidth
                height: root.lines > 1 ? root.lineHeight + 6 + 10 : root.lineHeight
                SkeletonBlock {
                    width: Math.round(root.textWidth * [0.62, 0.44, 0.54, 0.36][row.index % 4])
                    height: root.lineHeight
                }
                SkeletonBlock {
                    visible: root.lines > 1
                    y: root.lineHeight + 6
                    width: Math.round(root.textWidth * [0.86, 0.7, 0.94, 0.6][row.index % 4])
                    height: 10
                }
            }
            Rectangle {
                visible: root.rules && row.index > 0
                width: parent.width
                height: 1
                color: Theme.line
            }
        }
    }
}
