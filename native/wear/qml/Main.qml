import QtQuick
import Yap.Ui
import Yap.Shell
import Yap.Wear

// The watch's window: WearApp, and the shell's calls into it
// (cpp/wearshell.h: the crown, back, the ambient minute) and out of it (the
// sign-in QR, the reply input). native/wear/DESIGN.md, "Wiring".
Window {
    id: root

    visible: true
    color: WatchTheme.ground
    title: "Yap"

    // The conversation the reply input was started for.
    property string replyChannel: ""

    WearApp {
        id: app
        anchors.fill: parent
        ambient: WearShell.ambient
        signInQr: Session.phase === Session.DeviceCode ? WearShell.qr(Session.verificationUrl) : ""
        onReplyRequested: channelId => {
            root.replyChannel = channelId
            WearShell.requestReply(qsTr("Reply"))
        }
    }

    // The open conversation counts as read only while the app is in front
    // and lit (not ambient).
    readonly property bool reading: Qt.application.state === Qt.ApplicationActive
        && !WearShell.ambient
    onReadingChanged: Chat.setFocused(reading)

    // Foreground / background: the core keeps the gateway as for a shown
    // window, and the snapshot cache is committed on the way out.
    Connections {
        target: Qt.application
        function onStateChanged(): void {
            const active = Qt.application.state === Qt.ApplicationActive
            Session.setVisible(active)
            if (!active)
                WearShell.flushCache()
        }
    }

    Component.onCompleted: {
        // The core starts out focused; say so before anything loads, or a
        // conversation restored in ambient counts as read.
        Chat.setFocused(reading)
        Session.start()
        // The list's second line: the DMs' newest messages (the read-state
        // list names times only). Asked for the DMs as they load.
        Extras.loadDmPreviews()
    }

    Connections {
        target: WearShell
        function onCrown(dp: real): void {
            app.crown(dp)
        }
        function onBackRequested(): void {
            // Asynchronous end to end: Java queued this, and finish() only
            // posts to Android's thread.
            if (!app.back())
                WearShell.finish()
        }
        function onTick(): void {
            app.tick()
        }
        function onReplied(text: string): void {
            const channel = root.replyChannel
            root.replyChannel = ""
            // Only to the conversation it was written for, still open.
            if (text.length > 0 && channel.length > 0 && app.openId === channel
                    && Nav.activeChannelId === channel)
                Chat.sendMessage(text, "")
        }
    }
}
