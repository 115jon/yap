import QtQuick
import com.yap.native
import Yap.Ui

// Everyone in the call as a strip above the stage bar while a tile is on
// stage (VoiceStage.tsx MembersTray): 144 px 16:9 thumbnails, 8 px apart,
// centred while they fit; it scrolls once they do not. The tile on stage
// keeps its avatar and takes the accent edge. Only the tiles the layout
// shows (`shownIds`, the More menu's filters) are in it: a Row, which
// leaves hidden tiles out of its spacing as a ListView would not.
Item {
    id: root

    // The tile ids the layout shows; null shows every tile.
    property var shownIds: null

    implicitHeight: 81 + 16 + 1

    Flickable {
        id: list
        anchors.top: parent.top
        anchors.topMargin: 8
        anchors.horizontalCenter: parent.horizontalCenter
        width: Math.min(parent.width - 32, contentWidth)
        height: 81
        contentWidth: strip.width
        contentHeight: height
        flickableDirection: Flickable.HorizontalFlick
        clip: contentWidth > width
        interactive: contentWidth > width
        boundsBehavior: Flickable.StopAtBounds
        Accessible.role: Accessible.List
        Accessible.name: qsTr("Participants")

        Row {
            id: strip
            spacing: 8
            Repeater {
                model: VoiceTileModel
                delegate: VoiceTile {
                    width: 144
                    height: 81
                    tray: true
                    shown: root.shownIds === null || root.shownIds.indexOf(tileId) >= 0
                    // Scrolled out of the strip: its still is not decoded.
                    inView: x + width > list.contentX && x < list.contentX + list.width
                }
            }
        }
    }

    Rectangle {
        anchors.bottom: parent.bottom
        width: parent.width
        height: 1
        color: Theme.line
    }
}
