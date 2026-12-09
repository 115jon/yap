pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui
import Yap.Wear

// One conversation: the messages in the reading column on
// MessageListModel, newest at the end, where the list opens and stays
// while you are there. The last thing in it is the Reply key; replying
// itself (voice, the phone) is the shell's.
RoundPage {
    id: page

    // The other person's name, printed on the rule at the top.
    property string title: ""
    // False until the open channel is this one, so the last one's
    // messages never show under this name.
    property bool ready: true

    signal replyRequested()

    function crown(px) {
        list.crown(px)
    }

    DialList {
        id: list
        anchors.fill: parent
        reuseItems: false
        follow: true
        model: page.ready ? MessageListModel : null

        header: Column {
            id: head
            width: list.width
            Item {
                width: 1
                height: WatchTheme.listTop
            }
            RuleHeader {
                width: head.width
                legend: page.title
                inset: list.curveAt(head.y + y + height / 2, height / 2)
            }
        }
        delegate: MessageRow {
            width: ListView.view.width
        }
        footer: Item {
            width: list.width
            height: 12 + WatchTheme.key + WatchTheme.keyTail
            WatchKey {
                y: 12
                anchors.horizontalCenter: parent.horizontalCenter
                width: WatchTheme.keyWidth
                height: WatchTheme.key
                variant: "secondary"
                text: qsTr("Reply")
                onClicked: page.replyRequested()
            }
        }
    }
    Component.onCompleted: Qt.callLater(list.toEnd)
}
