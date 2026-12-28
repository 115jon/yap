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

    SignalSpy {
        id: reports
        target: Chat
        signalName: "bottomReported"
    }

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

        function startPage() {
            view.positionViewAtEnd()
            view.forceLayout()
            tryCompare(scroll, "nearEnd", true)
            Chat.newerLoading = true
            reports.clear()
        }

        // gui::apply inserts the rows, then sets hasNewer before newerLoading.
        // Leave layout to the list so a report using the old height fails.
        function finishPage(height, more) {
            MessageListModel.aboutToAppend()
            MessageListModel.append({ messageId: "r" + MessageListModel.count, sizePx: height })
            MessageListModel.appended(false)
            Chat.hasNewer = more
            Chat.newerLoading = false
        }

        function endReports() {
            return reports.signalArguments.filter(args => args[0]).length
        }

        function test_newer_data() {
            return [
                { tag: "within slack", height: 8, more: false, ends: 1 },
                { tag: "at slack", height: 12, more: false, ends: 1 },
                { tag: "past slack", height: 13, more: false, ends: 0 },
                { tag: "tall", height: 160, more: false, ends: 0 },
                { tag: "more pages", height: 8, more: true, ends: 0 }
            ]
        }

        function test_newer(data) {
            startPage()
            const y = view.contentY
            finishPage(data.height, data.more)
            compare(endReports(), 0)
            tryVerify(() => view.itemAtIndex(20) !== null)
            const last = view.itemAtIndex(20)
            tryCompare(last, "height", data.height)
            compare(last.y + last.height - (view.contentY + view.height), data.height)
            wait(80)
            compare(view.contentY, y)
            compare(endReports(), data.ends)
            if (data.ends)
                compare(reports.count, 1)
        }

        function test_newerWholeConversationFits() {
            MessageListModel.remove(3, 17)
            view.forceLayout()
            tryCompare(view, "contentHeight", 120)
            startPage()
            finishPage(40, false)
            compare(endReports(), 0)
            tryCompare(view, "contentHeight", 160)
            wait(80)
            verify(view.contentHeight <= view.height)
            compare(endReports(), 1)
            compare(reports.count, 1)
        }

        function test_newerGrowsBeforeLayout() {
            startPage()
            finishPage(8, false)
            MessageListModel.setProperty(20, "sizePx", 160)
            tryCompare(scroll, "nearEnd", false)
            wait(80)
            compare(endReports(), 0)
        }

        function test_newerJump() {
            startPage()
            finishPage(8, false)
            Chat.jumped("r4")
            tryCompare(scroll, "highlightId", "r4")
            wait(80)
            compare(endReports(), 0)
        }

        function test_newerThread() {
            startPage()
            scroll.thread = true
            try {
                finishPage(8, false)
                wait(80)
                compare(reports.count, 0)
            } finally {
                scroll.thread = false
            }
        }

        function test_newerDrag() {
            startPage()
            mousePress(view, 120, 160)
            try {
                mouseMove(view, 120, 120, 20)
                mouseMove(view, 120, 90, 20)
                verify(view.dragging)
                verify(scroll.nearEnd)
                reports.clear()
                finishPage(8, false)
                wait(180)
                verify(view.dragging)
                compare(endReports(), 0)
            } finally {
                mouseRelease(view, 120, 90)
                view.cancelFlick()
            }
            tryCompare(view, "moving", false)
            verify(scroll.isNearEnd())
            tryVerify(() => endReports() === 1, 800)
            wait(160)
            compare(endReports(), 1)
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
