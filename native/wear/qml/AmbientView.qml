import QtQuick
import Yap.Ui
import Yap.Wear

// What the dial shows dimmed: black, the time in outline, and at most one
// line of state in thin grey type. No fill, no LED, no picture, no message
// text, no animation, no timer. `shift` moves it a few dp; the shell steps
// it on each ambient update (once a minute) against burn-in.
Item {
    id: amb

    property string kicker: ""
    // Unread conversations: an outlined count chip and its word.
    property int count: 0
    // The sign-in code, kept readable while the watch is dimmed.
    property string code: ""
    property point shift: Qt.point(0, 0)

    Rectangle {
        anchors.fill: parent
        color: "#000000"
    }
    Column {
        x: Math.round((amb.width - width) / 2 + amb.shift.x)
        y: Math.round((amb.height - height) / 2 + amb.shift.y)
        spacing: 6

        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            visible: amb.kicker.length > 0
            textFormat: Text.PlainText
            text: amb.kicker
            color: Theme.ink3
            font: Theme.type.silk
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            textFormat: Text.PlainText
            text: WatchClock.text
            style: Text.Outline
            color: "#000000"
            styleColor: Theme.ink2
            font: WatchTheme.clockAmbient
        }
        Row {
            anchors.horizontalCenter: parent.horizontalCenter
            visible: amb.count > 0
            spacing: 8
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: Math.max(Theme.countChip, digits.implicitWidth + 8)
                height: Theme.countChip
                radius: Theme.radius
                color: "transparent"
                border.width: 1
                border.color: Theme.ink3
                Text {
                    id: digits
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    text: amb.count > 99 ? "99+" : String(amb.count)
                    color: Theme.ink2
                    font: Theme.type.kbd
                }
            }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: qsTr("Unread")
                color: Theme.ink3
                font: Theme.type.silk
            }
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            visible: amb.code.length > 0
            textFormat: Text.PlainText
            text: amb.code
            color: Theme.ink2
            font: WatchTheme.codeAmbient
        }
    }
}
