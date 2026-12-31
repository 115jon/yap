import QtQuick

QtObject {
    property var view: ({ "remote": { "name": "Ada", "avatar": "" } })
    property string callId
    property bool incomingElsewhere: false
    property int accepted: 0
    property int declined: 0
    function accept(video) { accepted += 1 }
    function decline() { declined += 1 }
}
