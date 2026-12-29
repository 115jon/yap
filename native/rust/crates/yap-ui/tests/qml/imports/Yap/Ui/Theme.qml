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
}
