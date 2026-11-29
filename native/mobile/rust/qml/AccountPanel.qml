import QtQuick
import Yap.Mobile
import com.yap.mobile
import Yap.Ui

// The account panel (Drawer Plus): it grows out of the drawer's account
// plate, upward from the plate's own edge (0.97 to 1 and in, 160 ms
// ease-out; out in 100 ms; under reduced motion it only fades), over a
// scrim. Your card on top, your presence as four rows, then the
// account rows (Yap.Ui's AccountMenuRow, the desktop's account menu rows):
// your custom status (edited in place), your profile and Edit profile
// (the desktop's account menu has it too), the collectibles shop, the
// theme (a tap
// swaps its light and dark; Match system opens Settings > Appearance), and Settings,
// the one notched primary key. The plate's own rows stay at its foot,
// where the plate is, so nothing jumps. On a short screen (a phone on its
// side) the card stops under the status bar and the rows between your card
// and Settings scroll; where that leaves less than the whole status list
// (the side, or a large text size), your card and Settings scroll with the
// rows instead, so the card's full height scrolls. Back, its predictive
// gesture, a tap on the scrim or on the rows at its foot close it.
Item {
    id: root

    // Settings, or one of its pages over it ("" for the hub).
    signal settingsRequested(string page)
    signal profileRequested(string userId)
    signal profileEditRequested()
    signal callRequested()

    property bool shown: false
    // The system back gesture's progress while it is open (Main.qml).
    property real backProgress: 0
    // The plate it grows out of, and where that stands in this item.
    property Item plate: null
    property rect from: Qt.rect(0, 0, 0, 0)

    readonly property string status: Session.meStatus.length > 0 ? Session.meStatus : "online"
    // Read here, where the panel fills the window: the card asking for its
    // own would feed its position back in.
    readonly property real topInset: SafeArea.margins.top
    // The theme picked (Settings.theme: an id or `system`), not the one
    // showing: Match system is not swapped away by a tap.
    readonly property bool systemTheme: Settings.theme === "system"
    readonly property string themeName: systemTheme ? qsTr("Match system") : Theme.themeLabel(Theme.themeId)
    // The same colourway on the other ground.
    readonly property string otherTheme: Theme.themeId.endsWith("-dark") ? Theme.themeId.replace(/-dark$/, "-light")
        : Theme.themeId.endsWith("-light") ? Theme.themeId.replace(/-light$/, "-dark")
        : Theme.themeId === "light" ? "dark" : "light"

    // What is left between your card and Settings cannot show the status
    // choices whole: the card scrolls as one.
    readonly property bool compact: card.room - head.height - tail.height < presence.height + 9
    onCompactChanged: Qt.callLater(whole.reveal)

    function openFrom(item) {
        if (!item)
            return
        plate = item
        place()
        statusField.editing = false
        whole.contentY = 0
        backProgress = 0
        shown = true
    }
    function close() {
        if (!shown)
            return
        if (statusField.editing)
            statusField.save()
        // A field that kept focus would raise the keyboard on the next open.
        field.focus = false
        Qt.inputMethod.hide()
        shown = false
        // The back gesture's shrink stays on the card as it leaves.
    }
    function place() {
        if (!plate)
            return
        const at = plate.mapToItem(root, 0, 0)
        from = Qt.rect(at.x, at.y, plate.width, plate.height)
    }
    // Later: a rotation resizes this before the drawer lays its plate out.
    onWidthChanged: if (shown) Qt.callLater(place)
    onHeightChanged: if (shown) Qt.callLater(place)
    Connections {
        target: root.shown ? root.plate : null
        function onWidthChanged() { Qt.callLater(root.place) }
        function onHeightChanged() { Qt.callLater(root.place) }
    }

    visible: shown || grow > 0
    // TalkBack reads only the panel while it is open (cpp/a11y.h).
    A11y.modal: shown
    // 0 closed, 1 open: the card's scale and opacity, the scrim's.
    property real grow: shown ? 1 : 0
    onGrowChanged: if (grow <= 0) backProgress = 0
    Behavior on grow {
        NumberAnimation {
            duration: root.shown ? Theme.durPopover : Theme.durPopoverExit
            easing.type: Easing.BezierSpline
            easing.bezierCurve: Theme.easeOut
        }
    }

    Rectangle {
        anchors.fill: parent
        color: Theme.scrim
        opacity: root.grow * (1 - 0.5 * root.backProgress)
        MouseArea {
            anchors.fill: parent
            enabled: root.shown
            onClicked: root.close()
        }
    }

    FloatPlate {
        id: card
        rule: true
        x: root.from.x
        width: root.from.width
        height: whole.height
        // The keyboard (a custom status being typed) lifts it clear.
        readonly property real foot: root.from.y + root.from.height
        readonly property real lift: Math.max(0, Native.imeHeight + 8 - (root.height - foot))
        // Its tallest: from its foot up to just under the status bar (a
        // phone on its side, a large text size); the rows scroll within.
        readonly property real room: foot - lift - (root.topInset + 8)
        y: Math.max(root.topInset + 8, foot - height - lift)
        transformOrigin: Item.Bottom
        scale: (Theme.scaleIn + (1 - Theme.scaleIn) * root.grow) * (1 - (Theme.reducedMotion ? 0 : 0.05) * root.backProgress)
        opacity: root.grow * (1 - 0.3 * root.backProgress)
        enabled: root.shown
        Accessible.role: Accessible.Dialog
        Accessible.name: qsTr("Account options")

        // Taps inside the card stay in it (not the scrim's).
        MouseArea { anchors.fill: parent }

        // The whole card: it scrolls only where `compact`, and is its content
        // (not clipped, not moving) everywhere else.
        Flickable {
            id: whole
            width: parent.width
            height: root.compact ? Math.min(content.height, Math.max(0, card.room)) : content.height
            contentWidth: width
            contentHeight: content.height
            clip: root.compact
            interactive: root.compact && contentHeight > height
            boundsBehavior: Flickable.StopAtBounds
            // The custom status field stays in view as the keyboard cuts
            // the card shorter (the rows' own scroll does this otherwise).
            function reveal() {
                if (!statusField.editing || !root.compact)
                    return
                const top = statusField.mapToItem(content, 0, 0).y
                const bottom = top + statusField.height
                if (top < contentY)
                    contentY = top
                else if (bottom > contentY + height)
                    contentY = Math.min(bottom - height, Math.max(0, contentHeight - height))
            }
            onHeightChanged: reveal()
        }

        Column {
            id: content
            parent: whole.contentItem
            width: whole.width

            // Your card: the avatar, your name and handle, the close key.
            Item {
                id: head
                width: parent.width
                height: Math.max(48, names.implicitHeight) + 24
                PresenceAvatar {
                    id: face
                    x: 14
                    y: 14
                    size: 48
                    initials: Session.meInitials.length > 0 ? Session.meInitials : "?"
                    source: Session.meAvatar
                    deco: Session.meDeco
                    presence: root.status
                    ground: Theme.ply3
                }
                Column {
                    id: names
                    anchors.left: face.right
                    anchors.leftMargin: 12
                    anchors.right: closeKey.left
                    anchors.rightMargin: 4
                    anchors.verticalCenter: face.verticalCenter
                    spacing: 2
                    DisplayName {
                        width: parent.width
                        text: Session.meName
                        nameStyle: Session.meNameStyle
                        color: Theme.ink1
                        font: Theme.type.sectionTitle
                        ground: Theme.ply3
                    }
                    Text {
                        width: parent.width
                        textFormat: Text.PlainText
                        text: Session.meUsername
                        elide: Text.ElideRight
                        color: Theme.ink3
                        font: Theme.type.description
                    }
                }
                IconKey {
                    id: closeKey
                    anchors.right: parent.right
                    anchors.rightMargin: 4
                    anchors.verticalCenter: face.verticalCenter
                    iconName: "close"
                    tip: qsTr("Close")
                    Accessible.name: qsTr("Close account options")
                    onClicked: root.close()
                }
            }

            // Between your card and Settings: scrolls when the card is cut
            // to the room it has.
            Flickable {
                id: middle
                width: parent.width
                height: root.compact ? rows.height : Math.max(0, Math.min(rows.height, card.room - head.height - tail.height))
                contentHeight: rows.height
                clip: true
                interactive: contentHeight > height
                boundsBehavior: Flickable.StopAtBounds
                // The custom status field stays in view as the keyboard
                // cuts the card shorter.
                function reveal() {
                    if (!statusField.editing || root.compact)
                        return
                    const top = statusField.y
                    const bottom = top + statusField.height
                    if (top < contentY)
                        contentY = top
                    else if (bottom > contentY + height)
                        contentY = Math.min(bottom - height, Math.max(0, contentHeight - height))
                }
                onHeightChanged: reveal()

                Column {
                    id: rows
                    width: middle.width

                    Item {
                        width: parent.width
                        height: presence.height + 9
                        PresencePicker {
                            id: presence
                            x: 4
                            width: parent.width - 8
                            status: root.status
                            onChose: value => {
                                Native.haptic(Native.Tick)
                                Session.setStatus(value, Session.meCustomStatus)
                            }
                        }
                        // Choices above, actions below.
                        Rectangle {
                            y: presence.height + 4
                            width: parent.width
                            height: 1
                            color: Theme.line
                        }
                    }

                    // Your custom status: the row, or the field while it is typed.
                    Item {
                        id: statusField
                        property bool editing: false
                        width: parent.width
                        height: editing ? field.height + 8 : customRow.height
                        onEditingChanged: if (editing) {
                            Qt.callLater(middle.reveal)
                            Qt.callLater(whole.reveal)
                        }
                        function save() {
                            if (!editing)
                                return
                            editing = false
                            const value = field.text.trim()
                            if (value !== Session.meCustomStatus)
                                Session.setStatus(root.status, value)
                        }
                        AccountMenuRow {
                            id: customRow
                            x: 4
                            width: parent.width - 8
                            visible: !statusField.editing
                            glyph: "emoji"
                            text: Session.meCustomStatus.length > 0 ? Session.meCustomStatus : qsTr("Set a custom status")
                            quiet: Session.meCustomStatus.length === 0
                            onTriggered: {
                                field.text = Session.meCustomStatus
                                statusField.editing = true
                                field.forceActiveFocus()
                                Qt.inputMethod.show()
                            }
                        }
                        MobileField {
                            id: field
                            x: 12
                            y: 4
                            width: parent.width - 24
                            visible: statusField.editing
                            maximumLength: 128
                            placeholderText: qsTr("Set a custom status")
                            EnterKey.type: Qt.EnterKeyDone
                            Accessible.name: qsTr("Custom status")
                            onAccepted: {
                                statusField.save()
                                Qt.inputMethod.hide()
                            }
                            onActiveFocusChanged: if (!activeFocus) statusField.save()
                        }
                    }
                    AccountMenuRow {
                        x: 4
                        width: parent.width - 8
                        glyph: "profile"
                        text: qsTr("View profile")
                        onTriggered: root.profileRequested(Session.meId)
                    }
                    AccountMenuRow {
                        x: 4
                        width: parent.width - 8
                        glyph: "edit"
                        text: qsTr("Edit profile")
                        onTriggered: root.profileEditRequested()
                    }
                    // The collectibles shop (the desktop's Shop row): a page
                    // through the router, the panel closing behind it.
                    AccountMenuRow {
                        x: 4
                        width: parent.width - 8
                        glyph: "shop"
                        text: qsTr("Shop")
                        hint: qsTr("Free")
                        Accessible.name: qsTr("Shop, every collectible is free")
                        onTriggered: {
                            root.close()
                            Router.open("ShopPage")
                        }
                    }
                    AccountMenuRow {
                        x: 4
                        width: parent.width - 8
                        glyph: "appearance"
                        text: qsTr("Theme")
                        hint: root.themeName
                        Accessible.name: root.systemTheme ? qsTr("Theme, %1. Open settings").arg(root.themeName)
                            : qsTr("Theme, %1. Switch to %2").arg(root.themeName).arg(Theme.themeLabel(root.otherTheme))
                        // Match system is chosen among the themes, in Settings.
                        onTriggered: {
                            if (root.systemTheme) {
                                root.settingsRequested("SettingsAppearancePage")
                                return
                            }
                            Native.haptic(Native.Tick)
                            Settings.chooseTheme(root.otherTheme)
                        }
                    }
                }
            }

            // Settings and the plate's rows: always in reach.
            Column {
                id: tail
                width: parent.width

                Item {
                    width: parent.width
                    height: settingsKey.height + 20
                    KitButton {
                        id: settingsKey
                        x: 12
                        y: 8
                        width: parent.width - 24
                        variant: "primary"
                        size: "lg"
                        text: qsTr("Settings")
                        ground: Theme.ply3
                        onClicked: root.settingsRequested("")
                    }
                }

                // The plate's rows, where the plate is.
                Rectangle {
                    width: parent.width
                    height: 1
                    color: Theme.line
                }
                AccountPlate {
                    width: parent.width
                    inPanel: true
                    clockShown: root.shown
                    onPanelRequested: root.close()
                    onCallRequested: root.callRequested()
                }
            }
        }
    }
}
