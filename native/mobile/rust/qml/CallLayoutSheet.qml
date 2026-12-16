pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import Yap.Ui

// The call's More options (the desktop's menu, VoiceView.qml): the layout of
// the video (Grid, Speaker, Mosaic) and who it shows. Every row changes a
// setting in place and leaves the sheet open; the owner (CallPage) keeps
// the choices in the voice settings and passes them back.
BottomSheet {
    id: sheet

    property string layoutMode: "grid"
    property bool showAudio: true
    property bool showOwn: true
    // Someone has video up (without, "Show people without video" does
    // nothing: everyone stays).
    property bool anyVideo: false

    signal layoutChosen(string mode)
    signal showAudioToggled(bool on)
    signal showOwnToggled(bool on)

    title: qsTr("More options")
    contentHeight: column.implicitHeight

    component SectionLabel: Text {
        x: 16
        width: parent ? parent.width - 32 : 0
        topPadding: 12
        bottomPadding: 6
        textFormat: Text.PlainText
        color: Theme.ink3
        font: Theme.type.silk
        Accessible.role: Accessible.Heading
    }
    component Choice: SheetRow {
        property string mode
        readonly property bool selected: sheet.layoutMode === mode
        iconName: selected ? "check" : ""
        Accessible.role: Accessible.RadioButton
        Accessible.checkable: true
        Accessible.checked: selected
        onTriggered: sheet.layoutChosen(mode)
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
        Accessible.name: text
        Accessible.description: description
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

    Column {
        id: column
        width: parent.width
        bottomPadding: 8

        SectionLabel {
            text: qsTr("Layout")
        }
        Choice {
            mode: "grid"
            text: qsTr("Grid")
        }
        Choice {
            mode: "speaker"
            text: qsTr("Speaker")
        }
        Choice {
            mode: "mosaic"
            text: qsTr("Mosaic")
        }
        Rectangle {
            x: 16
            width: parent.width - 32
            height: 1
            color: Theme.line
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
    }
}
