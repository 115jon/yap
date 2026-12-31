pragma Singleton
import QtQuick

QtObject {
    readonly property int hitMin: 0
    readonly property bool hoverUi: false
    readonly property int radius: 4
    readonly property int iconXl: 24
    readonly property int iconLg: 20
    readonly property int iconMd: 16
    readonly property int iconSm: 14
    readonly property int dur1: 0
    readonly property real scalePressIcon: 1
    readonly property var easeOut: [0, 0, 1, 1, 1, 1]
    readonly property color ink1: "white"
    readonly property color ink2: "white"
    readonly property color ink3: "white"
    readonly property color liveInk: "white"
    readonly property color dangerInk: "white"
    readonly property color mutedState: "white"
    readonly property color mutedStateTint: "gray"
    readonly property color liveTint: "gray"
    readonly property color tint1: "gray"
    readonly property color tint2: "gray"
    readonly property color focus: "white"
    readonly property int keySm: 32
    readonly property int control: 40
    readonly property int controlLg: 48
    readonly property int dur2Exit: 100
    readonly property int dur3: 0
    readonly property int callShift: 0
    readonly property bool reducedMotion: true
    readonly property real scalePress: 1
    readonly property var type: ({ "control": Qt.font({ "pixelSize": 14 }), "controlSm": Qt.font({ "pixelSize": 12 }),
        "headline": Qt.font({ "pixelSize": 28 }), "silk": Qt.font({ "pixelSize": 12 }) })
    readonly property color ply0: "black"
    readonly property color ply2: "black"
    readonly property color ply3: "black"
    readonly property color line: "gray"
    readonly property color lineStrong: "gray"
    readonly property color accentInk: "white"
    readonly property color primaryFill: "gray"
    readonly property color primaryFillInk: "white"
    readonly property color dangerFill: "red"
    readonly property color dangerFillInk: "white"
    readonly property color dangerTint: "gray"
    readonly property color talk: "green"
    readonly property color talkFillInk: "white"
}
