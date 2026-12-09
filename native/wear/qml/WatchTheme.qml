pragma Singleton
import QtQuick
import Yap.Ui

// Watch-only metrics over Yap.Ui's Theme (native/wear/DESIGN.md). Colours,
// radii, motion and every type role but the four below come from Theme.
// Units are dp: the TicWatch Pro 5's 466 px dial is 233 dp at 2x.
QtObject {
    id: watch

    // The dial's diameter; the shell binds it to the window's width.
    property real face: 233
    readonly property real r: face / 2

    // The dial is true black in every theme (AMOLED): pages, edge fades
    // and cut-outs use this, never Theme.ply0, which a theme may tint.
    readonly property color ground: "#000000"

    // Wear's round insets: 14.6 % (the square inscribed in the dial) and
    // 5.2 % (the least a row keeps from the bezel at the dial's middle).
    readonly property int edge: Math.round(face * 0.146)
    readonly property int gutter: Math.round(face * 0.052)
    // What rides the bezel's curve stays this clear of it.
    readonly property int curvePad: 6
    // The reading column (message text, sign-in copy): the widest that
    // stays inside the dial between the two edge fades.
    readonly property int column: Math.round(face * 0.712)

    readonly property int row: 48
    readonly property int rowGap: 4
    readonly property int key: 48
    readonly property int keyWidth: 132
    readonly property int avatar: 32
    readonly property int qr: 96
    // The time's line, and the band under which list content is hidden.
    readonly property int timeTop: 10
    readonly property int timeBand: 24
    // A list's first thing starts here, clear of the time; its tail lets
    // the last row reach the dial's middle; a closing key keeps this much
    // under it, clear of the bottom fade.
    readonly property int listTop: 34
    readonly property int listTail: 100
    readonly property int keyTail: 40

    // How far the bezel has closed in, `dy` above or below the dial's
    // middle: 0 there, `r` at the top and bottom.
    function inset(dy) {
        const d = Math.min(Math.abs(dy), r)
        return r - Math.sqrt(r * r - d * d)
    }
    // The side margin of a box whose far edge is `dy` from the middle.
    function curve(dy) {
        return Math.min(Math.round(r) - 24, Math.max(gutter, Math.round(inset(dy)) + curvePad))
    }

    // The five watch type roles; the rest are Theme.type's.
    readonly property font clock: Qt.font({ family: "Yap Martian Num", pixelSize: Math.round(13 * Theme.textScale), weight: Font.Medium, hintingPreference: Theme.hinting })
    readonly property font clockAmbient: Qt.font({ family: "Yap Martian Num SemiBold", pixelSize: 46, weight: Font.DemiBold, hintingPreference: Theme.hinting })
    readonly property font code: Qt.font({ family: "Yap Martian Num SemiBold", pixelSize: 26, weight: Font.DemiBold, letterSpacing: 1.04, hintingPreference: Theme.hinting })
    readonly property font codeAmbient: Qt.font({ family: "Yap Martian Num", pixelSize: 20, weight: Font.Medium, letterSpacing: 0.8, hintingPreference: Theme.hinting })
    readonly property font author: Qt.font({ family: "Yap Bricolage Key Bold", pixelSize: Math.round(13 * Theme.textScale), weight: Font.Bold, hintingPreference: Theme.hinting })
}
