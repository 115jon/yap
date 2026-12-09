import QtQuick
import Yap.Ui
import Yap.Wear

// The watch's avatar: the square key with one Bricolage initial on tint-3,
// or a small cached picture decoded at the size it is drawn. No decoration,
// no round crop, no effect. `presence` ("" for none) is the LED in the
// square notch at the bottom-right, cut out of the dial's black.
Rectangle {
    id: face

    required property string initials
    property string source: ""
    property string presence: ""
    property int size: WatchTheme.avatar

    width: size
    height: size
    radius: Theme.radius
    color: picture.status === Image.Ready ? "transparent" : Theme.tint3

    Text {
        anchors.centerIn: parent
        visible: picture.status !== Image.Ready
        textFormat: Text.PlainText
        text: face.initials.charAt(0).toUpperCase()
        color: Theme.ink1
        font.family: "Yap Bricolage Key ExtraBold"
        font.pixelSize: face.size >= 32 ? 14 : 11
        font.weight: Font.ExtraBold
    }
    Image {
        id: picture
        anchors.fill: parent
        source: face.source
        fillMode: Image.PreserveAspectCrop
        asynchronous: true
        sourceSize: Qt.size(face.size * 2, face.size * 2)
    }
    Rectangle {
        visible: face.presence.length > 0
        x: parent.width - 8
        y: parent.height - 8
        width: 10
        height: 10
        color: WatchTheme.ground
        Rectangle {
            anchors.centerIn: parent
            width: Theme.led
            height: Theme.led
            radius: Theme.led / 2
            color: face.presence === "offline" ? Theme.lineStrong : Theme.presenceLed(face.presence)
        }
    }
}
