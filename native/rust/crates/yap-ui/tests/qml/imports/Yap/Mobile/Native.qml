pragma Singleton
import QtQuick

QtObject {
    enum Haptic { Tick, LongPress, Confirm, Reject }
    property real gestureInset: 0
    property var layers: []
    function haptic(kind) {}
    function pushBackLayer(layer) { layers.push(layer) }
    function popBackLayer(layer) { layers = layers.filter(each => each !== layer) }
}
