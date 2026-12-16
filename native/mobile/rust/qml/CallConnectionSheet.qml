pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// The call's connection, from the header's link chip and the More options
// sheet (the phone's cut of the desktop's Voice details, VoiceDetailsPopup:
// the same numbers under the same names, without the charts): the call's
// state as an LED word, the link in a word, then the round trip, jitter,
// packet loss and bitrate from the call's stats (the core reports them
// every few seconds; `stats` is null until the first report).
BottomSheet {
    id: sheet

    // The call's state word, its ink, and whether it is settled.
    property string word: ""
    property color wordInk: Theme.ink2
    property bool settled: false
    // Calls.view's `stats`, or null.
    property var stats: null

    readonly property string quality: settled && stats ? (stats.quality ?? "") : ""
    readonly property bool measured: quality.length > 0

    function ms(value) {
        return value === undefined || value === null ? "\u2014" : qsTr("%1 ms").arg(Math.round(value))
    }

    title: qsTr("Connection")
    contentHeight: column.implicitHeight

    // A silkscreen label and its value on one row, a hairline under it.
    component StatRow: Item {
        id: statRow
        required property string label
        property string value: ""
        property color ink: Theme.ink1
        property bool last: false
        default property alias lead: leadSlot.data

        x: 16
        width: parent ? parent.width - 32 : 0
        height: Math.max(44, valueText.implicitHeight + 16)
        Accessible.role: Accessible.StaticText
        Accessible.name: qsTr("%1: %2").arg(label).arg(value)
        Text {
            id: labelText
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: statRow.label
            color: Theme.ink3
            font: Theme.type.silk
        }
        Row {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8
            Item {
                id: leadSlot
                anchors.verticalCenter: parent.verticalCenter
                width: childrenRect.width
                height: childrenRect.height
            }
            Text {
                id: valueText
                anchors.verticalCenter: parent.verticalCenter
                width: Math.min(implicitWidth, statRow.width - labelText.implicitWidth - 32)
                horizontalAlignment: Text.AlignRight
                elide: Text.ElideRight
                textFormat: Text.PlainText
                text: statRow.value
                color: statRow.ink
                font: Theme.type.num
            }
        }
        Rectangle {
            visible: !statRow.last
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Theme.line
        }
    }

    Column {
        id: column
        width: parent.width
        bottomPadding: 12

        StatRow {
            label: qsTr("Status")
            value: sheet.word
            ink: sheet.wordInk
            Led {
                lit: sheet.word.length > 0
                color: sheet.settled ? Theme.talk : Theme.idle
            }
        }
        StatRow {
            label: qsTr("Link")
            value: sheet.quality === "good" ? qsTr("Good") : sheet.quality === "warn" ? qsTr("Weak")
                : sheet.quality === "bad" ? qsTr("Poor") : "\u2014"
            ink: sheet.quality === "warn" ? Theme.warningInk : sheet.quality === "bad" ? Theme.dangerInk : Theme.ink1
        }
        StatRow {
            label: qsTr("Round trip")
            value: sheet.measured ? sheet.ms(sheet.stats.rttMs) : "\u2014"
        }
        StatRow {
            label: qsTr("Jitter")
            value: sheet.measured ? sheet.ms(sheet.stats.jitterMs) : "\u2014"
        }
        StatRow {
            label: qsTr("Packet loss")
            value: sheet.measured && sheet.stats.packetLossRate !== undefined
                ? qsTr("%1%").arg((sheet.stats.packetLossRate * 100).toFixed(1)) : "\u2014"
        }
        StatRow {
            label: qsTr("Bitrate")
            value: sheet.measured && sheet.stats.bitrateKbps !== undefined
                ? qsTr("%1 kbps").arg(Math.round(sheet.stats.bitrateKbps)) : "\u2014"
            last: true
        }
        Text {
            visible: !sheet.measured
            x: 16
            width: parent.width - 32
            topPadding: 8
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            text: qsTr("The numbers show a few seconds after the call connects.")
            color: Theme.ink3
            font: Theme.type.description
        }
    }
}
