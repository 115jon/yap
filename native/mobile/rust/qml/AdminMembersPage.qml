pragma ComponentBehavior: Bound
import QtQuick
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// Server settings → Members on the phone: everyone in the server with the
// roles they hold; a tap opens the member (AdminMemberPage: roles, Kick,
// Ban). The desktop does these from the member list and the profile card.
AdminPage {
    id: root

    readonly property var members: model.members ?? []
    readonly property var roles: model.roles.items ?? []

    title: qsTr("Members")

    function roleNames(ids) {
        return roles.filter(role => !role.isDefault && ids.includes(role.id)).map(role => role.name).join(", ")
    }
    Component.onCompleted: {
        if (server)
            Admin.load(server.id, "roles")
    }

    AdminSection {
        visible: root.members.length > 0
        title: root.members.length === 1 ? qsTr("1 member") : qsTr("%1 members").arg(root.members.length)

        Repeater {
            model: root.members
            delegate: AdminRow {
                id: memberRow
                required property var modelData
                text: modelData.name + (modelData.id === Session.meId ? qsTr(" (you)") : "")
                hint: root.roleNames(modelData.roleIds)
                leading: Component {
                    Avatar {
                        size: 24
                        initials: memberRow.modelData.initials
                        source: memberRow.modelData.avatar
                    }
                }
                onOpened: Router.open("AdminMemberPage", { userId: modelData.id }, { key: modelData.id })
            }
        }
    }

    LoadingView {
        running: root.members.length === 0
        label: qsTr("Loading members")
        skeleton: SkeletonRows {
            count: 8
            rowHeight: 56
            avatar: 24
            avatarGap: 16
            lines: 2
            header: 38
        }
    }
}
