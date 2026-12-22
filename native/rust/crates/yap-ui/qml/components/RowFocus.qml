import QtQuick
import QtQuick.Controls.Basic

// Which row of a message list a row key acts on: the one whose control has
// the focus, else the list's current row. After the focus has been in a row's
// control it stays that row, or none once that row is gone, until another is
// chosen from the list. `marks` puts the list's ring on that same row.
QtObject {
    id: root

    required property ListView view
    // The focus was last in a control inside `held`.
    property Item held: null
    property bool inside: false

    // The row around `item`: a delegate has an `index`, the list's header none.
    function rowOf(item) {
        while (item && item.parent !== view.contentItem)
            item = item.parent
        return item && item.index !== undefined ? item : null
    }
    // A control inside a row, not the row itself: the list puts the focus on
    // its current row, which counts as the list having it.
    function inRow(item) {
        const row = rowOf(item)
        return row !== null && row !== item
    }
    // The row for a key that reached the list, or null.
    function target() {
        const item = view.Window.activeFocusItem
        if (!rowOf(item) && item !== view)
            return null
        const row = inRow(item) ? rowOf(item) : inside ? held : view.currentItem
        return row && row.index >= 0 ? row : null
    }
    function marks(row, current) {
        return inside ? held === row : current
    }
    // Where the arrow and page keys move from: the message with the focus.
    function at() {
        const row = inside ? held : null
        return row && row.index >= 0 ? row.index : view.currentIndex
    }
    // A key has moved the current row: the user chose it, and the focus
    // leaves whatever control still has it.
    function release() {
        const item = view.Window.activeFocusItem
        if (inRow(item))
            item.focus = false
        inside = false
    }
    function follow(item) {
        if (inRow(item)) {
            held = rowOf(item)
            inside = true
            return
        }
        // A popup gives the focus back; anywhere else is the user leaving.
        let at = item
        while (at && at !== view && at !== view.Overlay.overlay)
            at = at.parent
        if (item && !at)
            inside = false
    }

    property Connections window: Connections {
        target: root.view.Window.window
        function onActiveFocusItemChanged() { root.follow(root.view.Window.activeFocusItem) }
    }
}
