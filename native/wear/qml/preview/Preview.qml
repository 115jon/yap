import QtQuick
import Yap.Ui
import Yap.Wear

// Preview only: loads WearApp on the stub Session/Nav/models, sets one
// scene up and saves a grab of the dial. render.py runs it per scene:
//   qml -I <this dir> Preview.qml -- <scene> <out.png> [qr rows joined by /]
Window {
    id: win

    readonly property var args: Qt.application.arguments
    readonly property int at: args.indexOf("--")
    readonly property string scene: at >= 0 && args.length > at + 1 ? args[at + 1] : "home"
    readonly property string out: at >= 0 && args.length > at + 2 ? args[at + 2] : ""
    readonly property string qr: at >= 0 && args.length > at + 3 ? args[at + 3].replace(/\//g, "\n") : ""

    width: 233
    height: 233
    visible: true
    color: "#000000"
    flags: Qt.FramelessWindowHint | Qt.WindowDoesNotAcceptFocus

    Instantiator {
        model: ["BricolageKey-SemiBold", "BricolageKey-Bold", "BricolageKey-ExtraBold", "BricolagePoster-ExtraBold",
            "Geist-Regular", "Geist-Medium", "Geist-SemiBold", "Geist-Italic", "GeistMono-Regular",
            "MartianNum-Medium", "MartianNum-SemiBold", "MartianSilk-Medium"]
        delegate: FontLoader {
            required property string modelData
            source: "../../../assets/fonts/" + modelData + ".ttf"
        }
    }

    function before() {
        switch (scene) {
        case "home-loading":
            Session.phase = Session.Loading
            break
        case "home-empty":
            DmListModel.clear()
            Nav.dmUnread = 0
            break
        case "home-offline":
            Nav.connected = false
            break
        case "signin":
        case "ambient-signedout":
            Session.phase = Session.SignedOut
            break
        case "signin-waiting":
        case "ambient-signin":
            Session.userCode = "WDJB-MJHT"
            Session.phase = Session.DeviceCode
            break
        }
    }
    function after(app) {
        WatchClock.now = new Date(2026, 0, 1, 9, 41)
        switch (scene) {
        case "home-call":
            app.callName = "Lounge"
            break
        case "conversation":
            app.open("c1", "Maya Chen")
            break
        case "conversation-top":
            app.open("c1", "Maya Chen")
            break
        case "ambient-home":
        case "ambient-signin":
        case "ambient-signedout":
            app.ambient = true
            break
        }
    }

    Loader {
        id: stage
        anchors.fill: parent
        active: false
        sourceComponent: WearApp {
            signInQr: win.qr
        }
        onLoaded: win.after(item)
    }
    Component.onCompleted: {
        before()
        stage.active = true
    }
    // Scrolling waits for the lists to lay out, as a real crown turn does.
    Timer {
        interval: 250
        running: true
        onTriggered: {
            if (win.scene === "home-scrolled")
                stage.item.crown(104)
            else if (win.scene === "home-end")
                stage.item.crown(2000)
            else if (win.scene === "conversation-top")
                stage.item.crown(-2000)
            else if (win.scene === "selftest")
                win.selftest(stage.item)
        }
    }
    Timer {
        interval: 900
        running: win.out.length > 0
        onTriggered: {
            if (win.args.indexOf("--probe") >= 0)
                win.probe(win.contentItem)
            win.contentItem.grabToImage(result => {
                result.saveToFile(win.out)
                Qt.quit()
            })
        }
    }
    // Walks WearApp's API on the stubs and prints what it did.
    function selftest(app) {
        const log = (what, got, want) => console.log(got === want ? "ok  " : "FAIL", what, got)
        let replied = ""
        app.replyRequested.connect(id => replied = id)
        log("back at home", app.back(), false)
        app.open("c3", "Priya Nair")
        log("open sets Nav", Nav.activeChannelId, "c3")
        log("back closes", app.back(), true)
        log("closed", Nav.activeChannelId + "|" + app.openId, "|")
        Session.phase = Session.SignedOut
        log("signed out", app.signIn, true)
        Session.startSignIn()
        log("device code", Session.phase, Session.DeviceCode)
        log("back cancels", app.back(), true)
        log("cancelled", Session.phase, Session.SignedOut)
        log("back at sign-in", app.back(), false)
        Session.phase = Session.Ready
        app.ambient = true
        app.tick()
        log("ambient stops clock", WatchClock.running + "|" + app.step, "false|1")
        app.ambient = false
        log("awake", WatchClock.running, true)
        app.open("c1", "Maya Chen")
        Session.phase = Session.Loading
        log("leaving ready closes", app.openId, "")
    }
    // Prints each visible list's geometry (render.py --probe).
    function probe(item) {
        if (item.objectName === "wearList" && item.visible)
            console.log("wearList contentY", item.contentY, "originY", item.originY, "contentHeight", item.contentHeight,
                        "header", item.headerItem ? item.headerItem.y + "+" + item.headerItem.height : "-",
                        "footer", item.footerItem ? item.footerItem.y + "+" + item.footerItem.height : "-")
        for (let i = 0; i < item.children.length; ++i)
            probe(item.children[i])
    }
}
