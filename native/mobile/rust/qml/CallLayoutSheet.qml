pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import Yap.Ui

// The call's More options (DESIGN.md "Mobile call screen"): everything the
// call can do that is not one of the dock's five keys, in three groups.
// - Six labelled keys, two to a row, each with its state under the label:
//   Share screen, Flip camera, Audio output, Soundboard, Listen Together,
//   Connection. Share and Flip change in place and leave the sheet open;
//   the other four hand over to their own sheet (the owner closes this
//   one first).
// - Layout: Grid, Speaker or Mosaic on a segmented rail (a tap on the one
//   in use still counts: it takes a pinned tile off the stage), and who
//   the video shows.
// - Channel: Status and Vibe, when the voice channel is ours to change.
// The owner (CallPage) passes every state in and acts on the signals; the
// layout and its two switches are kept in the voice settings there.
BottomSheet {
    id: sheet

    property string layoutMode: "grid"
    property bool showAudio: true
    property bool showOwn: true
    // Someone has video up (without, "Show people without video" does
    // nothing: everyone stays).
    property bool anyVideo: false

    // The six keys' states.
    property bool sharing: false
    property bool cameraOn: false
    property bool cameraFront: true
    property string routeName: ""
    property string routeIcon: "speakerHigh"
    // More than one place to play the call.
    property bool routeChoice: true
    // What Listen Together plays, in a line ("" when nothing does).
    property string listenLine: ""
    // The link, in a line ("Good link \u00b7 95 ms", "Reconnecting").
    property string linkLine: ""
    // The channel's status and vibe are ours to change.
    property bool editable: false
    property string status: ""
    property bool vibeSet: false

    signal layoutChosen(string mode)
    signal showAudioToggled(bool on)
    signal showOwnToggled(bool on)
    signal shareToggled()
    signal flipRequested()
    signal routesRequested()
    signal soundboardRequested()
    signal listenRequested()
    signal connectionRequested()
    // `media`: the vibe, else the status text.
    signal statusRequested(bool media)

    readonly property var modes: ["grid", "speaker", "mosaic"]

    title: qsTr("More options")
    contentHeight: column.implicitHeight
    flickable: flick

    component SectionLabel: Text {
        x: 16
        width: parent ? parent.width - 32 : 0
        topPadding: 20
        bottomPadding: 8
        textFormat: Text.PlainText
        color: Theme.ink3
        font: Theme.type.silk
        Accessible.role: Accessible.Heading
    }
    // A labelled key: the glyph, the label and its state in a line under
    // it. `on` lights it live (we are sharing); `dim` is a key with
    // nothing to act on (no camera to flip), drawn at 45 % and inert.
    component OptionKey: Item {
        id: key
        required property string label
        required property string iconName
        property string line: ""
        property bool on: false
        property bool dim: false
        property bool checkable: false
        signal triggered()

        width: parent ? Math.floor((parent.width - 8) / 2) : 0
        height: Math.max(56, words.implicitHeight + 16)
        opacity: dim ? 0.45 : 1
        Accessible.role: Accessible.Button
        Accessible.name: line.length > 0 ? qsTr("%1, %2").arg(label).arg(line) : label
        Accessible.checkable: checkable
        Accessible.checked: on
        Accessible.onPressAction: if (!dim) key.triggered()

        Rectangle {
            anchors.fill: parent
            radius: Theme.radius
            color: key.on ? Theme.liveTint : Theme.tint1
            Rectangle {
                anchors.fill: parent
                radius: Theme.radius
                color: key.on ? Theme.liveInk : Theme.ink1
                opacity: keyTap.pressed ? 0.14 : 0
                Behavior on opacity { NumberAnimation { duration: Theme.dur1 } }
            }
        }
        Icon {
            id: glyph
            x: 12
            anchors.verticalCenter: parent.verticalCenter
            name: key.iconName
            variant: key.on ? "active" : "idle"
            size: Theme.iconLg
            color: key.on ? Theme.liveInk : Theme.ink1
        }
        Column {
            id: words
            anchors.left: glyph.right
            anchors.leftMargin: 10
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            spacing: 1
            Text {
                width: parent.width
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: key.label
                color: key.on ? Theme.liveInk : Theme.ink1
                font: Theme.type.row
            }
            Text {
                visible: key.line.length > 0
                width: parent.width
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: key.line
                color: key.on ? Theme.liveInk : Theme.ink3
                font: Theme.type.caption
            }
        }
        TapHandler {
            id: keyTap
            enabled: !key.dim
            onTapped: {
                Native.haptic(Native.Tick)
                key.triggered()
            }
        }
    }
    // A setting's row: its words and a switch; the owner flips the setting.
    component SwitchRow: Item {
        id: switchRow
        required property string text
        property string description: ""
        property bool checked: false
        signal toggled(bool on)

        width: parent ? parent.width : 0
        height: Math.max(Theme.controlLg, words.implicitHeight + 16)
        Accessible.role: Accessible.CheckBox
        Accessible.name: description.length > 0 ? qsTr("%1, %2").arg(text).arg(description) : text
        Accessible.checkable: true
        Accessible.checked: checked
        Accessible.onPressAction: toggle.clicked()
        Column {
            id: words
            anchors.left: parent.left
            anchors.leftMargin: 16
            anchors.right: toggle.left
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 2
            Text {
                width: parent.width
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                text: switchRow.text
                color: Theme.ink1
                font: Theme.type.setting
            }
            Text {
                visible: switchRow.description.length > 0
                width: parent.width
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                text: switchRow.description
                color: Theme.ink3
                font: Theme.type.description
            }
        }
        TapHandler { onTapped: toggle.clicked() }
        SettingSwitch {
            id: toggle
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            checked: switchRow.checked
            Accessible.ignored: true
            onClicked: switchRow.toggled(!switchRow.checked)
        }
    }

    Flickable {
        id: flick
        anchors.fill: parent
        contentHeight: column.implicitHeight
        clip: true

        Column {
            id: column
            width: flick.width
            topPadding: 4
            bottomPadding: 12

            Grid {
                x: 16
                width: parent.width - 32
                columns: 2
                spacing: 8

                OptionKey {
                    label: qsTr("Share screen")
                    iconName: "screenShare"
                    line: sheet.sharing ? qsTr("Sharing") : qsTr("Off")
                    on: sheet.sharing
                    checkable: true
                    onTriggered: sheet.shareToggled()
                }
                OptionKey {
                    label: qsTr("Flip camera")
                    iconName: "refresh"
                    line: !sheet.cameraOn ? qsTr("Camera is off")
                        : sheet.cameraFront ? qsTr("Front camera") : qsTr("Back camera")
                    dim: !sheet.cameraOn
                    onTriggered: sheet.flipRequested()
                }
                OptionKey {
                    label: qsTr("Audio output")
                    iconName: sheet.routeIcon
                    line: sheet.routeName
                    dim: !sheet.routeChoice
                    onTriggered: sheet.routesRequested()
                }
                OptionKey {
                    label: qsTr("Soundboard")
                    iconName: "soundboard"
                    line: qsTr("Play a sound")
                    onTriggered: sheet.soundboardRequested()
                }
                OptionKey {
                    label: qsTr("Listen Together")
                    iconName: "music"
                    line: sheet.listenLine.length > 0 ? sheet.listenLine : qsTr("Nothing playing")
                    onTriggered: sheet.listenRequested()
                }
                OptionKey {
                    label: qsTr("Connection")
                    iconName: "signal"
                    line: sheet.linkLine
                    onTriggered: sheet.connectionRequested()
                }
            }

            SectionLabel {
                text: qsTr("Layout")
            }
            Segmented {
                x: 16
                width: parent.width - 32
                accessibleName: qsTr("Layout")
                options: [qsTr("Grid"), qsTr("Speaker"), qsTr("Mosaic")]
                current: sheet.modes.indexOf(sheet.layoutMode)
                repick: true
                onPicked: index => sheet.layoutChosen(sheet.modes[index])
            }
            Item {
                width: 1
                height: 8
            }
            SwitchRow {
                text: qsTr("Show people without video")
                description: sheet.anyVideo ? "" : qsTr("Nobody has video on")
                checked: sheet.showAudio
                onToggled: on => sheet.showAudioToggled(on)
            }
            SwitchRow {
                text: qsTr("Show my own tile")
                checked: sheet.showOwn
                onToggled: on => sheet.showOwnToggled(on)
            }

            SectionLabel {
                visible: sheet.editable
                topPadding: 12
                text: qsTr("Channel")
            }
            Grid {
                visible: sheet.editable
                x: 16
                width: parent.width - 32
                columns: 2
                spacing: 8

                OptionKey {
                    label: qsTr("Status")
                    iconName: "edit"
                    line: sheet.status.length > 0 ? sheet.status : qsTr("Not set")
                    onTriggered: sheet.statusRequested(false)
                }
                OptionKey {
                    label: qsTr("Vibe")
                    iconName: "sparkle"
                    line: sheet.vibeSet ? qsTr("Set") : qsTr("Not set")
                    onTriggered: sheet.statusRequested(true)
                }
            }
        }
    }
}
