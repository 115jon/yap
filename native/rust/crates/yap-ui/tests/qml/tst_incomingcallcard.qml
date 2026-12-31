import QtQuick
import QtQuick.Controls.Basic
import QtTest
import com.yap.native
import "../../../../qml/screens/Calls"

// The desktop's incoming call card over a composer, a button, a dialog and a
// menu, with real keys: a key meant for something else never answers or
// declines a call. In an ApplicationWindow, as the app is: where the focus goes
// as a popup closes differs from a plain window:
//   qmltestrunner -input native/rust/crates/yap-ui/tests/qml
Item {
    ApplicationWindow {
        id: win
        width: 800
        height: 600
        visible: true

        Item {
            id: root
            anchors.fill: parent

            property var sent: []

            TextInput {
                id: composer
                y: 500
                width: 300
                height: 30
                property int escapes: 0
                Keys.onReturnPressed: {
                    root.sent.push(text)
                    text = ""
                }
                Keys.onEscapePressed: escapes += 1
            }
            AbstractButton {
                id: button
                property int clicks: 0
                y: 400
                width: 80
                height: 40
                onClicked: clicks += 1
            }
            Popup {
                id: dialog
                parent: Overlay.overlay
                x: 100
                y: 100
                width: 300
                height: 200
                modal: true
                focus: true
                onOpened: field.forceActiveFocus()
                contentItem: FocusScope {
                    TextInput { id: field; width: 200; height: 30 }
                }
            }
            Menu {
                id: menu
                MenuItem { text: "row" }
            }

            Window { id: other; transientParent: null; width: 100; height: 100 }

            Component {
                id: cards
                IncomingCallCard {
                    property var announced: []
                    onAnnouncing: text => announced.push(text)
                }
            }
            // Escape as VoiceView.qml takes it to leave fullscreen.
            Shortcut {
                id: leaveFullscreen
                property int used: 0
                sequence: "Escape"
                enabled: false
                onActivated: used += 1
            }

            TestCase {
                id: test
                name: "IncomingCallCard"
                when: windowShown && win.active

                property var card

                function init() {
                    card = createTemporaryObject(cards, root)
                    root.sent = []
                    composer.text = ""
                    composer.escapes = 0
                    button.clicks = 0
                    Hotkeys.bindings = "[]"
                    // Nothing holds the focus.
                    composer.focus = false
                    button.focus = false
                    win.requestActivate()
                    root.forceActiveFocus()
                    tryVerify(() => root.activeFocus)
                    root.focus = false
                }
                function cleanup() {
                    card.call.incomingElsewhere = false
                    tryVerify(() => !card.visible)
                    dialog.close()
                    menu.close()
                    tryVerify(() => !dialog.visible && !menu.visible)
                }

                function ring(id) {
                    card.call.callId = id ?? "one"
                    card.call.incomingElsewhere = true
                    tryVerify(() => card.opened)
                }
                function hangUp() {
                    card.call.incomingElsewhere = false
                    tryVerify(() => !card.visible)
                }
                function type(text) {
                    for (const letter of text)
                        keyClick(letter)
                }
                function find(item, name) {
                    if (item.text === name && item.clicked)
                        return item
                    for (const child of item.children) {
                        const found = find(child, name)
                        if (found)
                            return found
                    }
                    return null
                }
                function key(name) { return find(card.contentItem, name) }
                function inCard() {
                    for (let at = root.Window.activeFocusItem; at; at = at.parent) {
                        if (at === card.contentItem)
                            return true
                    }
                    return false
                }
                function untouched() {
                    compare(card.call.accepted, 0, "not answered")
                    compare(card.call.declined, 0, "not declined")
                }

                function test_typing_goes_on() {
                    composer.forceActiveFocus()
                    type("hello ")
                    ring()
                    verify(composer.activeFocus, "the composer keeps the focus")
                    type("there you")
                    compare(composer.text, "hello there you")
                    keyClick(Qt.Key_Return)
                    compare(root.sent, ["hello there you"])
                    untouched()
                }

                function test_button_keeps_its_keys() {
                    button.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_Space)
                    compare(button.clicks, 1)
                    untouched()
                }

                function test_dialog_keeps_its_keys() {
                    dialog.open()
                    tryVerify(() => field.activeFocus)
                    ring()
                    verify(field.activeFocus, "the dialog keeps the focus")
                    type("a b")
                    compare(field.text, "a b")
                    keyClick(Qt.Key_Escape)
                    tryVerify(() => !dialog.visible)
                    untouched()
                }

                function test_menu_keeps_its_keys() {
                    menu.popup(10, 10)
                    tryVerify(() => menu.opened)
                    ring()
                    verify(menu.opened)
                    keyClick(Qt.Key_Escape)
                    tryVerify(() => !menu.visible)
                    untouched()
                }

                // Nothing has the focus: the card itself takes it, not a key on it.
                function test_free_focus_goes_to_the_card() {
                    ring()
                    tryVerify(() => inCard())
                    keyClick(Qt.Key_Space)
                    keyClick(Qt.Key_Return)
                    keyClick(Qt.Key_Enter)
                    keyClick(Qt.Key_Escape)
                    untouched()
                    keyClick(Qt.Key_Tab)
                    verify(key("Decline").activeFocus, "Tab leads to Decline")
                    keyClick(Qt.Key_Tab)
                    verify(key("Accept").activeFocus, "then to Accept")
                    keyClick(Qt.Key_Return)
                    compare(card.call.accepted, 1)
                    compare(card.call.declined, 0)
                }

                function test_escape_in_the_composer() {
                    composer.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_Escape)
                    compare(composer.escapes, 1)
                    untouched()
                }

                function test_f8_reaches_the_card() {
                    composer.forceActiveFocus()
                    type("hey")
                    ring()
                    keyClick(Qt.Key_F8)
                    verify(inCard(), "F8 brings the focus over")
                    verify(!key("Accept").activeFocus && !key("Decline").activeFocus)
                    keyClick(Qt.Key_Space)
                    keyClick(Qt.Key_Return)
                    untouched()
                    keyClick(Qt.Key_Escape)
                    compare(card.call.declined, 1, "Escape declines once")
                    compare(composer.escapes, 0)
                    hangUp()
                    verify(composer.activeFocus, "the focus goes back")
                    compare(composer.text, "hey")
                }

                function test_f8_from_a_dialog() {
                    composer.forceActiveFocus()
                    dialog.open()
                    tryVerify(() => field.activeFocus)
                    ring()
                    keyClick(Qt.Key_F8)
                    verify(inCard())
                    keyClick(Qt.Key_Tab)
                    keyClick(Qt.Key_Escape)
                    compare(card.call.declined, 1)
                    verify(dialog.opened, "Escape on the card leaves the dialog")
                    hangUp()
                    verify(field.activeFocus)
                }

                function test_f8_only_while_it_rings() {
                    composer.forceActiveFocus()
                    ring()
                    hangUp()
                    keyClick(Qt.Key_F8)
                    verify(composer.activeFocus)
                }

                function test_own_keybind_wins() {
                    Hotkeys.bindings = JSON.stringify([{ "action": "toggle-mute", "keys": "F8", "caps": ["F8"] }])
                    composer.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_F8)
                    verify(composer.activeFocus)
                }

                function test_closing_leaves_a_focus_elsewhere() {
                    composer.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_F8)
                    button.forceActiveFocus()
                    hangUp()
                    verify(button.activeFocus)
                }

                // Back to where F8 took it from, not to where it was as the call came.
                function test_focus_goes_back_to_where_f8_was_pressed() {
                    composer.forceActiveFocus()
                    ring()
                    button.forceActiveFocus()
                    keyClick(Qt.Key_F8)
                    verify(inCard())
                    hangUp()
                    verify(button.activeFocus)
                }

                function test_second_call_starts_afresh() {
                    composer.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_F8)
                    hangUp()
                    ring("two")
                    verify(composer.activeFocus)
                    type(" ")
                    keyClick(Qt.Key_Escape)
                    untouched()
                }

                // In the background the window has no focus item: the composer gets
                // its focus back with the window, not the card.
                function test_ring_in_the_background() {
                    composer.forceActiveFocus()
                    other.show()
                    other.requestActivate()
                    tryVerify(() => other.active)
                    tryVerify(() => !root.Window.active)
                    ring()
                    other.close()
                    win.requestActivate()
                    tryVerify(() => root.Window.active)
                    tryVerify(() => composer.activeFocus)
                    type("a b")
                    compare(composer.text, "a b")
                    untouched()
                }

                function test_call_ends_in_the_background() {
                    composer.forceActiveFocus()
                    ring()
                    keyClick(Qt.Key_F8)
                    other.show()
                    other.requestActivate()
                    tryVerify(() => !win.active)
                    hangUp()
                    other.close()
                    win.requestActivate()
                    tryVerify(() => win.active)
                    tryVerify(() => composer.activeFocus)
                }

                function test_escape_shortcut_of_the_app() {
                    composer.forceActiveFocus()
                    leaveFullscreen.used = 0
                    leaveFullscreen.enabled = true
                    ring()
                    keyClick(Qt.Key_Escape)
                    compare(leaveFullscreen.used, 1, "outside the card it is the app's")
                    untouched()
                    keyClick(Qt.Key_F8)
                    keyClick(Qt.Key_Escape)
                    leaveFullscreen.enabled = false
                    compare(leaveFullscreen.used, 1)
                    compare(card.call.declined, 1)
                }

                function test_escape_after_an_earlier_f8() {
                    ring()
                    keyClick(Qt.Key_F8)
                    card.call.incomingElsewhere = false
                    ring("two")
                    tryVerify(() => inCard())
                    keyClick(Qt.Key_Escape)
                    untouched()
                }

                function test_announced_once_per_call() {
                    composer.forceActiveFocus()
                    ring()
                    compare(card.announced, ["Incoming voice call from Ada. Press F8 to answer or decline."])
                    // Its DM is opened, and left while it still rings.
                    hangUp()
                    ring()
                    compare(card.announcedCall, "one")
                    compare(card.announced.length, 1)
                    hangUp()
                    Hotkeys.bindings = JSON.stringify([{ "action": "toggle-mute", "keys": "F8", "caps": ["F8"] }])
                    ring("two")
                    compare(card.announced[1], "Incoming voice call from Ada")
                }

                function test_not_announced_with_the_focus() {
                    ring()
                    tryVerify(() => inCard())
                    compare(card.announced, [])
                }

                function test_mouse() {
                    composer.forceActiveFocus()
                    ring()
                    mouseClick(root, 20, 300)
                    untouched()
                    verify(card.opened, "a click elsewhere leaves the card")
                    mouseClick(key("Decline"))
                    compare(card.call.declined, 1)
                    mouseClick(key("Accept"))
                    compare(card.call.accepted, 1)
                }
            }
        }
    }
}
