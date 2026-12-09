# Yap on the watch: the dial

The Talk Tree (`/DESIGN.md`, `Yap.Ui`'s `Theme`) as a round instrument. Target: a 466 px round AMOLED (233 dp), Qt 6.11 Quick, little RAM. The QML is `native/wear/qml/` (module `Yap.Wear`); `qml/preview/` is a desktop harness and never ships.

## Direction

- True black `#000000` everywhere (`WatchTheme.ground`), in every theme. No plies, no cards, no shadows.
- Squared 2 dp keys and avatars (`Theme.radius`). Nothing is round but the LEDs and the dial.
- Rows keep their size and follow the bezel: a row's side inset comes from the chord at its height (`DialList.curveAt`). Rows never scale or fade themselves; two black scrims over the list do the edge fade.
- Colour is only light: presence LEDs, the talk LED, the red count chip. Words, rules, the "New" line and the mention bar are ink. (Links inside a message keep the core's rich-text colours.)
- The call you are in is the first home row (`CallEntryRow`), not a second page.
- Pages cut; nothing slides. The only motion is a press (tint, 0.97 settle, `Theme.dur1`) and the crown's 90 ms glide.

## Tokens (`WatchTheme`, dp)

| Token                            | Value         | Use                                                                                     |
| -------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `face`, `r`                      | 233, face / 2 | the dial; WearApp binds `face` to its size                                              |
| `ground`                         | `#000000`     | pages, scrims, cut-outs                                                                 |
| `gutter`                         | 5.2 % (12)    | least side inset of a row                                                               |
| `edge`                           | 14.6 % (34)   | bottom fade (plus 4)                                                                    |
| `curvePad`                       | 6             | what rides the curve stays this clear of the bezel                                      |
| `column`                         | 71.2 % (166)  | reading column: messages, copy. The widest that stays inside the dial between the fades |
| `row`, `rowGap`                  | 48, 4         | list rows, and the smallest touch target                                                |
| `key`, `keyWidth`                | 48, 132       | keys                                                                                    |
| `avatar`, `qr`                   | 32, 96        |                                                                                         |
| `timeTop`, `timeBand`            | 10, 24        | the time's line; the list is black under the band, clear 12 dp later                    |
| `listTop`, `listTail`, `keyTail` | 34, 100, 40   | a list's first thing; the tail after the last row; the tail after a closing key         |
| `inset(dy)`, `curve(dy)`         |               | the bezel's inset `dy` from the middle; the side margin for it                          |

Type: `Theme.type` roles, plus five on `WatchTheme`: `clock` (Martian 13), `clockAmbient` (Martian 600, 46, drawn in outline), `code` (Martian 600, 26), `codeAmbient` (Martian 20), `author` (Bricolage 700, 13). Roles in use: `control`/`author` 15 (names, keys), `message` 15, `description` 13 (second lines, copy), `silk` 11 (legends), `numSm`/`kbd` 11 (stamps, counts), `poster` 40 (the name on sign-in). Nothing under 11. Keep `Theme.textScale` at or under 1.15: rows are 48 dp.

Ink: `ink1` what you read first (unread names, message text), `ink2` read names and second lines of unread rows, `ink3` legends, stamps and quiet second lines. Fills: `tint1` (call row, skeletons), `tint3` (press, avatar key).

## Components

| Component         | API                                                                                                                                                        | Rule                                                                                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RoundPage`       | `showTime`, default content                                                                                                                                | every page's root: ground, content, the time on top                                                                                                                                                                                                          |
| `TimeText`        |                                                                                                                                                            | `WatchClock.text`; only RoundPage places it                                                                                                                                                                                                                  |
| `DialList`        | `model delegate header footer spacing reuseItems cacheBuffer interactive`, `follow`, `count`, `atEnd`, `view`; `curveAt(cy, half)`, `crown(px)`, `toEnd()` | the only list. `curveAt` takes content coordinates: a delegate binds `inset: list.curveAt(y + height / 2, 18)`; inside a header or footer add that item's own `y`. `follow` keeps a list at its end as rows arrive. The ListView is `objectName: "wearList"` |
| `ConversationRow` | DmListModel roles, `inset`, `selected()`                                                                                                                   | 48 dp. Unread: name in `author` ink1; read: `control` ink2; muted: ink3. Second line: `preview`, else "Playing X", else the custom status                                                                                                                    |
| `CallEntryRow`    | `name`, `inset`, `selected()`                                                                                                                              | tint1 plate, talk LED, silk "Voice connected", the channel                                                                                                                                                                                                   |
| `SkeletonRow`     | `inset`, `nameWidth`                                                                                                                                       | still, tint1, no shimmer                                                                                                                                                                                                                                     |
| `MessageRow`      | MessageListModel roles (not `authorColor`)                                                                                                                 | text in the column, no avatar, no bubble. Author line unless `grouped`. Attachments are a silk chip; media stays on the phone                                                                                                                                |
| `RuleHeader`      | `legend`, `index`, `inset`                                                                                                                                 | silk legend and Martian index on a 2 dp ink rule; one per list                                                                                                                                                                                               |
| `UnreadMark`      | `unread`, `count`                                                                                                                                          | red count chip, else an 8 dp ink pip                                                                                                                                                                                                                         |
| `WatchAvatar`     | `initials`, `source`, `presence`, `size`                                                                                                                   | square; LED in a black notch                                                                                                                                                                                                                                 |
| `WatchKey`        | `text`, `variant` (`primary`, `secondary`, `ghost`, `danger`), `clicked()`                                                                                 | 132 x 48. `primary` (white, notched) only where the page exists for that one action (sign-in). A key under content to read is `secondary`                                                                                                                    |
| `QrPlate`         | `matrix`, `size`                                                                                                                                           | white plate, painted once per matrix, literal black and white                                                                                                                                                                                                |
| `AmbientView`     | `kicker`, `count`, `code`, `shift`                                                                                                                         | outline time, one line of state in thin grey. No fill, LED, picture, message text or timer                                                                                                                                                                   |

## Pages

- `ConversationListPage` (reference): `loading`, `offline`, `callName`; `opened(channelId, name)`, `callOpened()`; `crown(px)`. Header: 34 dp, call row if any, RuleHeader "Conversations" + count ("Reconnecting" while offline). Loading: 3 SkeletonRows. Empty: "No conversations yet" / "Start one on your phone."
- `ConversationPage`: `title`, `ready`; `replyRequested()`; `crown(px)`. RuleHeader with the name, MessageRows (`reuseItems: false`), a secondary "Reply" key, opens at its end.
- `SignInPage`: `qr`. Signed out: "Yap", "Sign in with your phone." (or `Session.status`), "Get a code". Waiting: QrPlate at y 32, the code at y 132, "Approve on your phone" (or `Session.status`) at y 166.
- `WearApp`: the root, below.

## Copy

Sentence case, no exclamation marks, the phone's words ("conversation", "Approve"). One line per state; a second line only says what to do next. Silk legends are one or two words.

## Do / don't

- Do bind every row's `inset` to `curveAt`; don't centre a fixed-width row and hope it clears the bezel.
- Do put anything wider than 132 dp between y 38 and y 195 at rest; outside that the dial is narrower than the column.
- Don't add colour for state. Dim the ink or change the word ("Reconnecting").
- Don't animate lists, skeletons or page changes; don't use `opacity`, `clip`, `layer` or shaders on a page.
- Don't put a white key under content the user came to read.
- Don't load pictures larger than they are drawn (`sourceSize`), and no decorations, banners or APNGs on the watch.

## Wiring (for the builder)

Module: register `native/wear/qml/*.qml` as `Yap.Wear` (as yap-ui's `build.rs` does for `Yap.Ui`), `WatchTheme` and `WatchClock` as singletons. Do not register `preview/`.

`WearApp` (fill the window with it):

| Member                      | Who         | What                                                                                                                |
| --------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------- |
| `ambient: bool`             | shell sets  | Wear ambient mode. Shows AmbientView, hides the pages, stops the clock's timer                                      |
| `signInQr: string`          | shell sets  | QR of `Session.verificationUrl`: rows of `0`/`1` joined by `\n`, no quiet zone, EC level L, at most 37 modules      |
| `callName: string`          | shell sets  | the voice channel in use, or empty (later, with the voice remote)                                                   |
| `crown(px)`                 | shell calls | rotary input in dp, positive toward the end                                                                         |
| `back() -> bool`            | shell calls | system back or swipe-dismiss. `true`: used (closed a conversation, cancelled sign-in). `false`: finish the activity |
| `tick()`                    | shell calls | once a minute while ambient (Java's ambient update): refreshes the time, steps the burn-in shift                    |
| `open(channelId, name)`     | shell calls | open a conversation from a notification                                                                             |
| `replyRequested(channelId)` | signal      | the Reply key: start the reply input (RemoteInput) and send                                                         |
| `callRequested()`           | signal      | the call row: the voice remote, a later screen                                                                      |

Routing: `Session.SignedOut`/`DeviceCode` show SignInPage; `Boot`/`Loading` show home with `loading`; `Ready` shows home, or ConversationPage while `openId` is set. On `Ready` WearApp calls `Nav.selectHome()`; a row calls `Nav.selectChannel(id)`; messages bind once `Nav.activeChannelId === openId`. Also read: `Nav.connected`, `Nav.dmUnread`, `Session.status`, `Session.userCode`, `Session.startSignIn()`, `Session.cancelSignIn()`.

Roles used:

- DmListModel: `channelId name avatar initials presence customStatus game unread mentions notifyMuted`, and `preview`.
- MessageListModel: `author html time grouped mine pending failed mentioned newDivider attachments call blocked`.

New role: add `preview: String => Preview "preview"` to `DmRow` in `yap-core/src/store/view.rs`: the conversation's last message as one plain line (no markup, at most 80 characters, "You: " before your own, "Attachment" for a message with no text, empty when unknown). The row already falls back when it is missing.

Shell: `Theme.themeId` stays `dark`; WearApp sets `Theme.touch` and `hoverUi`. Load only the cuts in use: BricolageKey SemiBold/Bold/ExtraBold, BricolagePoster ExtraBold, Geist Regular/Italic, GeistMono Regular, MartianNum Medium/SemiBold, MartianSilk Medium. Java: rotary `ACTION_SCROLL` to `crown` (pixels divided by density), back to `back()`, `AmbientLifecycleObserver` enter/exit to `ambient` and update to `tick()`.

## Preview

`qml/preview/` holds stub `Yap.Ui` singletons (real `Theme`; fake `Session`, `Nav`, `DmListModel`, `MessageListModel`) and a `Yap.Wear` qmldir onto the real files. `python qml/preview/render.py <out dir> [--probe] [scene ...]` renders round-masked 466 px PNGs with the stock Qt `qml` tool; the `selftest` scene walks WearApp's API. Add a scene for every new state.

## Remaining

1. Shell: `Yap.Wear` module, `Main.qml` hosting WearApp, fonts, the Java hooks above, QR generation.
2. `preview` role in yap-core.
3. Reply: RemoteInput (voice, keyboard) from `replyRequested`, the pending and "Not sent" rows already draw.
4. Voice remote (`CallPage`): from `callRequested`. A DialList: RuleHeader with the channel, roster rows (WatchAvatar, name, speaking as the talk LED), then three 48 dp keys: Mute and Deafen `secondary`, Leave `danger`. Set `callName` from `Voice.channelName`.
5. On the device: check the fades and the curve at 466 px, the crown's step, TalkBack order, and memory with 50 conversations.
