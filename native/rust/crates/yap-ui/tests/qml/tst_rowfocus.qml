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
            if (event.key === Qt.Key_Up)
                view.focusRow(rows.at() - 1)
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
        function test_button_outside_every_row() {
            onList()
            view.headerItem.forceActiveFocus()
            verify(view.headerItem.activeFocus)
            shiftDelete()
            compare(root.deleted, [])
        }
    }
}
