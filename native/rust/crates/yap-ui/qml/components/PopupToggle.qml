import QtQuick

// One trigger's open and close of one popup. A press outside an open popup
// closes it before the trigger sees the press, so the click that ends that
// press must not open it again, however long it is held: press() notes what
// was up, click() goes by that note, and keys and accessibility actions,
// which close nothing on the way, go by the live state.
QtObject {
    id: toggle

    // The popup; null while it is not made.
    property QtObject popup: null
    // Whether what the popup shows is this trigger's (one popup, several).
    // With many triggers, each names itself to pressAs() and clickAs(), and
    // the popup has a `triggerKey` that every other way of opening clears.
    property bool mine: !key || popup?.triggerKey === key
    property string key

    // Open or opening: false from the moment it starts to close (`visible`
    // lasts through the exit transition, `opened` waits for the enter one).
    property bool up: false
    // Closed by what is being handled right now (the press below, if it was
    // one): forgotten as soon as that is over.
    property bool closing: false
    property bool upAtPress: false
    // `open`, held until a closing popup is gone: a Menu drops an open while
    // its exit transition runs (a Popup turns back).
    property var reopen: null

    function press() { upAtPress = (up || closing) && mine }
    // For AbstractButton's onCanceled and TapHandler's: no click follows.
    function cancel() { upAtPress = false }
    // For a TapHandler's release, which may come without tapped or canceled
    // (a long press); after its tapped.
    function release() { Qt.callLater(cancel) }
    // The trigger was activated: close it, or call `open` unless this very
    // press is what closed it.
    function click(open) {
        const held = upAtPress
        upAtPress = false
        if (up && mine) {
            popup.close()
        } else if (!held) {
            open()
            reopen = !up && popup?.visible ? open : null
        }
    }

    function pressAs(name) {
        key = name
        press()
    }
    function clickAs(name, open) {
        key = name
        click(() => {
            open()
            if (popup)
                popup.triggerKey = name
        })
    }

    function forget() { closing = false }

    onPopupChanged: up = popup?.visible ?? false
    Component.onCompleted: up = popup?.visible ?? false

    property Connections watch: Connections {
        target: toggle.popup
        function onAboutToShow() { toggle.up = true }
        function onAboutToHide() {
            toggle.up = false
            toggle.closing = true
            Qt.callLater(toggle.forget)
        }
        function onClosed() {
            const open = toggle.reopen
            toggle.reopen = null
            if (open)
                open()
        }
    }
}
