import QtQuick
import Yap.Ui

// A collection's own colours behind its art (the catalog's CSS
// `linear-gradient`, as `{vertical, stops: [[at, colour], ...]}`; up to
// three stops), else tint-1.
Rectangle {
    id: root

    property var gradientInfo: null
    property bool subtle: false

    readonly property var stops: gradientInfo && gradientInfo.stops ? gradientInfo.stops : []
    function stop(i) {
        return stops.length === 0 ? [i / 2, Theme.tint1] : stops[Math.min(i, stops.length - 1)]
    }

    color: subtle ? Theme.ply2 : Theme.tint1

    Rectangle {
        anchors.fill: parent
        radius: parent.radius
        opacity: root.subtle ? 0.2 : 1
        gradient: Gradient {
            orientation: root.gradientInfo && root.gradientInfo.vertical === false ? Gradient.Horizontal : Gradient.Vertical
            GradientStop { position: root.stop(0)[0]; color: root.stop(0)[1] }
            GradientStop { position: root.stops.length > 2 ? root.stop(1)[0] : root.stop(1)[0] * 0.999; color: root.stop(1)[1] }
            GradientStop { position: root.stop(2)[0]; color: root.stop(2)[1] }
        }
    }
}
