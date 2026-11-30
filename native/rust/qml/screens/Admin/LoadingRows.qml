pragma ComponentBehavior: Bound
import QtQuick
import com.yap.native
import Yap.Ui

// Static rows at the real row height while a list loads (states.tsx
// SkeletonRows): a ply-2 box with hairlines, each row an avatar block and
// two dithered bars. Announced once by its label; bind `running`.
LoadingView {
    id: root

    property int rows: 3
    property int rowHeight: 60
    property bool avatar: true

    skeleton: Rectangle {
        implicitHeight: list.implicitHeight
        radius: Theme.radius
        color: Theme.ply2
        border.width: 1
        border.color: Theme.line
        SkeletonRows {
            id: list
            width: parent.width
            count: root.rows
            rowHeight: root.rowHeight
            avatar: root.avatar ? 32 : 0
            lines: root.rowHeight >= 44 ? 2 : 1
            inset: 16
            rules: true
        }
    }
}
