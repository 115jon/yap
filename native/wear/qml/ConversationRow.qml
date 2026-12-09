import QtQuick
import Yap.Ui
import Yap.Wear

// A conversation on the watch's home list, on DmListModel's roles: the
// avatar with its presence LED, the name (unread: Bricolage 700 in ink-1;
// read: 600 in ink-2), one line under it, and the unread mark at the
// trailing edge. `inset` is the side margin; the list binds it to the
// bezel's curve. The whole 48 dp row is the target; a press is tint-3.
Item {
    id: row
    // TalkBack still reads a pooled row: hide it until the list reuses it.
    ListView.onPooled: visible = false
    ListView.onReused: visible = true

    required property var model
    required property string channelId
    required property string name
    required property string avatar
    required property string initials
    required property string presence
    required property string customStatus
    required property string game
    required property bool unread
    required property int mentions
    required property bool notifyMuted
    // The last message in one line (DmListModel's preview role; empty until
    // the core knows it): until then the line falls back to what they play
    // or their custom status.
    readonly property string preview: model.preview ?? ""
    readonly property string second: preview.length > 0 ? preview
        : game.length > 0 ? qsTr("Playing %1").arg(game) : customStatus

    property real inset: WatchTheme.gutter
    signal selected()

    height: WatchTheme.row

    Accessible.role: Accessible.Button
    Accessible.name: qsTr("Open conversation with %1").arg(name)
        + (mentions > 0 ? qsTr(", %n unread", "", mentions) : unread ? qsTr(", unread") : "")
    Accessible.onPressAction: row.selected()

    Rectangle {
        x: row.inset
        width: row.width - 2 * row.inset
        height: row.height
        radius: Theme.radius
        color: tap.pressed ? Theme.tint3 : "transparent"
    }
    WatchAvatar {
        id: face
        x: row.inset + 4
        anchors.verticalCenter: parent.verticalCenter
        initials: row.initials
        source: row.avatar
        presence: row.presence
    }
    UnreadMark {
        id: mark
        x: row.width - row.inset - 6 - width
        anchors.verticalCenter: parent.verticalCenter
        unread: row.unread
        count: row.mentions
    }
    Column {
        x: face.x + face.width + 10
        width: (mark.visible ? mark.x - 8 : row.width - row.inset - 6) - x
        anchors.verticalCenter: parent.verticalCenter
        Text {
            width: parent.width
            height: Theme.type.authorLine
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: row.name
            elide: Text.ElideRight
            color: row.unread ? Theme.ink1 : row.notifyMuted ? Theme.ink3 : Theme.ink2
            font: row.unread ? Theme.type.author : Theme.type.control
        }
        Text {
            visible: row.second.length > 0
            width: parent.width
            height: Theme.type.descriptionLine
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: row.second
            elide: Text.ElideRight
            color: row.unread ? Theme.ink2 : Theme.ink3
            font: Theme.type.description
        }
    }
    TapHandler {
        id: tap
        onTapped: row.selected()
    }
}
