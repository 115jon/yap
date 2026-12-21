import QtQuick
import QtQuick.Controls.Basic
import QtTest
import "../../qml/components"

// Triggers over PopupToggle with real mouse presses against a real Popup and
// Menu, both with exit transitions as the app's have:
//   qmltestrunner -input native/rust/crates/yap-ui/tests/qml
Item {
    id: root
    width: 400
    height: 400

    component Trigger: AbstractButton {
        id: trigger
        required property PopupToggle toggle
        property var show
        width: 80
        height: 40
        onPressed: toggle.press()
        onCanceled: toggle.cancel()
        onClicked: toggle.click(show)
    }

    component Fade: Transition { NumberAnimation { property: "opacity"; to: 0; duration: 100 } }
    component Show: Transition { NumberAnimation { property: "opacity"; from: 0; to: 1; duration: 100 } }

    Popup {
        id: popover
        x: 200
        y: 200
        width: 100
        height: 100
        focus: true
        enter: Show {}
        exit: Fade {}
    }
    Menu {
        id: menu
        enter: Show {}
        exit: Fade {}
        MenuItem { text: "row" }
    }
    Loader {
        id: lazy
        active: false
        sourceComponent: Popup {
            x: 200
            y: 200
            width: 100
            height: 100
            enter: Show {}
            exit: Fade {}
        }
    }

    PopupToggle { id: popoverToggle; popup: popover }
    PopupToggle { id: menuToggle; popup: menu }
    PopupToggle { id: lazyToggle; popup: lazy.item }
    PopupToggle { id: tapToggle; popup: popover }

    Trigger { id: popoverKey; toggle: popoverToggle; show: () => popover.open() }
    Trigger { id: menuKey; y: 50; toggle: menuToggle; show: () => menu.popup(200, 200) }
    Trigger {
        id: lazyKey
        y: 100
        toggle: lazyToggle
        show: () => { lazy.active = true; lazy.item.open() }
    }
    Rectangle {
        id: tapKey
        y: 150
        width: 80
        height: 40
        TapHandler {
            id: tap
            onPressedChanged: pressed ? tapToggle.press() : tapToggle.release()
            onCanceled: tapToggle.cancel()
            onTapped: tapToggle.click(() => popover.open())
        }
    }

    TestCase {
        name: "PopupToggle"
        when: windowShown

        function cleanup() {
            popover.close()
            menu.close()
            lazy.active = false
            wait(200)
        }

        function press(key, ms) {
            mousePress(key)
            wait(ms)
            mouseRelease(key)
            wait(250)
        }

        function triggers_data() {
            return [
                { tag: "popup", key: popoverKey, popup: () => popover },
                { tag: "menu", key: menuKey, popup: () => menu },
                { tag: "loader", key: lazyKey, popup: () => lazy.item },
                { tag: "tap handler", key: tapKey, popup: () => popover },
            ]
        }

        function test_quick_click_data() { return triggers_data() }
        function test_quick_click(data) {
            press(data.key, 0)
            tryVerify(() => data.popup().visible)
            press(data.key, 0)
            verify(!data.popup().visible, "a second click closes")
            press(data.key, 0)
            verify(data.popup().visible, "a third click opens")
        }

        function test_held_press_data() { return triggers_data() }
        function test_held_press(data) {
            press(data.key, 0)
            tryVerify(() => data.popup().visible)
            press(data.key, 700)
            verify(!data.popup().visible, "a held press closes and stays closed")
            press(data.key, 0)
            verify(data.popup().visible, "the next click opens")
        }

        function test_switch_in_one_click() {
            press(popoverKey, 0)
            press(menuKey, 0)
            verify(!popover.visible)
            verify(menu.visible, "B opens while A is open")
            press(popoverKey, 0)
            verify(popover.visible, "and back")
        }

        function test_escape_then_click_data() { return triggers_data().slice(0, 2) }
        function test_escape_then_click(data) {
            press(data.key, 0)
            tryVerify(() => data.popup().opened)
            keyClick(Qt.Key_Escape)
            wait(0)
            press(data.key, 0)
            verify(data.popup().visible, "opens at once, even mid-exit")
        }

        function test_keyboard_toggles_live_state() {
            popoverKey.forceActiveFocus()
            keyClick(Qt.Key_Space)
            tryVerify(() => popover.opened)
            popoverKey.forceActiveFocus()
            keyClick(Qt.Key_Space)
            tryVerify(() => !popover.visible)
            keyClick(Qt.Key_Space)
            tryVerify(() => popover.visible)
        }

        function test_dragged_off_then_activated_data() {
            return [
                { tag: "button", key: popoverKey, toggle: popoverToggle },
                { tag: "tap handler", key: tapKey, toggle: tapToggle },
            ]
        }
        function test_dragged_off_then_activated(data) {
            press(data.key, 0)
            mousePress(data.key)
            mouseMove(data.key, 300, 10)
            mouseRelease(data.key, 300, 10)
            wait(250)
            verify(!popover.visible, "the press outside closed it")
            // Accessibility: a click with no press.
            data.toggle.click(() => popover.open())
            tryVerify(() => popover.visible)
        }

        function test_dragged_off_and_back() {
            press(popoverKey, 0)
            mousePress(popoverKey)
            mouseMove(popoverKey, 300, 10)
            mouseMove(popoverKey, 10, 10)
            mouseRelease(popoverKey, 10, 10)
            wait(250)
            verify(!popover.visible, "still the press that closed it")
        }

        function test_one_popup_two_owners() {
            press(popoverKey, 0)
            popoverToggle.mine = false
            popoverKey.forceActiveFocus()
            press(popoverKey, 0)
            verify(popover.visible, "showing another trigger's content, one click opens")
            popoverToggle.mine = true
        }
    }
}
