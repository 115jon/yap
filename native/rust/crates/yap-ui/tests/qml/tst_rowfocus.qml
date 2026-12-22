import QtQuick
import QtQuick.Controls.Basic
import QtTest
import "../../qml/components"

// RowFocus in a list wired as the chat's message list is: the list takes the
// row keys, and each row has its own buttons:
//   qmltestrunner -input native/rust/crates/yap-ui/tests/qml
Item {
    id: root
    width: 400
    height: 500

    property var deleted: []
    // Keys the list acted on, and keys that went on past it.
    property var acted: []
    property var passed: []
    Keys.onPressed: event => root.passed.push(event.key)
    property var clicked: []

    ListModel { id: messages }

    TextInput {
        id: composer
        y: 420
        width: 200
        height: 30
    }

    Popup {
        id: popover
        focus: true
        width: 100
        height: 100
    }

    ListView {
        id: view
        width: 400
        height: 400
        model: messages
        activeFocusOnTab: true
        keyNavigationEnabled: false

        function focusRow(index) {
            currentIndex = Math.max(0, Math.min(count - 1, index))
            rows.release()
        }
        Keys.onPressed: event => {
            if (rows.typing())
                return
            root.acted.push(event.key)
            event.accepted = true
            if (event.key === Qt.Key_Up)
                view.focusRow(rows.at(false) - 1)
            else if (event.key === Qt.Key_Down)
                view.focusRow(rows.at(true) + 1)
            else if (event.key === Qt.Key_PageUp)
                view.focusRow(0)
            else if (event.key === Qt.Key_Delete) {
                const row = rows.target()
                if (row)
                    root.deleted.push(row.name)
            }
        }

        header: AbstractButton {
            objectName: "header"
            width: 400
            height: 20
        }
        delegate: Item {
            id: row
            required property int index
            required property string name
            property alias button: button
            property alias bar: bar
            property alias field: field
            property alias input: input
            TextArea {
                id: field
                x: 200
                width: 100
                height: 40
            }
            // A text input to the list's eyes that takes no key itself, so
            // every key reaches the list's handler.
            Item {
                id: input
                x: 320
                width: 40
                height: 40
                property int cursorPosition: 0
                property bool readOnly: false
            }
            readonly property bool marked: rows.marks(row, ListView.isCurrentItem)
            Loader {
                id: bar
                x: 100
                active: true
                sourceComponent: AbstractButton {
                    width: 40
                    height: 40
                }
            }
            width: 400
            height: 50
            AbstractButton {
                id: button
                width: 40
                height: 40
                onClicked: root.clicked.push(row.name)
            }
        }
    }

    RowFocus { id: rows; view: view }

    TestCase {
        name: "RowFocus"
        when: windowShown

        function init() {
            popover.close()
            composer.forceActiveFocus()
            messages.clear()
            for (const name of ["A", "B", "C"])
                messages.append({ name: name })
            view.forceLayout()
            view.currentIndex = 0
            rows.inside = false
            root.deleted = []
            root.clicked = []
            root.acted = []
            root.passed = []
        }
        // The list holds the focus, on A.
        function onList() {
            view.forceActiveFocus()
            compare(view.currentItem.name, "A")
        }
        function clickButton(index) {
            const button = view.itemAtIndex(index).button
            mouseClick(button)
            verify(button.activeFocus)
            return button
        }
        function shiftDelete() {
            keyClick(Qt.Key_Delete, Qt.ShiftModifier)
        }

        function test_button_in_another_row() {
            onList()
            clickButton(1)
            compare(root.clicked, ["B"])
            shiftDelete()
            compare(root.deleted, ["B"])
        }
        // The list takes the focus to its new current row: the button's
        // message lost the focus, and the other one never had it.
        function test_current_row_moved_under_a_focused_button() {
            onList()
            clickButton(1)
            view.currentIndex = 2
            shiftDelete()
            compare(root.deleted.indexOf("A"), -1)
            compare(root.deleted.indexOf("C"), -1)
        }
        function test_focused_row_deleted() {
            onList()
            clickButton(1)
            messages.remove(1)
            tryVerify(() => view.activeFocus)
            shiftDelete()
            compare(root.deleted, [])
        }
        function test_focused_row_deleted_under_a_popup() {
            onList()
            clickButton(1)
            popover.open()
            tryVerify(() => popover.opened)
            messages.remove(1)
            popover.close()
            tryVerify(() => view.activeFocus)
            shiftDelete()
            compare(root.deleted, [])
        }
        function test_arrow_after_the_row_went() {
            onList()
            clickButton(1)
            messages.remove(1)
            keyClick(Qt.Key_Up)
            shiftDelete()
            compare(root.deleted, ["A"])
        }
        // The chat's list has no current row until the focus lands on the
        // list itself: the arrows start where the lost row was.
        function test_arrows_start_where_the_row_went_data() {
            return [{ tag: "up", key: Qt.Key_Up, row: "A" }, { tag: "down", key: Qt.Key_Down, row: "C" }]
        }
        function test_arrows_start_where_the_row_went(data) {
            view.currentIndex = -1
            clickButton(1)
            messages.remove(1)
            view.forceLayout()
            keyClick(data.key)
            compare(view.currentItem.name, data.row)
            verify(view.currentItem.marked)
            shiftDelete()
            compare(root.deleted, [data.row])
        }
        function test_arrow_from_a_button_takes_the_focus_to_the_list() {
            onList()
            const button = clickButton(2)
            keyClick(Qt.Key_Up)
            compare(view.currentIndex, 1)
            verify(!button.activeFocus)
            shiftDelete()
            compare(root.deleted, ["B"])
        }
        function test_focused_button_hidden() {
            onList()
            clickButton(1).visible = false
            shiftDelete()
            compare(root.deleted, ["B"])
            view.itemAtIndex(1).button.visible = true
        }
        function test_left_for_the_composer_and_back() {
            onList()
            clickButton(1)
            composer.forceActiveFocus()
            messages.remove(1)
            view.forceLayout()
            view.forceActiveFocus()
            shiftDelete()
            compare(root.deleted, ["A"])
        }
        // The bar unloads and leaves the focus on its Loader: the keys keep
        // to the row that carries the ring.
        function test_focused_button_unloaded() {
            onList()
            const row = view.itemAtIndex(1)
            mouseClick(row.bar.item)
            verify(row.bar.item.activeFocus)
            row.bar.active = false
            verify(row.marked)
            verify(!view.itemAtIndex(0).marked)
            shiftDelete()
            compare(root.deleted, ["B"])
            row.bar.active = true
        }
        function test_no_mark_once_the_row_went() {
            onList()
            clickButton(1)
            messages.remove(1)
            view.forceLayout()
            for (let i = 0; i < view.count; ++i)
                verify(!view.itemAtIndex(i).marked)
        }
        // The inline edit field: the keys it lets through move nothing and
        // leave the focus in it.
        function test_text_field_in_a_row_keeps_the_keys() {
            onList()
            const field = view.itemAtIndex(1).field
            field.text = "ab"
            mouseClick(field)
            verify(field.activeFocus)
            keyClick(Qt.Key_PageUp)
            keyClick(Qt.Key_Delete, Qt.ShiftModifier)
            field.cursorPosition = 0
            keyClick(Qt.Key_Backspace)
            verify(field.activeFocus)
            compare(view.currentIndex, 0)
            compare(root.deleted, [])
        }
        // Every key rowKey has a use for, with its modifiers.
        readonly property var rowKeys: [
            [Qt.Key_Delete], [Qt.Key_Delete, Qt.ShiftModifier], [Qt.Key_Backspace],
            [Qt.Key_R], [Qt.Key_E], [Qt.Key_P], [Qt.Key_T], [Qt.Key_Plus], [Qt.Key_Return],
            [Qt.Key_Enter], [Qt.Key_Menu], [Qt.Key_F10, Qt.ShiftModifier],
            [Qt.Key_C, Qt.ControlModifier], [Qt.Key_Up], [Qt.Key_Down], [Qt.Key_PageUp],
            [Qt.Key_PageDown], [Qt.Key_Home], [Qt.Key_End]]
        function focusInput(readOnly) {
            const input = view.itemAtIndex(1).input
            input.readOnly = readOnly
            input.forceActiveFocus()
            verify(input.activeFocus)
            return input
        }
        function test_editable_field_in_a_row_gets_no_row_key() {
            onList()
            const input = focusInput(false)
            for (const [key, mods] of rowKeys) {
                root.passed = []
                keyClick(key, mods ?? Qt.NoModifier)
                verify(root.passed.indexOf(key) >= 0, "left unaccepted: " + key)
            }
            compare(root.acted, [])
            compare(root.deleted, [])
            compare(view.currentIndex, 0)
            verify(input.activeFocus)
        }
        function test_read_only_text_in_a_row_takes_row_keys() {
            onList()
            focusInput(true)
            keyClick(Qt.Key_C, Qt.ControlModifier)
            shiftDelete()
            compare(root.acted.length >= 2, true)
            compare(root.deleted, ["B"])
        }
        function test_button_outside_every_row() {
            onList()
            view.headerItem.forceActiveFocus()
            verify(view.headerItem.activeFocus)
            shiftDelete()
            compare(root.deleted, [])
        }
    }
}
