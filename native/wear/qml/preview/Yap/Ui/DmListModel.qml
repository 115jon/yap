pragma Singleton
import QtQml.Models

// Preview stand-in for DmListModel, on its role names. Preview only.
ListModel {
    ListElement { channelId: "c1"; name: "Maya Chen"; avatar: ""; initials: "MC"; presence: "online"; customStatus: ""; game: ""; unread: true; mentions: 3; notifyMuted: false; preview: "are you on tonight?" }
    ListElement { channelId: "c2"; name: "Dre"; avatar: ""; initials: "D"; presence: "idle"; customStatus: ""; game: "Deadlock"; unread: true; mentions: 0; notifyMuted: false; preview: "" }
    ListElement { channelId: "c3"; name: "Priya Nair"; avatar: ""; initials: "PN"; presence: "dnd"; customStatus: ""; game: ""; unread: false; mentions: 0; notifyMuted: false; preview: "sent the clip, check it" }
    ListElement { channelId: "c4"; name: "Tomas Rivera"; avatar: ""; initials: "TR"; presence: "offline"; customStatus: ""; game: ""; unread: false; mentions: 0; notifyMuted: false; preview: "ok see you then" }
    ListElement { channelId: "c5"; name: "Jules"; avatar: ""; initials: "J"; presence: "online"; customStatus: ""; game: ""; unread: false; mentions: 0; notifyMuted: true; preview: "lol" }
    ListElement { channelId: "c6"; name: "Sam Okafor"; avatar: ""; initials: "SO"; presence: "offline"; customStatus: "Back Monday"; game: ""; unread: false; mentions: 0; notifyMuted: false; preview: "" }
    ListElement { channelId: "c7"; name: "Lena"; avatar: ""; initials: "L"; presence: "online"; customStatus: ""; game: ""; unread: false; mentions: 0; notifyMuted: false; preview: "thanks!" }
}
