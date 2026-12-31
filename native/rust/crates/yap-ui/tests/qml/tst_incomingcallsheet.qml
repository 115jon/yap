import QtQuick
import QtTest
import Yap.Mobile
import "../../../../../mobile/rust/qml"

// The phone's incoming call sheet over a page: a tap or Back meant for the
// page in the moment a call arrives neither answers nor declines it:
//   qmltestrunner -input native/rust/crates/yap-ui/tests/qml
Item {
    id: root
    width: 390
    height: 844

    property int answered: 0
    property int declined: 0
    property int underneath: 0

    MouseArea {
        anchors.fill: parent
        onClicked: root.underneath += 1
    }
    IncomingCallSheet {
        id: sheet
        anchors.fill: parent
        onAnswerRequested: root.answered += 1
        onDeclineRequested: root.declined += 1
    }

    TestCase {
        name: "IncomingCallSheet"
        when: windowShown

        function ring(id) { sheet.call = { "callId": id, "callerName": "Ada" } }
        function init() {
            root.answered = 0
            root.declined = 0
            root.underneath = 0
            ring("one")
        }
        function cleanup() {
            sheet.call = {}
            tryVerify(() => !sheet.visible)
            compare(Native.layers.length, 0)
        }
        function find(item, name) {
            if (item.press && item.modelData?.text === name)
                return item
            for (const child of item.children) {
                const found = find(child, name)
                if (found)
                    return found
            }
            return null
        }
        function key(name) { return find(sheet, name) }
        function counts() { return [root.answered, root.declined, root.underneath] }

        function test_first_second_does_nothing() {
            tryVerify(() => sheet.visible)
            wait(300)
            mouseClick(key("Answer"))
            mouseClick(key("Decline"))
            Native.layers[0].backInvoked()
            compare(counts(), [0, 0, 0])
            wait(400)
            mouseClick(key("Answer"))
            compare(counts(), [0, 0, 0])
        }

        function test_after_the_first_second() {
            wait(1150)
            mouseClick(key("Answer"))
            compare(counts(), [1, 0, 0])
            mouseClick(key("Decline"))
            compare(counts(), [1, 1, 0])
            Native.layers[0].backInvoked()
            compare(counts(), [1, 2, 0])
        }

        function test_press_from_the_first_second_data() { return [{ tag: "Answer" }, { tag: "Decline" }] }
        function test_press_from_the_first_second(data) {
            wait(850)
            mousePress(key(data.tag))
            wait(350)
            mouseRelease(key(data.tag))
            compare(counts(), [0, 0, 0])
            mouseClick(key(data.tag))
            compare(root.answered + root.declined, 1, "the next tap counts")
        }

        // TalkBack's double tap is aimed at the key it has read out.
        function test_screen_reader_is_not_held_back() {
            key("Answer").Accessible.pressAction()
            key("Decline").Accessible.pressAction()
            compare(counts(), [1, 1, 0])
        }

        function test_another_call_starts_the_second_again() {
            wait(1150)
            ring("two")
            mouseClick(key("Answer"))
            Native.layers[0].backInvoked()
            compare(counts(), [0, 0, 0])
            wait(1150)
            mouseClick(key("Answer"))
            compare(counts(), [1, 0, 0])
        }

        // The core sees a ring a push had started: the same call.
        function test_same_call_again_does_not() {
            wait(1150)
            ring("one")
            mouseClick(key("Answer"))
            compare(counts(), [1, 0, 0])
        }

        function test_ended_within_the_second() {
            wait(300)
            sheet.call = {}
            wait(200)
            ring("two")
            wait(700)
            mouseClick(key("Decline"))
            compare(counts(), [0, 0, 0])
        }

        function test_keys_look_the_same() {
            const early = [key("Answer").color, key("Answer").opacity, key("Decline").color, key("Decline").opacity].join()
            wait(1150)
            compare([key("Answer").color, key("Answer").opacity, key("Decline").color, key("Decline").opacity].join(), early)
        }
    }
}
