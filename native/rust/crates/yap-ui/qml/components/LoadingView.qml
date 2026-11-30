pragma ComponentBehavior: Bound
import QtQuick
import Yap.Ui

// What stands in while something loads: a skeleton (`skeleton`, the shape
// of what is coming) or, with none, the spinner. No words on screen; the
// name is `label`. Bind `running`, never `visible`.
//
// It holds its room from the start, but shows only after 120 ms, so a fast
// load never flashes. When `running` ends it gives up its room at once and
// fades out over what took its place (at once under reduced motion). In a
// Column the fade works because positioners skip an item of no height and
// leave it where it was.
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

    readonly property bool shown: stage.opacity > 0

    width: parent ? parent.width : 0
    implicitHeight: !running || fill ? 0 : (stage.item as Item)?.implicitHeight ?? 0
    visible: running || shown
    z: 1
    Accessible.role: Accessible.StaticText
    Accessible.name: label
    Accessible.ignored: !running || label.length === 0

    onRunningChanged: {
        if (running) {
            fade.stop()
            stage.opacity = 0
        } else if (stage.opacity > 0) {
            if (Theme.reducedMotion)
                stage.opacity = 0
            else
                fade.start()
        }
    }

    Timer {
        interval: root.delay
        running: root.running && root.visible && !root.shown
        onTriggered: stage.opacity = 1
    }
    NumberAnimation {
        id: fade
        target: stage
        property: "opacity"
        to: 0
        duration: Theme.dur2Exit
        easing.type: Easing.Linear
    }
    Loader {
        id: stage
        active: root.running || root.shown
        enabled: false
        opacity: 0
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
