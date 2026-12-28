pragma Singleton
import QtQuick

QtObject {
    property bool hasNewer: true
    property bool hasOlder: false
    property bool olderLoading: false
    property bool newerLoading: false
    property string restoreId: ""
    property string dividerId: ""

    signal bottomReported(bool atBottom)
    signal reland()
    signal jumped(string id)

    function indexOfMessage(id) { return Number(id.slice(1)) }
    function setAtBottom(atBottom) { bottomReported(atBottom) }
    function setSeenFrom(id) {}
    function scrollAt(id) {}
    function loadOlder() {}
    function loadNewer() {}
}
