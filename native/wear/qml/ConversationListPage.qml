pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui
import Yap.Wear

// Home, the reference screen: the conversations on the dial, on
// DmListModel. The call you are in is the first row (`callName`), then the
// rule header and the rows, each bound to the bezel's curve. `loading`
// shows three still stand-ins; no conversations shows two lines of copy.
RoundPage {
    id: page

    property bool loading: false
    // The link is down: the header says so, the rows stay.
    property bool offline: false
    // The voice channel you are in, or empty for no call row.
    property string callName: ""
    readonly property bool empty: !loading && list.count === 0

    signal opened(string channelId, string name)
    signal callOpened()

    function crown(px) {
        list.crown(px)
    }

    DialList {
        id: list
        anchors.fill: parent
        spacing: WatchTheme.rowGap
        interactive: !page.loading && !page.empty
        model: page.loading ? null : DmListModel

        header: Column {
            id: head
            width: list.width

            Item {
                width: 1
                height: WatchTheme.listTop
            }
            CallEntryRow {
                id: call
                visible: page.callName.length > 0
                width: head.width
                name: page.callName
                inset: list.curveAt(head.y + y + height / 2, 18)
                onSelected: page.callOpened()
            }
            Item {
                visible: call.visible
                width: 1
                height: 8
            }
            RuleHeader {
                width: head.width
                legend: page.offline ? qsTr("Reconnecting") : qsTr("Conversations")
                index: page.loading || page.empty || page.offline ? "" : String(list.count)
                inset: list.curveAt(head.y + y + height / 2, height / 2)
            }
            Item {
                width: 1
                height: WatchTheme.rowGap
            }
        }
        delegate: ConversationRow {
            width: ListView.view.width
            inset: list.curveAt(y + height / 2, 18)
            onSelected: page.opened(channelId, name)
        }
        footer: Column {
            id: tail
            width: list.width
            spacing: WatchTheme.rowGap

            Repeater {
                model: page.loading ? 3 : 0
                SkeletonRow {
                    required property int index
                    width: tail.width
                    nameWidth: [0.6, 0.44, 0.7][index]
                    inset: list.curveAt(tail.y + y + height / 2, 18)
                }
            }
            Column {
                visible: page.empty
                x: Math.round((tail.width - width) / 2)
                width: WatchTheme.column
                topPadding: 32
                spacing: 2
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    textFormat: Text.PlainText
                    text: qsTr("No conversations yet")
                    color: Theme.ink1
                    font: Theme.type.control
                }
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    textFormat: Text.PlainText
                    text: qsTr("Start one on your phone.")
                    color: Theme.ink3
                    font: Theme.type.description
                }
            }
            Item {
                width: 1
                height: WatchTheme.listTail
            }
        }
    }
}
