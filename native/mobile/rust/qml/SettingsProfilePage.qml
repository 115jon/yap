pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// Settings > Profile: who you are and Edit profile (ProfileEditPage), then
// your status and its custom line (Session.setStatus).
SettingsFrame {
    id: root

    // Edit profile (Main.wire opens ProfileEditPage).
    signal profileEditRequested()

    readonly property string status: Session.meStatus.length > 0 ? Session.meStatus : "online"

    title: qsTr("Profile")

    Column {
        width: parent.width
        spacing: 16
        Row {
            width: parent.width
            spacing: 16
            PresenceAvatar {
                id: face
                anchors.verticalCenter: parent.verticalCenter
                size: 64
                initials: Session.meInitials.length > 0 ? Session.meInitials : "?"
                source: Session.meAvatar
                deco: Session.meDeco
                presence: root.status
                ground: root.color
            }
            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - face.width - parent.spacing
                spacing: 2
                DisplayName {
                    width: parent.width
                    text: Session.meName
                    nameStyle: Session.meNameStyle
                    color: Theme.ink1
                    font: Theme.type.pageTitle
                    ground: root.color
                }
                Text {
                    width: parent.width
                    textFormat: Text.PlainText
                    text: "@" + Session.meUsername
                    elide: Text.ElideRight
                    color: Theme.ink2
                    font: Theme.type.description
                }
            }
        }
        KitButton {
            width: parent.width
            variant: "secondary"
            iconName: "edit"
            text: qsTr("Edit profile")
            onClicked: root.profileEditRequested()
        }
    }

    SettingsSection {
        number: 1
        title: qsTr("Status")
        // Its ground reaches 8 past the section's edges.
        Item {
            width: parent.width
            height: presence.height
            PresencePicker {
                id: presence
                x: -8
                width: parent.width + 16
                status: root.status
                hints: true
                onChose: value => {
                    Native.haptic(Native.Tick)
                    Session.setStatus(value, Session.meCustomStatus)
                }
            }
        }
        Item { width: 1; height: 8 }
        Item {
            width: parent.width
            height: statusField.height
            MobileField {
                id: statusField
                width: parent.width
                rightPadding: clearKey.visible ? 48 : 14
                maximumLength: 128
                placeholderText: qsTr("Set a custom status")
                EnterKey.type: Qt.EnterKeyDone
                Accessible.name: qsTr("Custom status")
                Component.onCompleted: text = Session.meCustomStatus
                function save() {
                    const value = text.trim()
                    if (value !== Session.meCustomStatus)
                        Session.setStatus(root.status, value)
                }
                onAccepted: {
                    save()
                    focus = false
                    Qt.inputMethod.hide()
                }
                onActiveFocusChanged: if (!activeFocus) save()
            }
            IconKey {
                id: clearKey
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                visible: statusField.text.length > 0
                iconName: "close"
                tip: qsTr("Clear custom status")
                onClicked: {
                    statusField.text = ""
                    Session.setStatus(root.status, "")
                }
            }
            // The server's value, unless it is being typed over.
            Connections {
                target: Session
                function onMeCustomStatusChanged() {
                    if (!statusField.activeFocus)
                        statusField.text = Session.meCustomStatus
                }
            }
        }
    }
}
