import QtQuick
import com.yap.native
import Yap.Ui

// The Friends list loading (FriendsView.tsx skeleton): a branch label bar,
// then three 32 px rows of a 24 px avatar block and a name bar. The
// skeleton of a LoadingView, which names it.
Item {
    implicitHeight: rows.y + rows.height

    SkeletonRows {
        id: rows
        y: 8
        width: parent.width
        height: implicitHeight
        count: 3
        rowHeight: Theme.treeRow
        gap: 2
        avatar: 24
        avatarGap: 10
        inset: 8
        header: 26
    }
}
