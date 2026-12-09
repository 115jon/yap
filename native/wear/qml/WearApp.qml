pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui
import Yap.Wear

// The watch app's root. It routes on Session.phase and on the
// conversation it opened, and shows AmbientView while the dial is dimmed.
// The shell (Main.qml and the Java activity) owns the window, sets
// `ambient`, `signInQr` and `callName`, and calls crown(), back() and
// tick(): native/wear/DESIGN.md "Wiring".
Item {
    id: app

    // The dial is dimmed (Wear's ambient mode).
    property bool ambient: false
    // The sign-in QR: rows of 0/1 joined by "\n", of Session.verificationUrl.
    property string signInQr: ""
    // The voice channel the user is in, or empty: the first home row.
    property string callName: ""

    // The Reply key in the open conversation.
    signal replyRequested(string channelId)
    // The call row on home (the voice remote, a later screen).
    signal callRequested()

    readonly property bool signIn: Session.phase === Session.SignedOut || Session.phase === Session.DeviceCode
    readonly property bool ready: Session.phase === Session.Ready
    // The conversation the watch has open, and the name it was opened by.
    property string openId: ""
    property string openName: ""
    // Ambient's burn-in step, moved by tick().
    property int step: 0

    // The crown or bezel: `px` > 0 scrolls toward the end.
    function crown(px) {
        if (ambient)
            return
        if (openId.length > 0)
            (conversation.item as ConversationPage)?.crown(px)
        else if (!signIn)
            (home.item as ConversationListPage)?.crown(px)
    }
    // System back. True when the app used it; false lets the system
    // close the activity.
    function back() {
        if (openId.length > 0) {
            close()
            return true
        }
        if (Session.phase === Session.DeviceCode) {
            Session.cancelSignIn()
            return true
        }
        return false
    }
    // The minute, while ambient (the clock's own timer is stopped then).
    function tick() {
        WatchClock.tick()
        if (ambient)
            step = (step + 1) % 4
    }
    // Opens a conversation: a row's tap, or the shell from a notification.
    function open(channelId, name) {
        if (!ready || channelId.length === 0)
            return
        openName = name
        openId = channelId
        Nav.selectChannel(channelId)
    }
    function close() {
        openId = ""
        Nav.selectHome()
    }

    onReadyChanged: {
        if (ready)
            Nav.selectHome()
        else
            openId = ""
    }
    Component.onCompleted: {
        Theme.touch = true
        Theme.hoverUi = false
        if (ready)
            Nav.selectHome()
    }

    Binding {
        target: WatchTheme
        property: "face"
        value: Math.min(app.width, app.height)
        when: app.width > 0 && app.height > 0
    }
    Binding {
        target: WatchClock
        property: "running"
        value: !app.ambient
    }

    Rectangle {
        anchors.fill: parent
        color: WatchTheme.ground
    }
    Item {
        anchors.fill: parent
        visible: !app.ambient

        Loader {
            id: home
            anchors.fill: parent
            active: !app.signIn
            visible: app.openId.length === 0
            sourceComponent: ConversationListPage {
                loading: !app.ready
                offline: app.ready && !Nav.connected
                callName: app.callName
                onOpened: (channelId, name) => app.open(channelId, name)
                onCallOpened: app.callRequested()
            }
        }
        Loader {
            id: conversation
            anchors.fill: parent
            active: app.openId.length > 0
            sourceComponent: ConversationPage {
                title: app.openName
                ready: Nav.activeChannelId === app.openId
                onReplyRequested: app.replyRequested(app.openId)
            }
        }
        Loader {
            anchors.fill: parent
            active: app.signIn
            sourceComponent: SignInPage {
                qr: app.signInQr
            }
        }
    }
    Loader {
        anchors.fill: parent
        active: app.ambient
        sourceComponent: AmbientView {
            shift: Qt.point([0, 3, 0, -3][app.step], [3, 0, -3, 0][app.step])
            count: app.ready ? Nav.dmUnread : 0
            code: Session.phase === Session.DeviceCode ? Session.userCode : ""
            kicker: Session.phase === Session.DeviceCode ? qsTr("Approve on your phone") : ""
        }
    }
}
