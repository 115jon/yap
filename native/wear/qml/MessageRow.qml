import QtQuick
import Yap.Ui
import Yap.Wear

// One message in the reading column, on MessageListModel's roles. No
// avatar, no bubble and no colour: a new author group prints the name
// (Bricolage, ink-1; yours in ink-2) with the time in Martian beside it, a
// grouped message is only its text. The "New" line and the rule beside a
// message that mentions you are ink, not accent. Media stays on the
// phone: attachments are a silkscreen chip.
Item {
    id: row

    required property string author
    required property string html
    required property string time
    required property bool grouped
    required property bool mine
    required property bool pending
    required property bool failed
    required property bool mentioned
    required property bool newDivider
    required property string attachments
    required property string call
    required property bool blocked

    readonly property int files: attachments.length > 2 ? JSON.parse(attachments).length : 0
    readonly property var callLine: call.length > 0 ? JSON.parse(call) : null

    height: body.height

    // A message that mentions you: an ink rule beside it.
    Rectangle {
        visible: row.mentioned
        x: body.x - 8
        y: body.y + body.topPadding
        width: 2
        height: body.height - body.topPadding
        color: Theme.ink1
    }
    Column {
        id: body
        x: Math.round((row.width - width) / 2)
        width: WatchTheme.column
        topPadding: row.grouped && !row.newDivider ? 2 : 10
        spacing: 2

        Item {
            visible: row.newDivider
            width: parent.width
            height: Theme.type.silkLine + 4
            Text {
                id: fresh
                textFormat: Text.PlainText
                text: qsTr("New")
                color: Theme.ink1
                font: Theme.type.silk
            }
            Rectangle {
                x: fresh.width + 8
                y: Math.round(fresh.height / 2)
                width: parent.width - x
                height: 1
                color: Theme.ink3
            }
        }
        Item {
            visible: !row.grouped && row.callLine === null
            width: parent.width
            height: Theme.type.descriptionLine
            Text {
                width: parent.width - stamp.implicitWidth - 8
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: row.author
                elide: Text.ElideRight
                color: row.mine ? Theme.ink2 : Theme.ink1
                font: WatchTheme.author
            }
            Text {
                id: stamp
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: row.time
                color: Theme.ink3
                font: Theme.type.numSm
            }
        }
        Text {
            visible: row.callLine === null
            width: parent.width
            textFormat: row.blocked ? Text.PlainText : Text.RichText
            text: row.blocked ? qsTr("Blocked message") : Theme.richText(row.html, false, row.mentioned)
            wrapMode: Text.Wrap
            color: row.blocked || row.pending ? Theme.ink3 : Theme.ink1
            font: Theme.type.message
        }
        Text {
            visible: row.callLine !== null
            width: parent.width
            textFormat: Text.PlainText
            text: row.callLine?.text ?? ""
            wrapMode: Text.Wrap
            color: Theme.ink2
            font: Theme.type.description
        }
        Rectangle {
            visible: row.files > 0
            width: chip.implicitWidth + 12
            height: 20
            radius: Theme.radius
            color: "transparent"
            border.width: 1
            border.color: Theme.lineStrong
            Text {
                id: chip
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: row.files === 1 ? qsTr("1 attachment") : qsTr("%1 attachments").arg(row.files)
                color: Theme.ink2
                font: Theme.type.silk
            }
        }
        Text {
            visible: row.failed
            textFormat: Text.PlainText
            text: qsTr("Not sent")
            color: Theme.dangerInk
            font: Theme.type.caption
        }
    }
}
