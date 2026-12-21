pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import Yap.Mobile
import Yap.Ui

// One voice join card, the desktop's (native/rust/qml/screens/Shell/
// VoiceJoinCard.qml) at phone width: who walked into a voice channel, 74
// tall. Left to right: the lit talk LED, up to three 24 px faces (the
// first joiner on top), then two lines: the names ("Ana and 3 others
// joined") and the voice glyph with the channel (and its server when it is
// not the one on screen), Join at the end of the second. Dismiss sits at
// the top right, always shown (touch has no hover).
//
// The whole card is one button that opens the channel, with Join and
// Dismiss above it. A rewrite (`view.revision`) swaps the words, slides
// the new face in and refills the time bar. The bar steps down once a
// second; a finger on the card holds it.
Item {
    id: card

    // The core's CardView (voice_join.rs), parsed.
    required property var view

    // The card's time, in seconds (CARD_MS).
    readonly property int total: 6
    property int secondsLeft: total

    signal opened()
    signal joined()
    signal closed()

    readonly property var faces: view.faces ?? []
    readonly property var names: view.names ?? []
    readonly property bool inCall: view.inCall === true || Voice.channelId.length > 0
    readonly property color plate: openKey.down ? Qt.tint(Theme.ply3, Theme.tint3) : Theme.ply3

    readonly property int faceSize: 24
    readonly property int faceStep: 18
    readonly property int stackWidth: faceSize + faceStep * Math.max(0, Math.min(faces.length, 3) - 1)
    readonly property real textX: 16 + 8 + 12 + stackWidth + 12
    // Clear of Dismiss on line 1.
    readonly property real textWidth: width - textX - 12

    height: 74

    onViewChanged: {
        secondsLeft = total
        tick.restart()
    }
    Accessible.role: Accessible.AlertMessage
    Accessible.name: view.accessibleName ?? ""
    Component.onCompleted: Accessible.announce(view.accessibleName ?? "")

    Timer {
        id: tick
        interval: 1000
        repeat: true
        running: !openKey.down && !joinKey.down && !dismissKey.down
        onTriggered: {
            card.secondsLeft -= 1
            if (card.secondsLeft <= 0)
                card.closed()
        }
    }

    // The open target: the card itself.
    AbstractButton {
        id: openKey
        anchors.fill: parent
        focusPolicy: Qt.NoFocus
        Accessible.role: Accessible.Button
        Accessible.name: qsTr("%1, open channel").arg(card.view.accessibleName ?? "")
        onClicked: card.opened()
        contentItem: Item {}
        background: Rectangle {
            radius: Theme.radius
            color: card.plate
            border.width: 1
            border.color: Theme.lineStrong
            FloatShadow {}
        }
    }

    Led {
        x: 16
        y: (card.height - 4 - height) / 2
        size: 8
        color: Theme.talk
    }

    // The faces, first joiner on top; the cut is the card's own plate.
    Item {
        x: 16 + 8 + 12
        y: (card.height - 4 - card.faceSize) / 2
        width: card.stackWidth
        height: card.faceSize
        Repeater {
            model: 3
            delegate: Item {
                id: slot
                required property int index
                readonly property var person: card.faces[index] ?? null
                readonly property bool present: person !== null
                z: 3 - index
                x: index * card.faceStep + slide
                width: card.faceSize
                height: card.faceSize
                opacity: 0
                property real slide: 0

                Component.onCompleted: opacity = present ? 1 : 0
                onPresentChanged: {
                    if (present) {
                        enter.restart()
                    } else {
                        enter.stop()
                        opacity = 0
                    }
                }
                // The new face fades in sliding 4 px from the trailing
                // side; under reduced motion it only fades.
                ParallelAnimation {
                    id: enter
                    NumberAnimation {
                        target: slot; property: "opacity"; from: 0; to: 1
                        duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut
                    }
                    NumberAnimation {
                        target: slot; property: "slide"; from: Theme.reducedMotion ? 0 : 4; to: 0
                        duration: Theme.dur3; easing.type: Easing.BezierSpline; easing.bezierCurve: Theme.easeOut
                    }
                }
                Rectangle {
                    anchors.fill: parent
                    anchors.margins: -2
                    visible: slot.present
                    radius: Theme.radius + 2
                    color: card.plate
                }
                Avatar {
                    size: card.faceSize
                    initials: slot.person ? slot.person.name : ""
                    source: slot.person ? slot.person.avatar : ""
                }
            }
        }
    }

    // Line 1: the names, then " joined". Only the names shorten.
    Item {
        id: line1
        x: card.textX
        y: 15
        width: card.textWidth - dismissKey.width + 8
        height: 20

        readonly property bool two: card.names.length > 1
        readonly property bool many: (card.view.others ?? 0) > 0
        readonly property string mid: qsTr(" and ")
        readonly property string tail: many ? qsTr(" and %1 others joined").arg(card.view.others) : qsTr(" joined")
        readonly property real room: Math.max(0, width - tailMetrics.advanceWidth - (two ? midMetrics.advanceWidth : 0))
        readonly property real fullA: nameAMetrics.advanceWidth
        readonly property real fullB: two ? nameBMetrics.advanceWidth : 0
        // Two names shrink evenly: one that fits keeps its width.
        readonly property real half: room / 2
        readonly property real widthA: !two ? Math.min(fullA, room)
            : fullA + fullB <= room ? fullA
            : fullA <= half ? fullA
            : fullB <= half ? room - fullB : half
        readonly property real widthB: !two ? 0
            : fullA + fullB <= room ? fullB
            : fullB <= half ? fullB
            : fullA <= half ? room - fullA : half

        TextMetrics { id: nameAMetrics; font: Theme.type.author; text: card.names[0] ?? "" }
        TextMetrics { id: nameBMetrics; font: Theme.type.author; text: card.names[1] ?? "" }
        TextMetrics { id: midMetrics; font: Theme.type.author; text: line1.mid }
        TextMetrics { id: tailMetrics; font: Theme.type.author; text: line1.tail }

        Row {
            Text {
                width: line1.widthA
                height: 20
                elide: Text.ElideRight
                textFormat: Text.PlainText
                text: card.names[0] ?? ""
                color: Theme.ink1
                font: Theme.type.author
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
            Text {
                visible: line1.two
                height: 20
                textFormat: Text.PlainText
                text: line1.mid
                color: Theme.ink1
                font: Theme.type.author
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
            Text {
                visible: line1.two
                width: line1.widthB
                height: 20
                elide: Text.ElideRight
                textFormat: Text.PlainText
                text: card.names[1] ?? ""
                color: Theme.ink1
                font: Theme.type.author
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
            Text {
                height: 20
                textFormat: Text.PlainText
                text: line1.tail
                color: Theme.ink1
                font: Theme.type.author
                verticalAlignment: Text.AlignVCenter
                Accessible.ignored: true
            }
        }
    }

    // Line 2: the voice glyph, the channel, " · server", and Join.
    Item {
        id: line2
        x: card.textX
        y: line1.y + 20 + 4
        width: card.textWidth
        height: 18

        readonly property bool showJoin: !card.inCall
        readonly property bool hasServer: (card.view.server ?? "").length > 0
        readonly property real room: Math.max(0, width - 14 - 6 - (showJoin ? joinKey.width + 12 : 0))
        readonly property real fullChannel: channelMetrics.advanceWidth
        readonly property real fullServer: hasServer ? serverMetrics.advanceWidth + dotMetrics.advanceWidth : 0
        // The server shrinks before the channel (down to a stub).
        readonly property real serverWidth: !hasServer ? 0
            : Math.max(Math.min(fullServer, 72), Math.min(fullServer, room - fullChannel))
        readonly property real channelWidth: Math.min(fullChannel, Math.max(0, room - serverWidth))

        TextMetrics { id: channelMetrics; font: Theme.type.description; text: card.view.channel ?? "" }
        TextMetrics { id: serverMetrics; font: Theme.type.description; text: card.view.server ?? "" }
        TextMetrics { id: dotMetrics; font: Theme.type.description; text: " · " }

        Icon {
            anchors.verticalCenter: parent.verticalCenter
            name: "voiceChannel"
            size: 14
            color: Theme.ink3
        }
        Text {
            id: channelText
            x: 14 + 6
            width: line2.channelWidth
            height: 18
            elide: Text.ElideRight
            textFormat: Text.PlainText
            text: card.view.channel ?? ""
            color: Theme.ink2
            font: Theme.type.description
            verticalAlignment: Text.AlignVCenter
            Accessible.ignored: true
        }
        Text {
            x: channelText.x + channelText.width
            width: line2.serverWidth
            height: 18
            visible: line2.hasServer
            elide: Text.ElideRight
            textFormat: Text.PlainText
            text: " · " + (card.view.server ?? "")
            color: Theme.ink3
            font: Theme.type.description
            verticalAlignment: Text.AlignVCenter
            Accessible.ignored: true
        }

        // Join: the silkscreen rule action, its touch target down to the
        // card's foot (Dismiss holds the corner above it). Hidden in a
        // call: one tap must never pull you out of one.
        AbstractButton {
            id: joinKey
            visible: line2.showJoin
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: 8
            width: joinText.implicitWidth + 24
            height: 34
            focusPolicy: Qt.NoFocus
            Accessible.role: Accessible.Button
            Accessible.name: qsTr("Join")
            onClicked: card.joined()
            contentItem: Item {}
            background: Item {
                Text {
                    id: joinText
                    anchors.right: parent.right
                    anchors.rightMargin: 4
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.verticalCenterOffset: -8
                    textFormat: Text.PlainText
                    text: qsTr("Join")
                    color: Theme.ink1
                    font: Theme.type.silk
                }
                Rectangle {
                    anchors.top: joinText.bottom
                    anchors.topMargin: 1
                    anchors.left: joinText.left
                    anchors.leftMargin: -4
                    anchors.right: joinText.right
                    anchors.rightMargin: -4
                    height: 2
                    color: joinKey.down ? Theme.accentInk : Theme.ink1
                }
            }
        }
    }

    // Dismiss: a 40 px key at the top right.
    IconKey {
        id: dismissKey
        x: card.width - width
        y: 0
        size: 40
        tone: "muted"
        iconName: "close"
        tip: qsTr("Dismiss")
        focusPolicy: Qt.NoFocus
        onClicked: card.closed()
    }

    // The time bar: a dithered accent bar along the foot that steps down
    // once a second (a still image clipped to the seconds left).
    Item {
        id: bar
        x: 1
        y: card.height - height - 1
        width: card.width - 2
        height: 4
        Item {
            width: Math.round(bar.width * Math.max(0, card.secondsLeft) / card.total)
            height: parent.height
            clip: true
            Image {
                width: bar.width
                height: bar.height
                smooth: false
                fillMode: Image.Stretch
                source: "image://dither/dots/60/" + Theme.hex(Theme.accentInk) + "/" + Math.ceil(bar.width / 2) + "/2"
            }
        }
    }
}
