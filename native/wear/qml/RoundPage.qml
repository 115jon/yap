import QtQuick
import Yap.Wear

// A page on the dial: true black, the content, the time over it at the
// top. WearApp hides the pages and shows AmbientView while the dial is
// dimmed, so a page knows nothing of ambient.
Item {
    id: page

    property bool showTime: true
    default property alias content: body.data

    Rectangle {
        anchors.fill: parent
        color: WatchTheme.ground
    }
    Item {
        id: body
        anchors.fill: parent
    }
    TimeText {
        visible: page.showTime
    }
}
