import QtQuick
import Yap.Ui

// Keep the complete illustration above the controls. The catalog supplies
// the aspect ratio up front so loading an image never shifts the list.
Rectangle {
    id: root

    required property var hero
    readonly property bool compact: width < 512 * Theme.textScale
    readonly property real inset: compact ? 16 : 20

    signal browse(string id)

    implicitHeight: art.height + 32 + (compact && action.visible
        ? copy.height + 12 + action.height : Math.max(copy.height, action.visible ? action.height : 0))
    radius: Theme.radiusSheet * 2
    color: Theme.ply2
    border.width: 1
    border.color: Theme.line
    clip: true
    Accessible.role: Accessible.Grouping
    Accessible.name: hero.name

    CollectionGround {
        id: art
        x: 1
        y: 1
        width: parent.width - 2
        height: root.hero.aspect > 0 ? Math.round(width / root.hero.aspect) : 0
        visible: height > 0
        gradientInfo: root.hero.bg
        Image {
            anchors.fill: parent
            source: root.hero.art
            fillMode: Image.PreserveAspectFit
            asynchronous: true
            sourceSize.width: 1600
        }
        Image {
            x: parent.width * 0.04
            anchors.verticalCenter: parent.verticalCenter
            width: Math.min(320, parent.width * 0.32)
            height: parent.height * 0.7
            source: root.hero.logo
            fillMode: Image.PreserveAspectFit
            asynchronous: true
            sourceSize.width: 640
        }
    }

    Column {
        id: copy
        x: root.inset
        y: root.compact ? art.height + 16 : art.height + (root.height - art.height - height) / 2
        width: root.width - 2 * root.inset - (!root.compact && action.visible ? action.width + 24 : 0)
        spacing: 4

        Text {
            width: parent.width
            textFormat: Text.PlainText
            text: root.hero.name
            wrapMode: Text.Wrap
            color: Theme.ink1
            font: Theme.type.sectionTitle
            Accessible.role: Accessible.Heading
        }
        Flow {
            width: parent.width
            spacing: 8
            Text {
                textFormat: Text.PlainText
                text: root.hero.count === 1 ? qsTr("1 item") : qsTr("%1 items").arg(root.hero.count)
                color: Theme.ink2
                font: Theme.type.captionStrong
            }
            StatusChip {
                visible: root.hero.status.length > 0
                label: root.hero.status
                tone: root.hero.tone
            }
        }
        Text {
            visible: text.length > 0 && text !== root.hero.name
            width: parent.width
            textFormat: Text.PlainText
            text: root.hero.text
            wrapMode: Text.Wrap
            color: Theme.ink2
            font: Theme.type.description
        }
    }
    KitButton {
        id: action
        visible: root.hero.browse === true
        width: root.compact ? root.width - 2 * root.inset : implicitWidth
        x: root.width - root.inset - width
        y: root.compact ? copy.y + copy.height + 12 : art.height + (root.height - art.height - height) / 2
        variant: "primary"
        ground: Theme.ply2
        trailingIconName: "arrowRight"
        text: qsTr("Browse collection")
        onClicked: root.browse(root.hero.id)
    }
}
