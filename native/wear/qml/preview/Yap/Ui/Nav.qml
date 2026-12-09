pragma Singleton
import QtQml

// Preview stand-in for yap-ui's Nav (bridge.rs). Preview only.
QtObject {
    property bool connected: true
    property bool home: true
    property string activeChannelId: ""
    property string activeChannelName: ""
    property int dmUnread: 2

    function selectChannel(id) {
        home = true
        activeChannelId = id
    }
    function selectHome() {
        home = true
        activeChannelId = ""
    }
}
