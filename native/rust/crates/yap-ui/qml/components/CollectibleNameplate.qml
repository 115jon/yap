import QtQuick
import Yap.Media
import Yap.Platform
import Yap.Ui

// Shop and picker previews show the entire plate, including on a narrow tile.
Rectangle {
    id: root

    required property string plate
    required property bool playing
    property string decoration: ""

    implicitHeight: 48
    radius: Theme.radiusSheet * 2
    color: Theme.ply2
    clip: true

    NameplateLayer {
        anchors.fill: parent
        plate: root.plate
        playing: root.playing
        fit: true
    }
    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            orientation: Gradient.Horizontal
            GradientStop { position: 0; color: Theme.ply2 }
            GradientStop { position: 0.45; color: Qt.alpha(Theme.ply2, 0.9) }
            GradientStop { position: 1; color: Qt.alpha(Theme.ply2, 0) }
        }
    }
    Avatar {
        id: face
        x: 12
        anchors.verticalCenter: parent.verticalCenter
        size: 32
        initials: Session.meName.length > 0 ? Session.meName : "?"
        source: Session.meAvatar
        deco: root.decoration
    }
    Text {
        anchors.left: face.right
        anchors.leftMargin: 12
        anchors.right: parent.right
        anchors.rightMargin: parent.width * 0.3
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: Session.meName
        elide: Text.ElideRight
        color: Theme.ink1
        font: Theme.type.panelTitle
    }
}
