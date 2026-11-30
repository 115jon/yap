pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// What stands in while something loads: a skeleton (`skeleton`, the shape
// of what is coming) or, with none, the spinner. No words on screen; the
// name is `label`. Bind `running`, never `visible`.
//
// It holds its room from the start, but shows only after 120 ms, so a fast
// load never flashes. When `running` ends it is gone at once, room and
// paint, so it never lies over what took its place. (A fade could not work
// in a Column, Row or Grid: positioners cull an item of no height, so
// nothing would paint, and elsewhere it would ghost over the new content.)
//
// The skeleton needs an implicitHeight. `fill` sizes it to the view instead
// (an anchored view). A spinner's view is `spinnerRoom` high.
Item {
    id: root

    property bool running: false
    property string label
    property Component skeleton: null
    property bool fill: false
    property int delay: 120
    property int spinnerSize: Theme.iconLg
    property int spinnerRoom: 56
    property bool onMedia: false
    property color spinnerColor: onMedia ? "#ffffff" : Theme.ink3

    // Past its delay and still running: the skeleton or spinner is painted.
    property bool revealed: false
    readonly property bool shown: running && revealed

    width: parent ? parent.width : 0
    implicitHeight: !running || fill ? 0 : (stage.item as Item)?.implicitHeight ?? 0
    visible: running
    z: 1
    Accessible.role: Accessible.StaticText
    Accessible.name: label
    Accessible.ignored: !running || label.length === 0

    onRunningChanged: if (!running) revealed = false

    Timer {
        interval: root.delay
        running: root.running && root.visible && !root.revealed
        onTriggered: root.revealed = true
    }
    Loader {
        id: stage
        active: root.running
        enabled: false
        visible: root.shown
        width: root.width
        height: root.fill ? root.height : (item as Item)?.implicitHeight ?? 0
        sourceComponent: root.skeleton ?? spinner
    }
    Component {
        id: spinner
        Item {
            implicitHeight: root.spinnerRoom
            Spinner {
                anchors.centerIn: parent
                size: root.spinnerSize
                onMedia: root.onMedia
                color: root.spinnerColor
                running: root.shown
                Accessible.ignored: true
            }
        }
    }
}
