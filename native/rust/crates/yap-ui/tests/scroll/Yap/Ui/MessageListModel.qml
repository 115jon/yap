pragma Singleton
import QtQuick

ListModel {
    signal aboutToAppend()
    signal appended(bool mine)
}
