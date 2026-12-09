pragma Singleton
import QtQml.Models

// Preview stand-in for MessageListModel, on its role names. Preview only.
ListModel {
    ListElement { author: "Maya Chen"; authorColor: ""; html: "did you see the patch notes"; time: "9:12"; grouped: false; mine: false; pending: false; failed: false; mentioned: false; newDivider: false; attachments: "[]"; call: ""; blocked: false }
    ListElement { author: "You"; authorColor: ""; html: "yeah, the bat nerf hurts"; time: "9:14"; grouped: false; mine: true; pending: false; failed: false; mentioned: false; newDivider: false; attachments: "[]"; call: ""; blocked: false }
    ListElement { author: "Maya Chen"; authorColor: ""; html: "clipped the last fight for you"; time: "9:38"; grouped: false; mine: false; pending: false; failed: false; mentioned: false; newDivider: true; attachments: "[{}]"; call: ""; blocked: false }
    ListElement { author: "Maya Chen"; authorColor: ""; html: "are you on tonight?"; time: "9:38"; grouped: true; mine: false; pending: false; failed: false; mentioned: false; newDivider: false; attachments: "[]"; call: ""; blocked: false }
}
