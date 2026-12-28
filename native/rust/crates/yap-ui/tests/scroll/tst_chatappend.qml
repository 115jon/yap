import QtQuick
import QtTest
import Yap.Ui
import "../../qml/components"

// From this directory: qmltestrunner -import . -input .
// The mock module only supplies the model signals and chat state. The core
// tests in threads.rs cover the mine flag and the order of the Newer update.
Item {
    width: 320
    height: 240

    ListView {
        id: view
        anchors.fill: parent
        model: MessageListModel
        // Keep every delegate alive so Qt knows the height after a row grows.
        cacheBuffer: 1200
        currentIndex: -1
        delegate: Item {
            required property string messageId
            required property int sizePx
            width: view.width
            height: sizePx
        }
    }

    ChatScroll { id: scroll; view: view }

    TestCase {
        name: "ChatAppend"
        when: windowShown

        function addRow() {
            MessageListModel.append({ messageId: "r" + MessageListModel.count, sizePx: 40 })
        }

        function init() {
            Chat.hasNewer = true
            MessageListModel.clear()
            for (let i = 0; i < 20; ++i)
                addRow()
            view.forceLayout()
            scroll.land()
            tryCompare(scroll, "landed", true)
            wait(60)
            tryCompare(view, "contentHeight", 800)
            scroll.userMoved = true
            scroll.followEnd = false
            view.contentY = view.originY + 167
            view.forceLayout()
            tryCompare(scroll, "nearEnd", false)
            tryVerify(() => scroll.topId() === "r4")
        }

        function append(mine, more) {
            MessageListModel.aboutToAppend()
            addRow()
            MessageListModel.appended(mine)
            Chat.hasNewer = more
            view.forceLayout()
            // Give both the deferred append and the following reflow a turn.
            wait(80)
            verify(view.itemAtIndex(20) !== null)
        }

        function test_history_data() {
            return [{ tag: "middle", more: true }, { tag: "final", more: false }]
        }

        function test_history(data) {
            const y = view.contentY
            append(false, data.more)
            compare(view.contentY, y)
            compare(scroll.topId(), "r4")
        }

        function test_finalPageGrowsAfterAttaching() {
            view.positionViewAtEnd()
            view.forceLayout()
            scroll.followEnd = true
            verify(scroll.isNearEnd())
            const y = view.contentY
            compare(scroll.topId(), "r14")
            append(false, false)
            MessageListModel.setProperty(20, "sizePx", 176)
            view.forceLayout()
            tryCompare(view, "contentHeight", 976)
            wait(80)
            compare(view.contentY, y)
            compare(scroll.topId(), "r14")
        }

        function test_ownSendFollowsFromAbove() {
            Chat.hasNewer = false
            append(true, false)
            tryCompare(view, "contentY", view.originY + view.contentHeight - view.height)
            tryVerify(() => scroll.topId() === "r15")
        }
    }
}
