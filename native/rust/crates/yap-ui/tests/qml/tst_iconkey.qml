import QtQuick
import QtTest
import "../../qml/components"

// IconKey from the keyboard, inside something that acts on the same keys, as
// a button in a message or in a text field does. Yap.Ui is stood in for:
//   qmltestrunner -input native/rust/crates/yap-ui/tests/qml \
//       -import native/rust/crates/yap-ui/tests/qml/imports
Item {
    id: root
    width: 200
    height: 200

    property int clicks: 0
    // Keys that went on past the button.
    property var passed: []

    FocusScope {
        anchors.fill: parent
        Keys.onPressed: event => root.passed.push(event.key)

        IconKey {
            id: key
            iconName: "close"
            onClicked: root.clicks++
        }
    }

    TestCase {
        name: "IconKey"
        when: windowShown

        function init() {
            key.enabled = true
            key.forceActiveFocus()
            root.clicks = 0
            root.passed = []
        }

        function test_presses_once_and_keeps_the_key_data() {
            return [{ tag: "return", key: Qt.Key_Return }, { tag: "enter", key: Qt.Key_Enter },
                    { tag: "space", key: Qt.Key_Space }]
        }
        function test_presses_once_and_keeps_the_key(data) {
            keyClick(data.key)
            compare(root.clicks, 1)
            compare(root.passed, [])
        }
        // Not on the key going down: what the press focuses would get the
        // held key's repeats.
        function test_presses_when_the_key_comes_up_data() {
            return test_presses_once_and_keeps_the_key_data()
        }
        function test_presses_when_the_key_comes_up(data) {
            keyPress(data.key)
            compare(root.clicks, 0)
            keyRelease(data.key)
            compare(root.clicks, 1)
        }
        // A held key's repeats, and on Windows the release before each one.
        // QtTest sends neither, so the handlers are given them.
        function test_a_repeat_does_not_press() {
            keyPress(Qt.Key_Return)
            key.enterUp({ key: Qt.Key_Return, isAutoRepeat: true })
            key.enterDown({ isAutoRepeat: true })
            compare(root.clicks, 0)
            keyRelease(Qt.Key_Return)
            compare(root.clicks, 1)
        }
        // A key that went down somewhere else, or before focus left.
        function test_a_release_alone_does_not_press() {
            keyRelease(Qt.Key_Return)
            compare(root.clicks, 0)
            keyPress(Qt.Key_Return)
            key.focus = false
            key.forceActiveFocus()
            keyRelease(Qt.Key_Return)
            compare(root.clicks, 0)
        }
        function test_disabled_is_not_pressed_data() {
            return test_presses_once_and_keeps_the_key_data()
        }
        function test_disabled_is_not_pressed(data) {
            key.enabled = false
            keyClick(data.key)
            compare(root.clicks, 0)
        }
    }
}
