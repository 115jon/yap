import QtQuick
import Yap.Ui
import Yap.Wear

// Sign-in, on Session. Signed out: the name, one line, one key. Waiting
// (Session.DeviceCode): the QR to scan with the phone, the code to check
// against it, and one line of state. `qr` is QrPlate's matrix; the shell
// makes it from Session.verificationUrl. Back cancels (WearApp.back).
RoundPage {
    id: page

    property string qr: ""
    readonly property bool waiting: Session.phase === Session.DeviceCode

    // The compositions are drawn on the 233 dp dial and centred on others.
    Item {
        visible: !page.waiting
        anchors.centerIn: parent
        width: 233
        height: 233

        Text {
            y: 44
            width: parent.width
            height: Theme.type.posterLine
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: qsTr("Yap")
            color: Theme.ink1
            font: Theme.type.poster
            Accessible.role: Accessible.Heading
            Accessible.name: text
        }
        Text {
            x: Math.round((parent.width - width) / 2)
            y: 88
            width: WatchTheme.column
            horizontalAlignment: Text.AlignHCenter
            textFormat: Text.PlainText
            text: Session.status.length > 0 ? Session.status : qsTr("Sign in with your phone.")
            elide: Text.ElideRight
            color: Theme.ink2
            font: Theme.type.description
        }
        WatchKey {
            y: 124
            anchors.horizontalCenter: parent.horizontalCenter
            width: WatchTheme.keyWidth
            height: WatchTheme.key
            text: qsTr("Get a code")
            onClicked: Session.startSignIn()
        }
    }
    Item {
        visible: page.waiting
        anchors.centerIn: parent
        width: 233
        height: 233

        QrPlate {
            y: 32
            anchors.horizontalCenter: parent.horizontalCenter
            visible: page.qr.length > 0
            matrix: page.qr
        }
        Text {
            y: 132
            width: parent.width
            horizontalAlignment: Text.AlignHCenter
            textFormat: Text.PlainText
            text: Session.userCode
            color: Theme.ink1
            font: WatchTheme.code
            Accessible.name: qsTr("Code %1").arg(Session.userCode.split("").join(" "))
        }
        Text {
            x: Math.round((parent.width - width) / 2)
            y: 166
            width: WatchTheme.column
            horizontalAlignment: Text.AlignHCenter
            textFormat: Text.PlainText
            text: Session.status.length > 0 ? Session.status : qsTr("Approve on your phone")
            elide: Text.ElideRight
            color: Theme.ink2
            font: Theme.type.description
        }
    }
}
