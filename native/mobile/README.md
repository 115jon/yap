# Mobile on the native core: research and prototypes

How much of the native desktop client (`native/`) Android and iOS
can share, and how. The goal (owner, 2026-11-10) is to share the Qt/QML
views themselves, not only the Rust core, and make them look and behave
native on each platform. This folder holds the research, the Qt Quick
prototype on the unchanged core, and the side-by-side measurements against
a Compose baseline that has since been archived:

- **Qt Quick on Android** (this folder), the main path. The desktop's QML,
  list models and portable C++ run on a phone, under a mobile shell and a
  thin platform shim. Application id `dev.yap.app`, label "Yap" (CI's
  builds: `dev.yap.app.ci`, "Yap CI").
- **The Compose baseline** (archived): the same core behind UniFFI with
  Jetpack Compose views (crate `yap-mobile`, `mobile/rust` and
  `mobile/android`, application id `dev.yap.coreproto`), kept to compare
  against. Owner decision 2026-11-11: it was tagged and deleted from the
  tree. It lives at the tag `archive/compose-baseline`
  ([browse it](https://github.com/115jon/yap/tree/archive/compose-baseline/desktop-native/mobile)).
  The comparison and measurements below stay as history.

The Expo app (`apps/mobile`) was removed from `main` and is archived on the
`archive/expo-mobile` branch; paths under `apps/mobile` below point there.

## Recommendation

**Go with Qt Quick (a) as the mobile view layer, sharing QML with the
desktop.** The prototype shows the sharing is real, the platform gaps are
small shims, and scrolling is smooth. The costs are measured, not
estimated: a larger download, higher memory, and a short list of things
that feel off, each with a known fix.

- **Shared, one copy:** the `yap-ui` crate (`native/rust/crates/yap-ui`),
  which both apps link. It holds the `Yap.Ui` QML module (`Theme`,
  `ShellState`, `MessageDelegate`, `TreeRow`, `ServerIcon` and the
  components they use: 52 files, 8,264 lines), the domain objects (`Session`, `Nav`,
  `Chat`, `Voice`, `Profile` and the portable singletons such as `Admin`,
  `Emoji`, `Extras`, `Invites`, `Panels`), all 13 list models, the
  GUI-thread registry, the core's runtime and gateway, and the portable C++
  (`AnimatedPicture`, the icon and dither image providers). Together with
  the core, that is everything a row shows and every rule behind it.
- **Per platform:** about 7,400 lines of QML (shell, pager, pages,
  composer, upload tray, image viewer, the sheets and message actions,
  Settings and Friends, and
  the mobile side of five seams), about 720 lines of Rust (the app's
  `Platform`: TLS client, realtime, token store, and the HTTP behind Qt's
  own loads), and about 1,650 lines of C++/Java: the shim for back,
  keyboard, haptics, share, the photo picker, text size, fling and the
  system bars, and Qt's network access over the core's client.
- **Verified on the emulator:**
  - Kova sign-in, the server rail, the channel tree and `#general`, with
    the desktop's grouping, mention rows, role colours and Markdown;
  - send from the composer, and a live message from the peer arriving over
    the gateway;
  - the keyboard pushing the composer up as it animates;
  - the predictive back gesture (the page follows the finger, then pops);
  - edge to edge under the system bars, and light mode from the system;
  - 60 Hz scrolling through 170 messages;
  - a long press opening the message sheet, and from it a reaction, a
    reply, an edit and a delete arriving at the peer; swipe to reply; the
    emoji sheet's search and skin tone; text at the system's 1.3 size.
- **The price, against the Compose baseline:**
  - about 9 MB more to download (21 MB vs 12.6 MB gzipped);
  - 2.5x the memory after scrolling (148 MB vs 60 MB PSS);
  - Qt's own HTTPS needs OpenSSL on Android; pictures go over the core's
    rustls client instead (see "Gaps").

Keep the Rust boundary exactly as it is: the core does not know which view
layer draws it, and the archived Compose baseline proved a native view stays possible
for any one surface (for example a call screen) if Qt ever falls short there.

## What is shared, what is per platform

| Layer                         | Shared with desktop (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Per platform                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                          | `yap-core`, `yap-cache`, `yap-realtime`, `yap-protocol`, `yap-anim`; `gateway.rs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | TLS backend (rustls on mobile), the token store (sealed with an Android Keystore key, `vault`), the config and data folder handed in (`yap_mobile_init`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Models and bridge objects     | yap-ui: every `QAbstractListModel` (servers, tree, messages, members, DMs, …), `Session`/`Nav`/`Chat`/`Voice`/`Profile` and the portable singletons, one definition for both apps; the registry and the order view updates apply in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The app's `Platform` (`yap_ui::platform`): HTTP client, realtime, token store, start and quit hooks, the view updates only it shows (toasts, sounds, badge), uploads, share sources, video. Desktop: `rust/src/native.rs`; mobile: `rust/src/client.rs`                                                                                                                                                                                                                                                                                                                                                                               |
| Theme tokens                  | `Theme.qml` (palettes, type roles, motion, spacing), `ShellState.qml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Which theme (Settings' choice; Match system, the default, follows the light/dark mode), the text size factor (`Prefs`), and the input flags the shell binds: `Theme.touch`, `Theme.hoverUi`, `Theme.textScale`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Components and list delegates | `Yap.Ui`: `MessageDelegate` (the message renderer: grouping, replies, reactions, mention and pending rows, Markdown via Qt rich text), `ComposerCore` (what a composer does: the reply target, each channel's draft in `ComposerDrafts`, `@` suggestions, server emoji placeholders, typing pings, the send; each app keeps its own field, keys and pickers), `ChatScroll` (what the chat and thread lists do as they scroll: landing on the unread divider, following the end, read state, older pages, jumps; each list keeps its own scroll feel), `MessageActionModel` (what can be done with a message: which actions apply and in what order on each surface, the rules that gate them, the plain-text preview, and the calls that need no surface; the desktop keeps its menu, hover bar and dialogs, the phone its sheet, haptics, pickers and confirmations), `DmCallModel` (a DM's call as the core's `Calls.view` has it: whether its call area shows, which way it rings, whether we are in it, the header key's label, a lobby tile's status, and what the lobby's keys do; the desktop keeps its call area, header key and incoming card, the phone its header key, call strip, incoming sheet and call page), `TreeRow`, `ChannelRow`, `CategoryLabel`, `MemberRow`, `MemberEntry`, `DmRow`, `MentionPanel`, `GifPickerCore` (what the GIF picker does: media type and provider, screens, search and terms, recents, paging, the send; each app keeps its own layout, the desktop's popup and the phone's sheet), `ProfileDraft` (what editing your profile does: the draft and its dirty state, the core's text limits and display-name check, a picked image's type and size checks, the avatar, banner and nameplate edits, the saves; the desktop's `ProfileEditor` and the phone's `ProfileEditPage` keep their own pickers and layout), `AvatarCropState` (framing an avatar: zoom, bounds and the crop in percent; the desktop's `AvatarCropDialog` takes a mouse, the phone's `AvatarFramePage` drag and pinch), `ProviderMark` (the picker's "Powered by" mark), `PlatformIcons`, `ServerIcon`, `RailPill`, `CountBadge`, `Avatar`, `DisplayName`, `Icon`, `IconKey`, `KitButton`, `Led`, `Spinner`, `LinkText`, `LazyPopup`, `Tooltip`, the link embeds (`EmbedCard` and `embeds/`: cards, stills, direct images, X posts, TikTok and Instagram with their refresh through `Embeds.hydrate`, YouTube, Spotify, status cards), `MediaTile`, `MediaMosaic` (ImageGrid.tsx's layouts for two or more pictures; each app draws its own tiles in it), `SensitiveMediaFrame`, `PlayDisc`, `LedLabel`, `GifFavoriteStar` … | Each app's side of the eight seams the shared files import from `Yap.Platform`, with the same API: `MessageMedia`, `NameplateLayer`, `VideoSurface`, `VoiceStatusLine`, `VoiceStreamHoverCard`, and the embeds' `WebEmbedPlayer` (the desktop's WebView2 player; here the poster, and a tap plays the player page in the chat's player sheet, in Android's WebView), `InlineVideo` (the desktop plays in place; here the poster, and a tap plays it in the chat's player sheet, on Android's player) and `InlineAudio` (a post's sound; here on Android's player) (mobile: `rust/qml/seams`; desktop: its own `com.yap.native` files) |
| C++                           | yap-ui `cpp/`: `AnimatedPicture` and `ViewportWatch` (GIF/APNG/WebP through yap-anim), the `icon` and `dither` image providers, `yap_ui_register(engine)`; `yap_ui.cmake` compiles them in each app's target                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `Native` (the platform shim) and `main.cpp`. The Windows C++ (window chrome, toasts, WebView2, Media Foundation, D3D11 video) stays desktop-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Page layouts and navigation   | `ConnectionStrip`, `UnreadBanner`, `PresenceAvatar`, `GameLine` (moved into `Yap.Ui` for the phone pages; the desktop uses the same files)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The pager and its pages (`Pager`, `DrawerPage`, `DmsPane`, `ChatPage`, `MembersPage`), the stacked `ProfilePage`, `ProfileEditPage` (with `AvatarFramePage`), `SettingsPage` and `FriendsPage`, phone-sized rows where the desktop's are pointer-sized (`AccountPlate`, `AccountPanel`), `PlatformList` (the platform's scroll feel). See "Navigation"                                                                                                                                                                                                                                                                                |
| Shell                         | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `Main.qml` (edge to edge, phases, foreground/background), the Android manifest, the Java shim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### How the sharing is built

One crate, one QML module, two consumers. No file is copied:

- **`yap-ui`** (`native/rust/crates/yap-ui`, `links = "yap_ui"`) is a
  cxx-qt crate that owns the QML module `Yap.Ui` (its QML lives in the
  crate, `qml/`; its bridge files in `src/`, one flat folder, as cxx-qt-build
  requires). Its build script ends with `.build().export()`, so cxx-qt-build
  hands its initializers to the app crate that links it and exports the
  module under `CXX_QT_EXPORT_DIR/qml_modules/Yap/Ui`.
- **Each app crate** (`yap_native` on the desktop, `yap_mobile_qt` here)
  depends on it by path. Its CMake imports both modules from the one crate it
  builds: `cxx_qt_import_qml_module(yap_ui_qml URI "Yap.Ui" SOURCE_CRATE
<app crate>)` beside its own, and includes `yap-ui/cpp/yap_ui.cmake` for the
  shared C++ (an INTERFACE library, so it compiles with the app's flags).
- **The app's own QML** is its own module: `com.yap.native` on the desktop,
  `com.yap.mobile` here. Its files `import Yap.Ui`.
- **Seams.** Shared QML imports `Yap.Platform` for the eight types that
  differ per app (`InlineAudio`, `InlineVideo`, `MessageMedia`,
  `NameplateLayer`, `VideoSurface`, `VoiceStatusLine`,
  `VoiceStreamHoverCard`, `WebEmbedPlayer`). Each app's `main.cpp`
  registers its own file for each name by URL (`qmlRegisterType(QUrl("qrc:/qt/qml/<module>/..."),
"Yap.Platform", 1, 0, name)`); the desktop's are bytecode-only with the
  sources discarded, which URL registration handles. `Yap.Media` and
  `Yap.Chrome` stay C++ registrations: `yap_ui_register` adds the shared
  `AnimatedPicture`; each app registers its `DesktopShell`.
- **Rust seams** go through `yap_ui::platform::Platform`, installed once
  before QML loads (`yap_desktop_init`, `yap_mobile_init`). The registry's
  ordered `apply_one` handles every shared view update and hands the rest to
  `Platform::on_update`.
- The desktop's slim QML (bytecode only, sources discarded) is the
  `slim-qml` feature of yap-ui, which `yap_native` turns on; it needs the
  desktop's patched qt-build-utils and is off here.
- **The Android layer** is shared among the Qt apps for Android, so a watch
  app can reuse it (the phone is its first user). It is three pieces, none
  copied:
  - **`yap-android`** (`native/rust/crates/yap-android`, an rlib; in
    this folder's cargo workspace, not the desktop's, since it builds the
    core on rustls): the rustls HTTP client and logcat (`platform.rs`), the
    core's start and flush, the Keystore-sealed session token and the
    gateway task (`client.rs`), Qt's network loads over the core's client
    (`http.rs`), the panic hook for crash reports (`crash.rs`) and the push
    token and notification actions (`push.rs`). The staticlib keeps their
    `#[no_mangle]` C symbols because the C++ names them; `rust/src/lib.rs`
    re-exports them so the phone crate's C ABI is listed in one place.
  - **Its C++** (`yap-android/cpp`, `yap_android.cmake`, an INTERFACE
    library like `yap_ui_cpp`): `rustnetwork.*` (the `QNetworkReply` over the
    core's client), `keystore.cpp` (the Keystore seal) and `network.cpp`
    (the network's state).
  - **The Java** (`native/android-common/src`, the same packages as the
    phone's `dev.yap.qtproto`): `TokenVault`, `NetworkState`, `crash/`
    (`CrashReports`, `CrashInit`, `Redactor`, `Tombstone`) and the push code
    that needs no call or voice class (`PushShim`, `PushApi`, `PushStore`,
    `MessageNotifier`, `Conversation`, `NotificationActionReceiver`,
    `YapPush`). CMake copies the folder into the Gradle project
    (`yap_android_common`) and `android/build.gradle` adds it to
    `java.srcDirs`: a copy, because the project is staged and moved
    (`bundle.sh`) and has no fixed path to the source tree.
  - What stays here: the phone's `Platform` (`rust/src/client.rs`: voice,
    sound, video), `yap_mobile_init`, `push.cpp` and `native.*` (they feed
    the `Native` singleton), and the Java for calls (`IncomingCalls`,
    `CallNotifier`, `YapMessagingService`), voice, media and the activities.
    `PushShim.onForgetNotifications` is the one hook: the activity gives it
    the call notifications to clear at sign-out. `crash/CrashTest` is made
    by `build.gradle` per build (a stub unless `YAP_CRASH_TEST=1`), so a
    shell using `CrashReports` makes its own.

## Native look and feel on Qt Quick 6.11

| Behaviour                         | What Qt 6.11 does by itself                                                                                                                        | What the prototype adds                                                                                                                                                                                                                                                                                                                                                                                                                                              | State                                                                                                                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edge to edge, insets              | **Native.** `Qt.ExpandedClientAreaHint` draws under the bars; the `SafeArea` attached property gives the bar and cutout margins                    | Pages pad by `SafeArea.margins`                                                                                                                                                                                                                                                                                                                                                                                                                                      | Verified, including a taller status bar after a reboot                                                                                                                                 |
| Predictive back                   | **No.** Qt's manifest template turns `enableOnBackInvokedCallback` off and Back arrives as a key                                                   | Java shim: an `OnBackAnimationCallback` registered only while there is a page to pop, its progress driving the page, so the system plays its own back-to-home preview at the root. Before API 33, Back stays a key the shim handles                                                                                                                                                                                                                                  | Verified: the page follows the finger, then pops; the app stays open                                                                                                                   |
| Keyboard resize                   | **Partly.** With edge to edge (targetSdk 35+) the window is not resized and Qt reports no IME inset in `SafeArea`                                  | Java shim: the resting IME inset from the decor view's insets, and every frame of the animation from a `WindowInsetsAnimation` callback on the content view (Qt replaces the decor view's own); the composer sits on it (`adjustNothing`)                                                                                                                                                                                                                            | Verified at rest: the composer sits on the keyboard and the list stays at its end. The per-frame path is in place but was not captured mid-animation                                   |
| IME action, autocorrect           | **Native**: suggestions, auto-capitals and autocorrect come through Qt's input connection. `EnterKey.type` sets the action for a single-line field | Nothing for the action: Android gives a multi-line field no Send action, so the soft keyboard's Enter adds a line and the send key sends. With a hardware keyboard Enter sends and Shift+Enter adds a line                                                                                                                                                                                                                                                           | Verified: suggestions, Enter adding a line, the send key. Not checked with a hardware keyboard                                                                                         |
| Scroll physics, overscroll, fling | **Partly.** Qt's own rubber band, close to iOS's bounce. No Android stretch; fling speed and friction are Qt's defaults                            | `PlatformList`: the Android 12+ stretch emulated from `verticalOvershoot` (content stays put, scales from the far edge); every Flickable (`cpp/fling.h`): the content moves in step with the finger from the step a drag starts, and a lift flings at Android's `VelocityTracker` speed (`FlingShim.java`, all touch samples) as far as `OverScroller`'s spline goes from it                                                                                         | Fling verified by the scroll runs; distances against `OverScroller` measured on an S22 (`setprop debug.yap.fling log`). The stretch is implemented but not yet compared frame by frame |
| Haptics                           | **No.**                                                                                                                                            | Shim: `View.performHapticFeedback`. The policy: a long-press tick when the message sheet opens, a tick at the swipe-to-reply threshold and for a reaction, confirm on a confirmed delete, reject on a failed send. Nothing on a tap that navigates or a plain send (the pager ticks when a pan lands on another page)                                                                                                                                                | Wired; the emulator has no vibrator to confirm it                                                                                                                                      |
| System font, dynamic text size    | **Partly.** Qt's default font is the system's; explicit `pixelSize`s ignore the system text size                                                   | Shim reads `Configuration.fontScale` (`Native.fontScale`); `Main.qml` binds `Theme.textScale` to it times Settings' text size factor (0.85 to 2.0). Every type role, its tracking and its line box scale with it, and the px sizes in the core's rich text; icons, avatars and hit areas do not                                                                                                                                                                      | Verified at 1.3: names, messages, times, rows and sheets scale and nothing clips. Read when the app returns to the front, not live                                                     |
| Dark mode, Material You           | **Native**: `Application.styleHints.colorScheme`, live                                                                                             | `Theme.themeId` follows it. The shim reads Material You's `system_accent1` (`Native.accent`)                                                                                                                                                                                                                                                                                                                                                                         | Light/dark verified. The accent is not used: Yap's themes are brand palettes (owner decision)                                                                                          |
| Share sheet                       | **No** (Qt has `QDesktopServices` for URLs only)                                                                                                   | Shim: `ACTION_SEND` chooser, from the message sheet's Share                                                                                                                                                                                                                                                                                                                                                                                                          | Verified: the system sheet opens with the message's text                                                                                                                               |
| Photo picker                      | **No.** Qt's `FileDialog` opens the documents UI                                                                                                   | Shim: the system photo picker (`ACTION_PICK_IMAGES`, no permission) on 13+, `GET_CONTENT` on images and videos before; `OPEN_DOCUMENT` for any file; `IMAGE_CAPTURE` into the cache for a photo; each item copied into the cache for the core's path-based upload; one picture for an avatar or banner (`Native.pickImage`), turned upright by its EXIF orientation, HEIC/AVIF converted to JPEG, its location dropped, and deleted once the edit page lets go of it | Verified on API 35: three pictures picked, uploaded with progress, one retried, sent                                                                                                   |
| Pinch, double-tap, swipe away     | **Native** building blocks: `PinchArea`, `TapHandler`, `DragHandler`, a snapping `ListView`                                                        | `ImageViewerPage`: zoom about the fingers or the tap, pan, page between pictures, swipe down to close with the scrim fading; Back closes it first                                                                                                                                                                                                                                                                                                                    | Double-tap, paging, swipe down and Back verified; pinch needs two fingers, which `adb` cannot send                                                                                     |
| Notifications                     | **No** FCM/APNs module                                                                                                                             | Shim: a FirebaseMessagingService drawing the server's data-only pushes (MessagingStyle, Reply, Mark as read), the core registering the token ("Push notifications" below)                                                                                                                                                                                                                                                                                            | Verified on API 35 (Google APIs): a DM pushed in the background and with the process killed, Reply, tap to open; APNs not started                                                      |
| Text selection handles            | **Native**: Qt Quick's text fields draw Android-style handles and the cut/copy/paste bar                                                           | `persistentSelection` on the composer. In the list a press on a message's text belongs to the row (`selectByMouse: !Theme.touch`); the sheet's Select text puts the text on a page of its own                                                                                                                                                                                                                                                                        | Verified on that page: a long press selects a word and shows the handles and the Copy / Select all bar                                                                                 |
| 60/120 Hz                         | **Native**: the threaded render loop is paced by vsync at the display's rate                                                                       | `[frames]` pacing log (the render thread's swap intervals)                                                                                                                                                                                                                                                                                                                                                                                                           | 60 Hz verified (the emulator's display); 120 Hz needs a device                                                                                                                         |
| Hover and right-click affordances | Qt synthesises hover from touch                                                                                                                    | `Theme.hoverUi` off: the shared delegates' hover handlers, tints, hover-revealed keys, tooltips and hover prefetch are gated on it. `Theme.touch` on: a long press on a message emits what a right click does (`menuRequested`), rows tint while pressed, rows and keys take the touch sizes, a small key answers within 48 px (`Theme.hitMin`), and the right-click handlers are off (a touch carries no button, so a tap passed for one)                           | Verified: no hover bar or tint after a tap; a long press anywhere on a message, its text included, opens the sheet                                                                     |
| Bottom sheets                     | **No.** Controls' `Drawer` has no detents and no nested scrolling                                                                                  | `BottomSheet.qml`: a scrim, 4 px top corners, as tall as its content when that fits in 80 % of the window, else a resting detent at 60 % and a pull to full height, a drag or fling down to close, an inner list that hands its top edge to the sheet, the keyboard pushing it up. Back closes it and the predictive back gesture moves it first (`Native.pushBackLayer`)                                                                                            | Verified: open, pull to full, drag to close, Back, the back preview, a search field with the keyboard up                                                                               |
| Message actions                   | —                                                                                                                                                  | `MessageSheet` (quick reactions, then `MessageActionModel`'s sheet actions: Reply, Edit, View or Create thread, View reactions, Copy text, Select text, Share, Copy link, Mark unread, Profile, Remove embeds, Delete), `EmojiSheet` on the desktop picker's `Emoji` and `EmojiGridModel` (search, skin tone, recents), `ReactionSheet` on `Extras.reactions`, `ConfirmSheet`, `SelectTextPage`, and `SwipeReply` (a leftward drag of the row, armed at 64 px)       | Verified, and read back as the peer account: a reaction, a reply, an edit and a delete. Profile only loads `Profile`; its page is the shell's                                          |
| System bar icons                  | Not relied on                                                                                                                                      | Shim: `Native.lightBars` (`WindowInsetsController.setSystemBarsAppearance`; the view flags before API 30), bound to the theme's ground. `Native.holdDarkBars` keeps them light over a dark surface                                                                                                                                                                                                                                                                   | Verified: dark icons on the light theme, light icons on the dark one. `holdDarkBars` has no user yet                                                                                   |

The shim is one C++ singleton (`cpp/native.*`, 500 lines) over one Java
class (`android/src/dev/yap/qtproto/NativeShim.java`, 445 lines). An
iOS build backs the same `Native` properties with Swift or Objective-C:
`UIScreenEdgePanGestureRecognizer` for back, keyboard notifications,
`UIFeedbackGenerator`, `UIActivityViewController`, Dynamic Type's
`preferredContentSizeCategory`.

## Navigation

The shell is Discord's three pages, as approved for the Expo app
(`apps/mobile` `HomePager.tsx`), in Yap's instrument language:

- **Drawer** (underneath): the server rail with Home on top, the open
  server's channel tree or Home's direct messages beside it, your account
  along the foot.
- **Chat** (over it): a swipe right or the header's menu key slides it aside
  to a 56dp peek; picking a conversation, a tap on the peek or a swipe left
  brings it back.
- **Members** (to the chat's right): opened by the header's key only. A
  leftward drag on the chat is left free for a message's own gesture, and
  Android's gesture navigation owns the right edge.

`Pager.qml` moves one number, the chat's offset. A `DragHandler` on an item
over the pages watches every touch and claims it after 14dp of sideways
travel; a list that started scrolling first keeps its touch. `DragHandler`
has no direction of its own, so a `PointHandler` beside it reads which way
the touch set off (at 6dp) and switches the pan off until the finger lifts
when it is the wrong way: from the chat only a rightward drag pans, from the
drawer only a leftward one. On release the
page the lift's speed carries it past 35% of the way to is picked (a flick
over 500dp/s always goes on its way), and DESIGN's panel spring finishes the
move. Bottom sheets and the image viewer's swipe drag and settle the same
way: `DragSettle.qml`, on the numbers in `drag.mjs` (tested by Vitest,
`drag.test.ts`). A drag's threshold moves nothing, the lift's speed is
Android's own (`TouchInput`, `cpp/fling.h`), and the spring is critically
damped, over within 300ms and takes a finger at any frame. Qt's
`SpringAnimation` cannot start from a velocity, so the spring is a
`FrameAnimation`. Under Remove animations the page lands at
once.

| Width         | Layout                                                                                 |
| ------------- | -------------------------------------------------------------------------------------- |
| under 840dp   | the pager                                                                              |
| 840 to 1199dp | drawer (324dp) and chat side by side; members slide over the chat's right edge (320dp) |
| 1200dp and up | members are a 280dp column of their own, shown until their key hides it                |

Rotation is unlocked; a phone in landscape is the middle row when it is
840dp wide (an S22 Ultra in landscape is 823dp: the pager). Bottom sheets
are at most 640dp wide, centred.

Back steps through what is on top, in order: a sheet or stacked page
(profile, settings), members, the chat, then the drawer, where the app
leaves. `Native.handlesBack` is true only while something is above the
drawer, so at the root the system plays its own back-to-home preview. Leaving
never ends the process: Qt's activity exits when it is destroyed, and from
Android 14 the system keeps a root launcher activity on Back only when the
home app started it (`shouldMoveTaskToBack`); started from a notification, a
link or `adb`, it is finished and the next start is cold. The shim checks how
the activity was started (`NativeShim.keepsTaskAtRoot`: a plain launcher
intent whose referrer is the home app) and otherwise keeps its callback at the
root, where Back moves the task to the back itself. That case has no
back-to-home preview: the system plays it only for its own handler. The
predictive gesture's progress drives whichever is on top: a stacked page
shrinks or drops, the pager's chat follows the finger 40% of the way toward
the page behind and the spring finishes or returns it.

Pages over the pager open by name through the router (`Router.qml`, a
singleton): `Router.open("SearchPage")` from any page or row pushes
`SearchPage.qml`, and `Main.openPage` stacks it with the page's options
(`sheet` to rise from the bottom, `key` for one page per name and key on
top, `whileBusy` to push while the stack still animates). Main connects
the signals a page has by their names (`closeRequested`,
`profileRequested`, `profileEditRequested`, `messageRequested`,
`serverOpened`, `conversationRequested`), so a new page is its file and
its line in `rust/build.rs`, with no change to `Main.qml`; Back and the
predictive gesture step out of it like any other page.

What rides on the desktop's objects unchanged: `Nav.selectHomeLast`,
`selectServer`, `selectChannel` and `openDm`; `DmListModel` and
`MemberListModel`; `Nav.dmUnread` for Home's count; the unread and mention
marks the shared `ServerIcon` and `TreeRow` already draw; `ConnectionStrip`
(`Nav.linkAttempt`, `linkOffline`, `retryLink`) and `UnreadBanner` (with a
phone-only jump to the first unread message) under the chat header; the
`Profile` object behind the profile sheet. The conversation counts as read
only while the chat page is on screen with nothing over it. The chat page
now outlives the conversation, so it lands each one as the desktop does (on
the unread divider under the banner, else at the end, again on
`Chat.reland`) and reports the top row with `Chat.setSeenFrom`, which is
what clears a mention's count.

Verified on the emulator (portrait 411dp, landscape 914dp): the pan both
ways, a short drag returning, a flick, the peek's tap, a leftward drag on
the chat moving nothing, a vertical scroll not panning; Home and server
switching; a DM opened from the list and from a profile's Message; Home's
count for an unread DM; a peer mention raising the server's count and
opening the channel clearing it; Back through sheet, members, chat and
drawer; the predictive gesture on the chat and on the profile sheet,
committed and cancelled; "Back online" on the strip; landscape side by side
with the members panel. Not verified: the 1200dp members column (the shared
emulator's size must not be changed), the strip's offline and reconnecting
states (the emulator keeps its mobile data), haptics, and the unread
banner's jump (no unread backlog arrived while the app was closed).

Not there yet:

- The profile is a phone layout of the `Profile` fields, not the desktop's
  `ProfileCard`, which needs QtMultimedia. A video banner shows its first
  frame (the phone plays video only full screen). The profile board under
  it is the desktop's (`Yap.Ui` `BoardCore`, `BoardRack` and the widgets in
  `board/`). Your own has Edit board: `BoardEditPage` lists the widgets in
  board order (hold one to drag it, or use its arrows), opens a sheet for a
  widget's size and settings and a catalogue sheet to add one, previews the
  Rack as Me, a friend or anyone, and saves with Done through the same
  editor in the core as the desktop. The picker's and the options' rules are
  shared with the desktop (`BoardPickerCore`, `BoardOptionsCore`). Adding
  pictures to the photo strip or a Custom widget stays on the web. It rises
  as a page of the stack; it moves into the shared bottom sheet (drag to
  dismiss) when that lands.
- The rail has no unread-DM avatar keys under Home (the desktop's), no
  create-server tile and no shop row. Friends is the first row of Home's
  pane ("Settings and Friends").
- A voice channel's row joins its call and opens the call page ("Voice
  calls"). There is no landing between the two (the desktop's shows who is
  in the channel first); the tree's occupant rows show that.
- Side by side, the image viewer covers the chat column, not the window:
  it lives in the chat page.
- A message's swipe to reply and the pan share the chat: tried together, a
  leftward drag that starts on a message replies and the page stays, and a
  rightward one opens the drawer (the row's handler has no axis for it). A
  touch that jumps past both thresholds in one event was not tried.

<p>
<img src="docs/qt-nav-drawer.png" width="180" alt="Qt: the drawer with the chat's peek">
<img src="docs/qt-nav-dms.png" width="180" alt="Qt: Home's direct messages">
<img src="docs/qt-nav-members.png" width="180" alt="Qt: the members page">
<img src="docs/qt-nav-profile.png" width="180" alt="Qt: a profile">
</p>
<p>
<img src="docs/qt-nav-landscape.png" width="540" alt="Qt: drawer and chat side by side in landscape">
</p>

## Side by side (same emulator, same account, same channel)

Measured on the shared `Comet_API_35` emulator (x86_64, API 35, 60 Hz,
1080×2400) after a cold boot. The host had under 1 GB of RAM free, so the
emulator was partly paged out. Start times are therefore slow and noisy for
both apps alike; compare them with each other, not with a phone.
`#general` held 170 messages for the scroll test.

|                                    | Compose baseline                                                            | Qt Quick                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Cold start (`am start -W`, 3 runs) | 10.1 s, 5.1 s, 3.4 s                                                        | 11.7 s, 3.3 s, 4.8 s (first frame 5.1 s, 1.8 s, 1.4 s)                                  |
| Snapshot read (cached content)     | 222–280 ms                                                                  | 7–75 ms                                                                                 |
| Scrolling `#general` (24 flings)   | 751 frames; jank 6.4%; frame time p50 18 ms, p90 23 ms, p95 32 ms (gfxinfo) | about 1,460 frames; swap interval p50 16.6 ms, p95 18–19 ms; 8 frames over 34 ms (0.5%) |
| Memory after scrolling (PSS)       | 60 MB                                                                       | 148 MB (87 MB before opening the channel)                                               |
| APK, x86_64                        | 19.5 MB (12.6 MB gzipped), R8 off                                           | 57.1 MB                                                                                 |
| APK, arm64                         | core 8.7 MB (4.0 MB gzipped) plus Compose; about 12 MB gzipped              | **55.7 MB, 20.5 MB gzipped** (was 61.5 MB, 22.3 MB; "Size" below)                       |

The two scroll columns measure different things. gfxinfo times each
frame's work on the UI and render threads; Qt's column is the interval
between swaps on its render thread, which gfxinfo cannot see. Both say the
same thing: neither list drops frames in a steady fling. Qt holds vsync
with a few spikes when new rows are created.

<p>
<img src="docs/qt-signin.png" width="180" alt="Qt: sign-in">
<img src="docs/qt-servers.png" width="180" alt="Qt: rail and channel tree">
<img src="docs/qt-chat.png" width="180" alt="Qt: #general">
<img src="docs/qt-markdown.png" width="180" alt="Qt: Markdown, mentions and links">
</p>
<p>
<img src="docs/qt-keyboard-send.png" width="180" alt="Qt: keyboard and a sent message">
<img src="docs/qt-predictive-back.png" width="180" alt="Qt: predictive back in progress">
<img src="docs/qt-text-selection.png" width="180" alt="Qt: native text selection on a message">
<img src="docs/compose-servers.png" width="180" alt="Compose: channel list">
<img src="docs/compose-chat.png" width="180" alt="Compose: #general">
</p>
<p>
<img src="docs/qt-message-sheet.png" width="180" alt="Qt: the message sheet after a long press">
<img src="docs/qt-emoji-sheet.png" width="180" alt="Qt: the emoji sheet, searching">
<img src="docs/qt-swipe-reply.png" width="180" alt="Qt: swipe to reply, armed">
<img src="docs/qt-inline-edit.png" width="180" alt="Qt: editing a message in place">
<img src="docs/qt-text-scale.png" width="180" alt="Qt: the system text size at 1.3">
<img src="docs/qt-sheet-dark.png" width="180" alt="Qt: the message sheet, dark theme">
</p>

### What feels off

Qt Quick:

1. A grouped message shows no time: the desktop shows it in the gutter on
   hover, and the phone has no hover. The sheet's header names it.
2. The long press is a fixed 400 ms (Android's default), not the system's
   "Touch & hold delay" setting.
3. Copying says nothing by itself. Android 13 and later show their own
   clipboard chip; before that there is no confirmation (no toast host yet).
4. The text size is read when the app comes back to the front, not while
   it is open.
5. A sheet taller than 80 % of the window rests at 60 % and runs under the
   gesture bar there: its last row is reachable only after a pull up. (A
   sheet that fits, the message sheet included, rests at its full height.)
6. Swipe to reply takes leftward drags that start on a message. A pager or
   a drawer behind the chat gets the rightward ones and the header's.
7. The first cold start is slow (qmlcachegen compiles the QML to C++ but
   Qt's own libraries load as 15 shared objects); the second and later are
   comparable to Compose.

Compose baseline:

1. Hard-coded dark mode, and dark status-bar icons on the dark background.
2. Markdown shows as source: the core's `html` is Qt rich text, which
   Compose cannot draw without a new renderer.
3. Every row is re-implemented, so it drifts from the desktop's design
   (generic avatars, Material type, no Yap fonts or tokens).
4. Read-only: no composer.

## Size: what is in the APK, and what can go

arm64, release, shared Qt libraries from download.qt.io (`build.sh`,
signed by `sign.sh`), measured 2026-11-10 before the shared `yap-ui`
crate landed (with it, CI's arm64 APK is 57.9 MB, 21.2 MB gzipped; the
`qt-android` job prints the per-library list). Libraries are stored
uncompressed in the APK (page-aligned, loaded in place), so the APK is
about the sum of its parts; gzip -9 of the whole APK stands in for the
download size.

| Part                                                                                                   | Before  | After   |
| ------------------------------------------------------------------------------------------------------ | ------- | ------- |
| `libyapqt` (the core, the bridge, the QML compiled to C++, cxx-qt, AnimatedPicture)                    | 14.7 MB | 14.4 MB |
| Qt Gui, Quick, Core, Qml                                                                               | 27.7 MB | 27.7 MB |
| Qt QuickTemplates2, QuickControls2 (Basic), Network, QmlModels, Svg, OpenGL, QuickShapes, QuickEffects | 10.2 MB | 10.2 MB |
| Plugins: android platform, gif/jpeg/webp/svg (before: also the OpenSSL TLS backend and offscreen)      | 1.9 MB  | 1.5 MB  |
| QML plugin stubs (`libqml_*`)                                                                          | 0.1 MB  | 0.1 MB  |
| `libc++_shared`                                                                                        | 1.3 MB  | 1.3 MB  |
| `classes.dex` (Qt's Java, the shim, AndroidX)                                                          | 5.3 MB  | 0.3 MB  |
| **APK**                                                                                                | 61.5 MB | 55.7 MB |
| **APK, gzip -9**                                                                                       | 22.3 MB | 20.5 MB |

What made the difference:

- **R8** (`android/build.gradle`, Qt 6.11's template plus a release
  `minifyEnabled`/`shrinkResources`; `proguard-rules.pro` keeps
  `org.qtproject.qt.android.**` and `dev.yap.**`, which C++ reaches over
  JNI by name, and the AndroidX font and `FileProvider` calls Qt's platform
  plugin makes the same way): the dex was mostly Kotlin, kotlinx coroutines
  and AndroidX that `androidx.core` pulls in. 5.3 MB to 0.30 MB.
- **Two plugins dropped** (`qt_import_plugins(... EXCLUDE ...)`): the
  offscreen platform plugin and the OpenSSL TLS backend (Qt for Android
  ships no libssl, so it never loaded). 0.4 MB.
- **Identical code folding** for `libyapqt` (`-Wl,--icf=all`): 0.33 MB.
  `--icf=safe` folded nothing. `--gc-sections` was already on (the NDK's
  toolchain file), and Gradle strips the libraries it packages.

Modules used: Core, Gui, Network, Qml (QmlModels, QmlMeta, WorkerScript),
Quick, QuickControls2 with the Basic style, QuickTemplates2, QuickEffects
(MultiEffect for round avatars), QuickShapes, Svg, OpenGL.

Dropped already (`qt_import_plugins` in `CMakeLists.txt`): the QML
debugger and profiler services, the TIFF/ICO/ICNS/TGA/WBMP decoders, icon
engines, network information, offscreen, the OpenSSL backend. Not linked
at all: Multimedia, WebView, Widgets, Quick 3D, the other Controls styles,
SQL.

### Video and sound previews

Qt Multimedia is not in this build: on Android it is FFmpeg (libavcodec
alone is 12.4 MB per ABI; the module, its Quick plugin, the FFmpeg plugin and
libraries come to about 19 MB uncompressed for arm64-v8a, Qt 6.11.3's
`qt.qt6.6113.addons.qtmultimedia` package), and its video would still need
the scene graph's external textures. Android's own player does it instead,
in Java (`android/src/dev/yap/qtproto/media`, Media3 1.8 in
`android/build.gradle`), behind the `Player` singleton
(`cpp/videoplayer.h`):

- a tap on a video in the chat plays it in the app, in the chat's player
  sheet (`qml/MediaSheet.qml`, asked for through the `MediaLink`
  singleton): Media3's `PlayerView` and controls, on a `TextureView`, a GIF
  clip on repeat. The view is Android's, shown through Qt's foreign window
  (`QWindow::fromWinId`, QML's `WindowContainer`; `InAppPlayer`,
  `cpp/inappplayer.h`, and `media/InAppPlayers.java`), so it moves with the
  sheet, and back or a drag on the handle or the video itself
  (`media/SheetDragFrame.java`) closes the sheet and releases
  the player. Its full-screen key moves the same player to a view over the
  whole window, playing on with nothing loaded again, and back (or the key)
  moves it back to the sheet. In the chat a video is
  a poster: the card's, or the file's first frame from
  `MediaMetadataRetriever` reading through `media/PosterSource.java`, which
  has a deadline and a budget (`image://videoposter/<url>`, two grabs at a
  time, kept in memory only), so nothing in the list holds a decoder or a
  connection;
- a web embed's player (YouTube, Spotify, TikTok's own player, X,
  Instagram: the page the desktop's `WebPlayer` loads) plays in the same
  sheet in an `android.webkit.WebView`, framed as the desktop frames it
  (`rust/src/webembed.rs`): a page under `https://player.yapnative.local/`
  holds the player in an iframe with the web's sandbox, only for the
  desktop's player hosts (YouTube's embed refuses to play without an
  embedding page). The page never navigates; a tapped link opens outside
  the app. The player's own full screen covers the app until back. A page
  from another host, or a phone without a WebView, opens the link outside
  the app as before. Home or the screen off closes it. (Qt WebView on
  Android wraps this same WebView in the same kind of foreign window, with
  a module and a plugin more to ship);
- a TikTok post's sound (`InlineAudio`) plays on one shared player, released
  when it stops, ends, fails, scrolls away or the app leaves the front.

None of the players can send a header, so the API's private media goes to them
signed with a media cap (`rust/src/mediacap.rs`, the server's
`lib/media-capability.ts`): a grant from `POST /api/media/grant`, kept for
the session it was fetched under, signs each URL for one object and a few
hours. The session never goes in a URL. Signed proxy URLs (X, TikTok,
Instagram media) need nothing and play as they are.

Next savings, not measured yet:

- the desktop's bytecode-only QML (`patches/qt-build-utils`; desktop pass 5
  saved 2.8 MiB);
- a static Qt for Android with LTO. That needs Qt built from source for
  Android (hours, about 15 GB). Not attempted here, so static vs shared is
  open.

**Voice adds 14.4 MB** (arm64, release, measured 2026-11-11 with one
toolchain on main at `bf81ba6f` and on the voice branch): the APK goes
from 61.3 MB to 75.8 MB, and gzip -9 of it from 22.2 MB to 28.7 MB.
`libyapqt` grows from 19.1 MB to 33.2 MB (libwebrtc, with its codecs, and
the call), `classes.dex` from 0.93 MB to 1.32 MB (libwebrtc's Java side,
kept whole for JNI). Not tried yet: keeping only the JNI entry points the
audio device module and the codec factories use (the link keeps all 224,
and with them the Java API's native side), and a WebRTC built without the
video codecs an audio-only phone never runs.

## Gaps found

- **HTTPS for Qt's own network loads (done).** `Image` and
  `AnimatedPicture` load avatars, server icons, attachments and GIFs
  through Qt Network, whose HTTPS needs OpenSSL on Android, which Qt does
  not ship (`CMakeLists.txt` drops Qt's OpenSSL TLS plugin). The
  engine's `QQmlNetworkAccessManagerFactory` (yap-android's `cpp/rustnetwork.cpp`)
  answers every http(s) GET with a `QNetworkReply` fed by the core's
  rustls client (yap-android's `src/http.rs`, its own two-thread runtime, bodies
  capped at 32 MiB); `qrc:`, `file:` and image providers stay Qt's. The
  session goes only to the API's private media (`media_needs_auth`, the
  desktop's rule, from `ViewUpdate::MediaAuth` in the mobile `Platform`),
  and reqwest drops it on a redirect to another host. The disk cache (the
  app's cache folder, 256 MiB) is done in the manager, since
  `QNetworkDiskCache` only plugs into Qt's own HTTP backend: Qt's load
  rules (fresh copies served, stale ones revalidated with
  `If-None-Match`/`If-Modified-Since`), and with no network the last copy
  is shown. Private media and redirected answers are never cached on disk;
  a private GIF or WebP stays in memory for a minute (16 MB at most, only
  under the session that fetched it), so an animated attachment's player
  and the viewer get the bytes its still had instead of a second download.
  Open:
  the cache is not emptied on sign-out (only public pictures are in it),
  and the API's avatars answer `max-age=0` with an ETag it does not honour
  (`200`, not `304`), so each avatar is fetched again per launch.
- **Exit.** Qt's Android exit path tears down the engine while the core's
  threads run (it ends in a SIGABRT on a render helper thread). Call
  `yap_mobile_flush` on going to the background (done) and leave by moving
  the task back, never by quitting the engine or letting the system finish
  the activity (see "Navigation": Back at the root).
- **Memory.** 156 MB PSS after a long scroll on the emulator (2026-11-11;
  native heap 73 MB, from 96 MB), of which about 18 MB is the emulator's GL
  pipe (`QemuPipeStream`), which a phone does not have. heapprofd on the
  build before that pass (a cold start, `#general`, 24 flings) put the
  native heap at: message rows and the other delegates 24 MB (a message row
  costs roughly 270 KB), decoded pictures 14 MB, the brand fonts 6 MB. Since
  then the fonts are read from the mapped resource (Qt copied each file onto
  the heap), `DisplayName` builds its 20 animation objects only for a name
  style that moves, and pictures are decoded at the size they are drawn.
  The chat list no longer reuses rows (below): after 20 flings 119 MB PSS
  (native heap 55 MB) against 131 MB (66 MB) with reuse in the same build
  and session; the pool kept rows scrolled past, and their decoded
  pictures, alive until they were handed out again. Keeping a third of a
  screen of rows built past each edge of the chat list, not a whole one, is
  not kept: with reuse it saved 10 MB, without it nothing (134 MB in that
  session) and a fling builds more rows (183 against 129). Next: the shared
  delegate's hover handlers, tooltips and loaders, which a phone never
  opens, behind `Theme.hoverUi` (with a desktop comparison).
- **The chat list's end.** Builds of the 2026-11-11 pass hung (the GUI
  thread at 100%, the process past 1 GB) when the open channel was picked
  again in the drawer with a message of pictures at the top of the screen.
  The list rebuilt itself round after round, and each round built the row's
  pictures again; with a GIF player built with its row that was a decoder
  and a first frame a round (the likely source of the memory: nothing
  queued to the GUI thread or marked for deletion is released while it does
  not return to its event loop). The player is still built only once its
  row has stood for 400 ms at its final size: a row built ahead of the
  scroll and dropped costs no fetch, and the player is never resized
  (attachments are private, so not in the disk cache: each size it is drawn
  at is a download). Three things made the loop, and `ChatPage` now does
  none of them:
  - It called `positionViewAtEnd()` from the list's `contentHeight` and
    `count` signals. Those fire inside the list's refill, which does not
    nest: with the last row out of the cache buffer, the call released
    every built row and built none. The end is now followed once per turn
    of the event loop (`settle`, the desktop's `reflow`).
  - Rows were reused. A pooled row handed to another message keeps its old
    height until its columns lay out again, a pass after the list placed
    it: a row of pictures placed short at the top of the screen grew by
    hundreds of pixels, pushed the last rows out of the buffer, the list was
    rebuilt around its end, and the row came back from the pool short
    again. `reuseItems` is off for this list, as on the desktop; a new row
    has its height when it is placed.
  - A reset of the list (the open channel picked again) did not land it
    again. It does now (`onModelReset`), as on the desktop.

- **Read state on a phone.** The core reads "focused" as "the chat is on
  screen" (`Main.reading`), and the phone picks a conversation from the
  drawer, out of view, then slides it in. So: the open conversation picked
  again in the drawer only slides back to it (the desktop's reselect
  reloads it cold, already read, without its divider); the core decides "a
  channel left at its end opens there without a divider" with the focus it
  had when the channel was picked, not when its page answered
  (`State::in_view_since_open`), so a pick from the drawer always gets its
  "New" divider; opens the app makes itself (a notification, a profile's
  Message) say they were out of view (`Main.openUnseen`). The list reports
  where it landed even when nothing moves (a conversation shorter than the
  screen), and the mentions counted as seen at the end start at the oldest
  row that stood at the top during the visit, not at the last screenful.
- **Accessibility under sheets.** Qt Quick drops an item from the
  accessibility tree only when it is invisible, and Qt's Android bridge
  lists every child an interface has, so the page under a sheet (drawn
  under the scrim) stayed in TalkBack's reach. `cpp/a11y.h` installs the
  app's own accessibility interfaces (Qt Quick's, with the children
  filtered) through `QAccessible::installFactory`; no Qt rebuild, since the
  Android app uses Qt's stock packages. `A11y.modal: true` on a surface
  (BottomSheet, the account panel, the image viewer, the incoming call)
  leaves only it and its ancestors in the tree while it is up and moves
  TalkBack's focus into it; `A11y.hidden: true` drops a subtree (the drawer
  under the chat on a phone, the chat while the drawer or members cover
  it). Qt's bridge offers no long press, so a message row's double tap
  opens its sheet under TalkBack. Checked with TalkBack on an S22 (Android
  16): the drawer reads only the drawer, the message sheet wraps within
  itself, and its actions work.

## Licensing: owner decisions

These are open questions for the owner, written up here, not decided:

1. **GPL-3.0 and the App Store.** Yap's own crates are GPL-3.0-only. GPL
   code on Apple's store is widely considered incompatible with Apple's
   terms (VLC was removed in 2011). Every third-party crate in `deny.toml`
   is permissive or MPL-2.0, so the owner, who holds the copyright, can add
   an App Store exception or dual-license the mobile build. This applies to
   every option, including Compose/SwiftUI.
2. **Qt's LGPL-3 on iOS.** The LGPL requires that users can relink the app
   against a modified Qt. Three routes:
   - **dynamic Qt frameworks**: users swap the framework. Qt's official iOS
     packages are static, so this needs Qt built from source as frameworks,
     which is not a configuration Qt supports or tests;
   - **relinkable object files**: ship the static build plus the app's
     object files and a link script on request. This is the common LGPL
     answer for iOS, and it works with the store's signing because the
     user relinks for their own device;
   - **a commercial Qt licence** for the mobile apps, which removes both
     questions (a per-developer subscription).
3. **Qt on Android.** Shared Qt libraries under the LGPL are the plain case
   (the `.so` files are replaceable). Nothing to decide unless a static
   build is chosen for size, which brings back the relinking question.

## The prototypes

```
native/mobile/            Qt Quick app (dev.yap.app)
├── rust/                cxx-qt crate yap_mobile_qt: the mobile Platform
│   │                    (client.rs) and the com.yap.mobile module; links yap-ui
│   └── qml/             mobile shell, pager and pages; seams/ (Yap.Platform types)
├── vault/               crate yap-mobile-vault: the sealed session file, migration
├── cpp/                 main.cpp, native.* (the platform shim), push.cpp (the rest of the
│                        Android layer's C++ is yap-android's cpp/)
├── android/             manifest, NativeShim.java, push/ (calls, the FCM service), icon and
│                        splash, build.gradle (R8, Firebase); TokenVault, crash/ and the
│                        message push code are in ../android-common
├── build.sh             Qt + cxx-qt-cmake → APK (Android), AAB (both ABIs) or .app (iOS simulator)
├── bundle.sh            the per-ABI Gradle projects → one App Bundle (AAB)
├── check-16k.sh         16 KB page checks: ELF LOAD alignment, zipalign -c -P 16
├── fetch-qt.ps1         Qt 6.11.3 from download.qt.io, pinned by qt-sdk.lock.json
├── VERSION              the app version (x.y.z), read by CMake and CI
├── sign.sh              zipalign -P 16 + apksigner (v2/v3), or jarsigner (AAB); .sha256
├── smoke.sh             install, cold start, wait for the first frame
├── ci/                  the public CI debug keystore (not for release)
└── docs/                screenshots; PLAY.md (the Google Play steps left to the owner)
```

### The chat page: composer, attachments, image viewer

`MobileComposer.qml`, `UploadTray.qml` and `ImageViewerPage.qml`, on the
shared `Chat` API (no core changes). The composer's behaviour (reply,
drafts, mentions, typing pings, the send) is the shared `ComposerCore`, the
same as the desktop's `Composer.qml` uses; `MobileComposer.qml` is the
phone's layout, keyboard handling, emoji row, notices and media picker. The
upload tray stays per app: its rows come from the shared `UploadListModel`,
and only the layout (a sideways row of 72dp tiles here, wrapping 96 px tiles
on the desktop) differs.

- **Reply.** `ChatPage.startReply(messageId, author, text)` shows the reply
  bar (the author, the text on one line, Cancel) and opens the keyboard; the
  send carries `reply_to_id`. The long-press sheet and swipe to reply call it.
- **Mentions.** Typing `@sp` asks `Chat.queryMentions`; up to five members
  float above the composer and a tap puts `@username ` in. The keyboard's
  word in progress (preedit) counts, so suggestions follow Gboard's
  composing text, and it is committed before the insert.
- **Emoji.** A row of the recents (`Emoji.quick`) and common emoji as text,
  inserted at the caret; its last key opens the full picker (`PickerSheet`
  on its Emoji tab, `EmojiPane`). Server emoji need the desktop's
  placeholder handling.
- **GIFs and stickers.** The GIF key opens the same `PickerSheet` on its
  GIFs tab (`GifPane`, a touch layout over the shared `GifPickerCore`):
  search with term chips, the media tabs (GIFs, Stickers, Clips, Memes),
  the start screen (recent searches, Favorites, Trending, categories) and
  the results in two uneven columns. A tap sends the tile (as the reply
  when there is one) and closes the sheet; a long press stars it.
- **Attachments.** `+` opens the attach sheet (`AttachSheet`): Photos &
  videos (the photo picker, `Native.pickMedia`), Camera (the system camera
  writes into the app's cache through `CaptureProvider`, so the app asks
  for no camera permission; `Native.takePhoto`), Files (the documents UI on
  any type, several at once, `Native.pickFiles`), then GIFs and Stickers
  (`PickerSheet`). The web's and the desktop's `+` open their file dialog
  straight away; the phone splits it into its own pickers. Paste (the
  selection bar's Paste, which Qt sends as the Ctrl+V shortcut) with a
  picture or files on the clipboard attaches them (`Native.pasteFiles`);
  a text clipboard pastes as text. Qt's bar offers Paste only when the
  clipboard holds text; the shim's text view puts it back for a picture. Pictures, GIFs and stickers a keyboard
  inserts (Gboard, Samsung Keyboard: `commitContent`) attach too: Qt's
  `QtEditText` offers the keyboard no content types, so the shim swaps in
  a subclass (`org/qtproject/qt/android/YapEditText.java`, set up at the
  first frame) that offers images and videos while the composer's field
  has focus (`Native.setAcceptContent`) and copies what arrives. The tray
  shows each file's picture, progress and size; remove or cancel, mark
  sensitive, tap a failed tile to retry (its reason shows in the notice
  line), tap a finished picture to view it. Files over the limit stay as
  the core's too-big cards, drawn by the desktop's `TooBigCard` (Yappy's
  pose, the size and how far over the limit it is, Remove and Choose
  another; they are not copied: a sparse file of their size stands in).
  Sending works with text, pictures or both.
- **The rest.** Send is enabled by typed text (preedit included) or a
  finished upload; typing pings go at most every 3 s (the core sends every
  one it is asked to); the field grows to five lines; each channel keeps its
  unsent text and reply while the app runs (`ComposerDrafts`, cleared on
  sign-out).
- **Viewer.** A tap on a message's picture opens it full screen over the
  chat: pinch or double-tap to zoom, pan, swipe sideways between the
  message's pictures, swipe down or Back to close, a tap to show or hide the
  bar (close, `2 / 3`, the name, Save image, Share for the link). Save image
  downloads the picture into the cache and copies it into the gallery's
  Pictures/Yap through MediaStore (no permission from Android 10; Android 9
  asks for storage access, and opens the app's settings once it is refused
  for good).

Not done yet: video in the viewer;
sensitive pictures are not blurred in the viewer; on 13+ the photo picker
names files by their media id (`1000000302.jpg`), not the original name; the status bar icons stay dark over the viewer in the light
theme until the shim can switch them (`Native.lightBars`); picked copies stay
in the app cache until the next start.

<p>
<img src="docs/qt-mention.png" width="180" alt="Qt: @ suggestions above the composer">
<img src="docs/qt-reply.png" width="180" alt="Qt: replying to a message">
<img src="docs/qt-upload-tray.png" width="180" alt="Qt: two pictures in the upload tray">
<img src="docs/qt-image-viewer.png" width="180" alt="Qt: the image viewer">
</p>

### Push notifications

The server's push path is the Expo app's (`/api/push-tokens`,
`src/services/push.service.ts`): the app registers its FCM token with
`push_format: "native"` and `app_variant: "qt"`, and the server sends
data-only pushes (`ralph: "2"`, `kind: message | read`) that the app draws,
and a DM call's ring (`kind: call_ring | call_ring_stop`,
`src/services/call.service.ts`; "DM calls" below).

- **Token.** At each start the shim asks FCM for the token
  (`push/PushShim.java`) and hands it to the core (yap-android's `src/push.rs`,
  `Command::RegisterPush`), which registers it once the session's `me` is
  known, and again for each account signed in later (a failed try again at
  the next gateway Ready). A rotated token
  (`onNewToken`) registers the same way, or, with the app killed, straight
  from Java with the stored session. Sign-out unregisters first
  (`DELETE /api/push-tokens`; the session's revoke waits for it, at most
  3 s).
- **Text.** A message push carries ids only (FCM never sees the text or
  any name). The service fetches what it shows,
  `GET /api/notifications/:id/push` (the sender, the conversation, the
  first 180 characters), with the stored session, for at most 5 s; the
  text and the avatar together get at most 8 s, on a worker thread with a
  hard wait, since FCM hands pushes over one at a time and a ring may be
  queued behind. The server answers only the notification's recipient
  while they can still see the message, at the time of the fetch; its 404
  (`NOTIFICATION_NOT_FOUND`: deleted, left, blocked, read since, Do Not
  Disturb, muted or a lowered notification level) shows nothing. A 5xx or any other failure (offline, signed out,
  slow) shows "New message from Ada", with the names the last fetch gave
  (`PushStore`, cleared at sign-out), or "New message". After the
  fetches, right before posting, the conversation, the session and the
  shown messages are checked again, and only then are the names kept. The push also carries `senderName: "Yap"` and a generic
  `preview` ("New mention") for builds from before this change; this
  build ignores both. A ring fetches nothing first: it still carries the
  caller's name and avatar address.
- **Drawing** (`push/MessageNotifier.java`, a port of the Expo app's
  `MessageNotifier.kt`): one MessagingStyle notification per conversation,
  with the sender's avatar, the last eight messages and the brand accent,
  grouped under a summary, on the channels `dms`, `mentions` and `other`
  (the Expo app's ids). Each conversation gets a long-lived shortcut, so it
  is listed under Android 11+'s Conversations. A read push (`kind: read`,
  read on another device) takes the conversation's notification down.
- **Actions.** Reply (RemoteInput, an answer to the newest message) and Mark
  as read. With the app running they go into the core as the desktop's
  toast actions (`Command::ToastReply` only with the app in front,
  `ToastMarkRead`); otherwise the receiver calls the API, and a failed
  reply shows as "Not sent: ...", with the sealed session file the core
  keeps, opened with the same Keystore key ("The session token" below;
  its folder and the API's origin are handed over at each start,
  `PushStore`).
- **Tap.** The notification opens the app at its conversation: the intent
  carries the channel, server and (a DM's) person ids. `YapActivity` (Qt's
  activity) hands each fresh start's and `onNewIntent`'s tap to the shim,
  which keeps it until Qt is up (a task relaunched from Recents gets the tap
  before `main()` runs); a restored or from-Recents start's old intent is
  ignored. `Native.openRequested` / `takeOpenRequest()` give it to
  `Main.qml`, which calls `Nav.openChannel` (the core's `OpenChannel`,
  switching servers first; a DM the list does not have yet, as on a launch
  from the cache, opens when the list answers) once signed in, and slides
  the chat in.
- **In front.** `Native.activeConversation` is the conversation being read
  (`Main.qml` binds it to `Nav.activeChannelId` while the chat is on screen
  and the app is active): its pushes are not shown and its notification is
  taken down.
- **Permission.** `POST_NOTIFICATIONS` (API 33+) is asked for once, when
  the first conversation opens. `Native.notificationsEnabled` (read again
  whenever the app returns) and `Native.requestNotifications()` (the dialog
  while it can still show, else the app's notification settings) are for
  Settings.
- **Background.** `Session.setVisible(false)` also sends
  `Command::Suspend(true)`: a minute into the background the gateway
  closes (a call or a session still booting puts it off by another minute),
  and it reconnects (a Ready that refetches what is on screen) as soon as
  the app is back. The desktop never suspends.

Firebase is set up without the google-services Gradle plugin:
`android/build.gradle` reads the `google-services.json` that
`YAP_GOOGLE_SERVICES_JSON` names, takes the client for the application id,
and writes the string resources the plugin would (`google_app_id`,
`google_api_key`, `gcm_defaultSenderId`, `project_id`), from which
FirebaseInitProvider starts Firebase. The file holds API keys and stays out
of the repository; the release workflow decodes the
`QT_GOOGLE_SERVICES_JSON_BASE64` secret into the build folder. Without it
the APK builds and runs, with no pushes. Only `dev.yap.app` is registered in
the Firebase project the server's `FCM_SERVICE_ACCOUNT` sends from: CI's
`dev.yap.app.ci` builds have no Firebase configuration and no pushes
("Build and run the Qt app"); pushes are tested with local and release
builds.

### The session token

The core keeps the session token in `session.sealed` in the app's data
folder, sealed with AES-256-GCM under a key in the Android Keystore
(`vault`, the `yap-mobile-vault` crate: the file, its migration and
failures; `android-common/src/dev/yap/qtproto/TokenVault.java`: the key,
seal and open; yap-android's `cpp/keystore.cpp`: the JNI call from the
core's blocking thread).
The push code opens the same file with the same key for a Reply with the
app killed (`PushStore` → `TokenVault.readToken`); it never writes it. Each
write goes to a temporary file that is synced and renamed over the old one,
so a reader sees one whole version. The desktop is unchanged (its
`Keyring`).

- **The key.** Made on the device at the first seal, a sign-in or a
  migration (alias
  `yap.session.v1`), never exportable, the Keystore choosing every IV. It
  needs no user authentication and no unlocked device: a notification's
  Reply sends with the app killed and the phone locked. It works whenever
  the app's own files can be read (after the first unlock since boot).
- **What it protects against.** A copy of the app's files leaving the device
  (a backup tool, a rooted phone's file copy, a forensic image) does not
  give the token away without this device's key; cloud backup and
  device-to-device transfer leave the files out anyway. It does not stop
  code running as the app (or as root) on the device, which can ask the
  Keystore to open the file as the app does.
- **Migration.** Earlier builds kept the token in plain text
  (`session.token`). The first start of this build seals it into
  `session.sealed`, then deletes the plain file (also when sealing fails:
  that run stays signed in, the next one asks to sign in). Until that start,
  a Reply with the app killed reads the plain file.
- **Failures sign out.** A sealed file that can never open (no key,
  another key, a key the Keystore invalidated, the file damaged) is deleted
  with its key, and the app shows the sign-in page; the next sign-in makes
  a new key. A Keystore that cannot be asked (any other exception; tried
  twice) signs out for that run only and keeps the file for the next
  start. A seal
  that fails gets a new key and one more try; if that fails too, nothing is
  kept (an older sealed token is deleted). Sign-out deletes the sealed and
  any plain file. Logs (`[session]` from the core, `yap-vault` from Java)
  name the step and the exception class, never the token.

### Settings and Friends

Both are pages of the stack (they slide in from the right), built on the
desktop's objects with phone list layouts:

- **Settings** (the account panel's Settings key): a hub (`SettingsPage`)
  grouped as the web's settings are (You, Calls, App), each category its
  own stacked page on `SettingsFrame` with numbered sections under 2px ink
  rules (the desktop's rule cards). Your card on top opens _Profile_; the
  search field matches a setting's name or a few keywords and opens its
  page. Back and Android's back step out one page at a time. The pages:
  _Profile_, _Account_ (username, Sign out, Delete account), _Privacy &
  safety_, _Devices_, _Yap Loud_, _Voice & video_ (below), _Soundboard_, _Appearance_ (theme and
  text size), _Notifications_ and _About_.
  _Status_ (Profile): Online, Idle, Do not disturb, Invisible and the custom status
  line (`Session.setStatus`). _Appearance_: the core's seven themes as
  thumbnails (`Settings.chooseTheme`, kept in this device's
  `appearance.json`; "Use on all my devices" is `Settings.changeThemeSync`).
  A phone starts on Match system: `yap_mobile_init` seeds `system` before
  the core reads the file (the core's default is the desktop's `dark`), and
  `Main.qml` maps `system` to the light or dark mode, live. _Text size_: a
  factor (0.85, 1, 1.15, 1.3) over the system's font scale, kept in the
  app's QSettings (`Prefs.textFactor`); `Main.qml` binds
  `Theme.textScale` to `clamp(Native.fontScale * factor, 0.85, 2)`, and the
  section's sample is a message row at that size. _Notifications_: the
  switch shows `Native.notificationsEnabled`; while off, a tap is
  `Native.requestNotifications()` (Android's dialog while it still shows,
  else the app's notification settings); once on, only Android's settings
  turn them off, so the tap does nothing. Its Custom sounds section is the
  desktop's (yap-ui `CustomSounds` and `CustomSoundsCore`): a file picked
  through `Native.pickAudio` is copied into `custom-sounds/` in the app's
  folder and plays instead of that UI sound while Use custom sounds is on;
  the incoming ring (Android's ringtone) and the stream watcher sounds,
  which the phone never plays, have no row. _Devices_: the account's
  sessions (`Settings.loadSessions`); another device signs out after a
  confirm (`Extras.revokeSession`). The server lists only the current
  session today (`GET /api/sessions` returns it alone, with `activity:
null`), so the row reads "Desktop · Desktop client", the client's
  fallback title, on a phone too, and other devices never show. _About_: the APK's version name, the
  licence and the privacy policy. _Sign out_ asks first, in place.
- **Friends** (the first row of Home's pane, with the incoming count): the
  desktop's `Friends` object behind four tabs (Online, All, Pending,
  Blocked; the page opens on Pending while requests wait) and Add friend by
  username. A friend's row opens the DM; anyone else's opens the profile.
  Requests carry Accept and Ignore or Cancel, a friend's more key opens
  Profile, Remove and Block in the row, a blocked row has Unblock. Remove,
  Ignore, Cancel and Block confirm in place (`InlineConfirm`, the desktop's
  ConfirmStrip at phone size), where the request's progress and any
  failure show; `ConfirmSheet` closes before the request answers.

`SettingSwitch` and `TabRule` moved from the desktop's components into
`Yap.Ui` for these pages; the desktop uses the same files.

Verified on the emulator against the test accounts: Do not disturb and a
custom status set on the phone and read back as the peer from
`/api/friends`; themes switched live (Midnight, back to Match system) and
the choice and the Larger factor kept across a force-stop; a request from
the peer arriving on Pending, accepted on the phone (the peer's list showed
the friendship), removed after the confirm, then a request sent from the
phone's Add friend and accepted by the peer arriving live; Message opening
the DM; Block from a friend's row (the account's list showed the block)
and Unblock from the Blocked tab; Sign out returning to sign-in and a new
device code signing in again; Larger scaling the chat's names, messages
and times to 1.3 (the system at 1.0), and the status bar's icons turning
light on Midnight under a light system; Notifications off on a fresh
install, Allow in Android's dialog turning it on, and after a revoke and a
second refusal the tap opening the app's notification settings, where
turning them on showed on return. Not verified: signing out another device
(the server lists one session), and the licence links opening a browser.

<p>
<img src="docs/qt-settings.png" width="180" alt="Qt: Settings, account and status">
<img src="docs/qt-settings-theme.png" width="180" alt="Qt: Settings in Midnight, the theme thumbnails">
<img src="docs/qt-settings-larger.png" width="180" alt="Qt: the chat at the Larger text size">
<img src="docs/qt-settings-notifications.png" width="180" alt="Qt: Settings, notifications on">
<img src="docs/qt-friends-pending.png" width="180" alt="Qt: Friends, an incoming request">
<img src="docs/qt-friends-actions.png" width="180" alt="Qt: Friends, a friend's actions">
</p>

### Message search

The search key in the drawer's title bar (a server with a channel open) and
in the chat header opens `SearchPage`, a page of the stack: the server's
messages, or the open DM's. It is the desktop's search panel at phone
size on the same parts: the store owns the rules (`Search.state`, the
filters, suggestions, recents, sort and paging), `SearchCore` in `Yap.Ui`
parses it into rows for both apps, and the rows (`SearchOption`,
`SearchResult`, `SearchChip` and the rest) moved from the desktop's panel
into `Yap.Ui`; on touch an option is 44 high and a sort key answers 48
high. The field sits in a floating bar with the back key; `from:`,
`mentions:`, `in:`, `has:`, `before:`, `after:`, `during:` and `pinned:`
turn into chips as on the desktop, Backspace at the start takes the last
one, and the keyboard's Search key searches (or picks the lit
suggestion). A result closes the page and opens its channel on the
message (`Chat.jumpToMessage`; the chat slides in once that channel is the
open one, highlighted as on the desktop). The search stays open for the
next visit after a result, so the key brings the same query back; Back
closes it.

### Pins and threads

The chat header has a pin key (every conversation) and a threads key (a
server channel). The pin key opens `PinsPage`: the conversation's pinned
messages, newest first, on the desktop pins panel's `PinsModel` (in
`Yap.Ui`, which loads the core's `PinnedMessageModel` and follows the open
channel). A tap on a pin closes the page and shows the message in the
chat (`Chat.jumpToMessage`, highlighted as after a search). The lit pin key
on a row unpins it after a confirmation. The threads key opens
`ThreadsPage`: the channel's threads by latest reply (`Panels.listThreads`,
loaded again each time the page shows). A tap opens the thread page, and
Back returns to the list. The message sheet offers Pin message or Unpin
message (`MessageActionModel`) to someone with Manage messages, Manage
channels or Manage server, or to either person in a DM. A DM closed by a
block offers neither: the server refuses pins there.

### Invites and links

Handing out an invite, and opening one, as the Expo app does
(`features/servers/ServerSheet.tsx`, `app/invite/[code].tsx`), on the
core's invites:

- **Making a link.** A tap on the server's name over the tree opens its
  menu (`ServerSheet`); a long press on a channel's row opens the
  channel's. Invite people makes a link that lasts a week with no use
  limit (Admin's quick invite on the open server); a channel's Invite to
  channel makes its 7-day link that lands in the channel (Extras' channel
  invite). The link goes to the system share sheet, headed "Invite people
  to `<server>`"; one that could not be made says why under its row. The
  rows show only with the server's Create invite permission. The menus
  also carry Mark as read, and a channel's Copy link.
- **Opening one.** The manifest takes the web's links,
  `https://<web host>/invite/<code>` and `/chat/…`, the paths the Expo app
  takes, and `yap://invite/<code>` and `yap://chat/…`, the core's own (one
  activity, `LinkActivity`, with no window: it hands the link to the app's
  activity in the app's own task, so a link from a browser never starts a
  second Qt activity in the browser's task). `LinkShim` holds a cold
  start's link until Qt is up; `Native.takeLinkRequest` gives it to
  `Main.qml` once signed in, which hands it to `Invites.openLink`. An
  invite opens `InviteLandingPage` over the pager: the server's tile,
  who invited, its name and member count, then No thanks and Accept
  invite, or Open `<server>` for a server you are in, and the expired,
  missing and failed states. A joined server opens on its tree after
  1.5 s. A chat link opens the channel and slides the chat in.
- **Verified links.** The https filter is `autoVerify`: the web's
  `/.well-known/assetlinks.json` (`src/server/assetlinks.ts`) lists
  `dev.yap.app` with the release key's SHA-256, so on Android 12 and
  later the release build opens web links without asking. A build signed
  with another key, or under another application id (a side-by-side test
  build), is not verified: its web links open in the browser until the
  user turns on "Open supported links" for it. `yap://` links open the
  app directly. The web's `/share/<token>` pages (a shared message's
  public snapshot) are not taken: the app has no view for them.
- **Sharing into Yap.** Another app's Share (`ACTION_SEND` and
  `ACTION_SEND_MULTIPLE`, any type: pictures, videos, files, and text
  such as a link from the browser) lands on `ShareActivity`, which hands
  the intent, with its read grant, to the app's activity in the app's own
  task, as `LinkActivity` does a link. `ShareShim` keeps the latest share
  (its items still the sender's `content://` URIs, at most ten, the text
  at most 4000 characters, the server's longest message) until Qt is up;
  `Native.takeShareRequest` gives `Main.qml` its text and file count once
  signed in (signed out, it waits for the sign-in). `SharePickerPage` then
  asks where it goes: the open conversation and the switcher's recents
  first (`CommandMenu`, the desktop's Ctrl+K rows), then every DM and the
  open server's text channels, ranked as the switcher ranks them while
  typing. A pick opens that conversation and copies the files into the
  cache as the composer's picker does (`NativeShim.copyShared`: only
  other apps' `content://` items, never a `file://` path or one of the
  app's own providers; over the account's limit a sized stand-in, the
  tray's too-big card); they go to its tray and the text after its draft,
  with the keyboard up. The server strips the uploads' metadata as it
  does every upload's. Back from the picker drops the share.

Shared with the desktop (`Yap.Ui`): `InviteLandingState` (the landing's
states, their copy and the redirect after a join; the desktop's
`InviteLanding` draws the same object) and `InviteMaker` (making a server
or channel link and its answer; the desktop's Invite people dialog uses
it), and `Invites.linkChannel`, the channel a link opens.

Verified on the S22 (Android 16) against the test accounts, with the web
host approved for the test build in its link settings: Invite people and
Invite to channel handing a link to the share sheet; an invite to a server
the account is in, opened with the app running and from killed, landing on
the preview, then "You're already a member" and Open landing on its tree;
an invite to a server it is not in, by `yap://` with the app running and
by the web link from killed, joining (the API listed the account as a
member) and opening the server after 1.5 s; a chat link switching servers
and sliding the chat in. Not verified: a link from a browser or another
app (only `adb shell am start`), and the error, expired and missing
states.

### Voice calls

A voice channel's row in the drawer joins it. The call is the desktop's:
`yap-voice` (the call state machine, the room and voice sockets, the SFU
client, libwebrtc media) behind the phone's `Realtime::spawn_voice`,
through the store driver both apps now run (`yap_voice::call`, "Core
refactors"). Android only: the iOS build stays a compile and link check
without libwebrtc. What is the phone's own:

- **Media.** LiveKit's prebuilt WebRTC for Android (`webrtc-sys` 0.3.52 and
  `libwebrtc` 0.3.55, the desktop's pins, with the desktop's patches:
  `rust/Cargo.toml` patches in the copies `patches/vendor.ps1` makes,
  which `build.sh` runs; the Media Foundation and D3D11 patches in them
  build only for Windows). Audio goes through libwebrtc's own Android
  device module, `AudioRecord` on the `VOICE_COMMUNICATION` source and
  `AudioTrack`. That is the path the desktop keeps behind
  `YAP_ADM_AUDIO=1`, so the phone has no RNNoise and no per-person panning
  (spatial audio is heard flat), and one mixed playout. Mic processing:
  echo cancellation, noise suppression and gain control are on by default
  (the desktop's Standard profile). For each one libwebrtc uses the
  platform's effect when Android reports it (`AcousticEchoCanceler`,
  `NoiseSuppressor`) and its own software APM otherwise; the high-pass
  filter is always WebRTC's. The resolved state is logged on each
  call's first stats tick and whenever it changes:
  `[voice] apm yes aec=sw(...) ns=sw(...) agc=sw(...) hpf=sw(...)`
  (`sw` WebRTC's APM, `hw` the platform's effect, `off`). On the S22 Ultra
  Android reports no effects, so all four run in software, on top of the
  echo and noise reduction Samsung's audio HAL applies to every
  `VOICE_COMMUNICATION` recording (logcat `SetECNSForVoip`), which apps
  cannot turn off from this source. The switches are the desktop's and are
  kept in the same per-user voice settings file:
  `Settings.voiceSettings()`, `Settings.setVoiceSwitch(key, on)` and
  `Settings.setVoiceProfile(profile)` (keys `noiseSuppression`,
  `echoCancellation`, `highFidelity`; profiles `standard`, `studio`,
  `custom`; the phone adds `autoGainControl` and `autoSensitivity`),
  applied to the call at once. Settings > Voice & video
  (`SettingsVoicePage`) shows them, enabled under Custom only as on the
  desktop, with the rest of the page's settings from
  `Settings.setVoiceValue(key, value)` in the same file: `sensitivity`
  (the speaking threshold, over a level meter: the call's mic level while
  a call runs, `Settings.callMicLevel()`, else a mic test that opens the
  mic on its own, `Native.micTest`, `MicTest.java`), `outputDeviceId`
  (`default`, `speaker`, `earpiece`: Main.qml routes each call there as
  it starts; the mic follows the route), `videoDeviceId` (`default`, the
  front camera, or `back`: the camera a call starts on,
  `Native.setCameraFacing`) and `dataSaver` (the camera's 360p layer
  always, `camera.rs`). The soundboard's clips and
  Listen Together's stream play through `yap-audio` on the app's speaker
  (`yap-speaker`, AAudio) as call audio. Video: remote cameras and shares,
  the phone's own camera and its screen share (MediaProjection after
  Android's consent, with other apps' sound when asked), each described in
  its module (`rust/src/video.rs`, `camera.rs`, `screen.rs`).
- **Start-up.** libwebrtc needs the process's `JavaVM`, the application
  context and its Java side (`livekit.org.webrtc.*`, in the prebuilt's
  `libwebrtc.jar`). `VoiceShim.install` calls its `nativeInit` at start,
  which hands both to `yap_voice::android::init`; it has to come from a
  thread Java called into, because libwebrtc looks its classes up with
  `FindClass` there. `yap-voice`'s build script writes what the packaging
  needs into the folder `YAP_WEBRTC_EXPORT_DIR` names (CMake sets it): the
  jar, which CMake copies to where Gradle picks up jars, and
  `webrtc_jni.rsp`, a linker response file with `--undefined` for each of
  the 224 `Java_livekit_org_webrtc_*` entry points. Java binds to those by
  name in `libyapqt`, and nothing native refers to them, so the link would
  drop them (webrtc-sys asks for the same with `cargo:rustc-link-arg`,
  which does not reach a staticlib linked by CMake). R8 keeps
  `livekit.org.**` (the classes and jni_zero's glue under it).
- **Permission.** `RECORD_AUDIO`, asked at the first join
  (`Native.requestMicrophone`). Refused, a sheet says what it is for and
  opens the app's page in the system settings (after a second refusal
  Android no longer shows its dialog).
- **Background.** Android keeps a backgrounded app's mic only behind a
  foreground service of type microphone. `VoiceService` is that, with the
  ongoing notification: the channel, how long the call has run, Mute or
  Unmute and Leave. It holds no call state, and neither direction goes
  through Qt's thread: the core tells the shim from its own thread that a
  call's task started or that the last one ended
  (`yap_mobile_call_active`; the service stops 1.2 s after, so a call the
  room restarts or moves keeps it), and the notification's actions go from
  the shim straight to the core's command channel. The service starts only with the permission and from the
  foreground (a join is a tap), which Android 14 requires of a microphone
  service. Swiping the task away ends the call: Qt ends the process when
  its activity is destroyed, so the service's `onTaskRemoved` and the
  activity's `onDestroy` first tell the room we left (the desktop's
  disconnect beacon, up to 800 ms on the main thread). The gateway stays up
  under a call (the core's background suspend skips it). A call the process
  died in without that is reported as left at the next sign-in (the
  desktop's stale beacon).
- **Qt in the background.** Qt for Android stops its event loops while the
  app is suspended unless the activity's `android.app.background_running`
  is `true` (`QtLoader` turns it into `QT_BLOCK_EVENT_LOOPS_WHEN_SUSPENDED`
  at start, so it cannot be switched on for a call only). The core's view
  updates wait for the Qt thread in one list (yap-ui's `Session::start`),
  and a call keeps them coming: the roster and the tree change with every
  talk LED. Measured on the emulator over a call left in the background
  with the screen off for 10 minutes, the peer's tone toggling its LED:
  11,370 updates queued, the app's PSS up 8.8 MB (148.9 to 157.8 MB), and
  1.06 s on the Qt thread applying them on return. The manifest now sets
  it. The same 10 minutes then queue nothing (no drain reached the 500
  updates from which the bridge logs a backlog) and return without the
  stall; PSS went from 149.7 to 151.3 MB; nothing is drawn meanwhile (the
  window is not exposed; no frame was swapped). `Main.qml` holds
  `Theme.reducedMotion` while the app is suspended, so a talk LED's fade
  does not tick the animation timer for frames nobody draws. The process
  used 259 s of CPU over those 10 minutes against 247 s with the loops
  stopped (the emulator's software audio is most of both; 267 s before the
  motion hold). With no call, 90 s after going to the background, it used
  0.06 s in a minute.
- **Audio session.** `CallAudio`, for as long as the service: the
  communication mode, transient audio focus, and the route. An
  interruption deafens the call through the core and its end undeafens it,
  unless the user changed it meanwhile; a call that ends interrupted takes
  the deafen back, so the next one does not start with it. Interrupted is a
  transient focus loss (a phone call, an alarm, the assistant) or, on
  Android 12+, the telephony audio mode, which still tells when focus no
  longer does. A focus loss for good (music started) leaves the call
  alone; one that follows a transient loss, or a request refused at the
  start, asks again every 2 s until the phone is free.
  Routes are the speaker, the earpiece, a wired headset and a Bluetooth
  one: `AudioManager.setCommunicationDevice` on Android 12+, the
  speakerphone switch and Bluetooth SCO before. Automatic is Bluetooth,
  then a wired headset, then the speaker; a headset that arrives takes the
  call, and a pick holds while its device is there. The earpiece holds the
  proximity sensor's screen lock. `BLUETOOTH_CONNECT` is not asked for:
  these APIs route to a paired headset without it.
- **UI.** `CallPage`, a page of the stack: the channel, the call's state as
  an LED word with the link quality and round trip beside it, everyone in
  the call as rows on `VoiceRosterModel` (the square avatar with the 2px
  talk ring, the name, mute and deafen glyphs, the talk LED), a line when
  audio stopped flowing one way or the call failed, and the dock: mic,
  deafen, the route (a sheet of `Native.audioRoutes`) and Leave. Back
  leaves the page, not the call. The account plate at the drawer's foot
  (`AccountPlate`) carries the call's segment while a call is up: the state,
  the clock and the channel (`CallStatusLine`), a tap opens the page; mic and
  deafen sit on the plate's account row, as on the desktop's. The chat header
  has no call label and the drawer's title no connection LED: the way back to
  the page is the plate (the drawer is always docked side by side), the
  call's voice row, and a DM call's strip. While no video is up and nobody
  else is in the call, a line after the one row says so; it sits in the
  roster's footer, so it never lies over a feed. A staged tile is no taller
  than the list is high (a landscape phone sees it whole). The tree's voice rows are the
  desktop's (`TreeRow`), with the occupants and their LEDs. Mute, deafen
  and the route tick (`Native.haptic`).

Verified on the emulator (API 35, x86_64) as Native Spike in Native Spike
Lab's General, against a headless Chromium as Spike Peer on the web client
with a fake microphone (a tone):

- the system's microphone dialog at the first join, the sheet after Don't
  allow, and the join after While using the app;
- both in each other's roster; audio both ways by the numbers: the phone's
  log showed the peer's track arriving and decoding (`in[1]` bytes rising,
  level up to 1.0) and its own leaving (`out[0]` bytes rising), and the
  peer's `inbound-rtp` for the phone's track rose alongside. The
  emulator's microphone is silent (level 0), so nobody heard the phone, and
  nothing was listened to by ear;
- the peer's talk ring and LED following its tone on the call page and in
  the tree. The emulator drew 9 frames a second (the host was building),
  and the 60 and 220 ms fades visibly trailed the state at that rate;
- mute and deafen from the dock reaching the peer's view of the room
  (`self_mute`, `self_deaf`), the phone's `out[0]` standing still while
  muted and its inbound level at 0 while deafened;
- Home, then the screen off for 89 s (past the 60 s suspend grace): the
  service in the foreground with type microphone, the notification up, and
  both byte counts still rising;
- Mute from the notification with the app in the background (the peer saw
  it, the notification turned to Muted and Unmute), then Leave from it:
  the call left, the peer's list dropped the phone, the service and the
  notification went;
- joining again straight away (no close code 4010), and Leave from the
  dock;
- an incoming phone call from the emulator's console (`gsm call`): while it
  rang (telecom held transient focus and the mode was the ringtone's) the
  peer saw the phone deafened and muted, and after `gsm cancel` neither,
  with the inbound level back;
- the task removed during a call (`am stack remove`, what a swipe in
  Recents does; adb's swipe did not move the card): the beacon went out,
  the peer's list dropped the phone within 3 s, and the process ended with
  no service or notification left. Before the service stopped itself here,
  Android 15 started the process again for it and kept the notification
  up.

Not verified: any route but the speaker (the emulator lists one, so the
route key stays off), Bluetooth and the earpiece's proximity lock; a phone
call answered and held, or one that arrives after another app took focus
for good; a restart or move of a call while in the background; a leave
and a join within the service's 1.2 s; Android before 15; a real device
(arm64 was built before the last Java and QML fixes and not run); a
second phone participant; a call in the background for longer than 10
minutes.

<p>
<img src="docs/qt-call.png" width="180" alt="Qt: the call page, the peer speaking">
<img src="docs/qt-call-drawer.png" width="180" alt="Qt: the drawer in a call, the occupants and the call bar">
</p>

### DM calls

A DM's call is the desktop's: the core's `Calls` (yap-ui `calls.rs`,
yap-core `store/calls.rs`: ring, accept, decline, cancel, join, hang up),
read through Yap.Ui's `DmCallModel`, which the desktop's call area, header
key and incoming card now read too. The call itself is the voice call above
(`CallPage`, the service, the audio session). What is the phone's own:

- **Start.** A DM's header has the call key (`Start voice call`, or `Join
call` while its call has someone in it). Starting asks first (`Call
Ana?`, a sheet; it says so when it leaves a voice channel's call), then
  the microphone, then rings and opens the call page: their avatar with the
  ringing ring and Cancel until they answer; answered, the page is the
  call's, under their name. Leave hangs up (`Calls.leave`). A ring refused
  before it rang says why (`Ana is in another call`, `Ana can't take calls
right now`).
- **The DM's strip.** Under the chat's header while the DM's call rings or
  has someone in it (`DmCallStrip`): who, what the call is doing, and its
  keys: Cancel while ours rings, Decline and Answer while it rings for us,
  Join while it goes on without us, Leave once in it (a tap then opens the
  call page).
- **The ring.** One ring per call id, whichever way it came
  (`push/IncomingCalls.java`, a port of the Expo app's `IncomingCalls.kt`
  without Telecom): the gateway's `CALL_RING` through the core (`Main.qml`
  hands the core's ring to the shim, `Native.ringIncoming`), or a
  `call_ring` push with the app in the background (the gateway closes a
  minute in) or killed. In front (the app visible, the phone unlocked) it
  plays the ringtone and vibrates as the ringer mode allows, and
  `IncomingCallSheet` covers the app: the caller, Decline and Answer; Back
  declines. Otherwise it posts the incoming CallStyle notification
  (`push/CallNotifier.java`, channel `incoming_calls`, the ringtone looping
  from the channel so silent mode and Do Not Disturb apply) with a
  full-screen intent that opens the app over the lock screen on the same
  sheet; Android shows a heads-up instead while the phone is in use, or
  when full-screen notifications are not allowed (Android 14+ asks the
  user). The sheet also shows a ring only the shim has (the app started
  from its push), from `Native.incomingCall`.
- **Answer and Decline outside the app.** The notification's Answer opens
  the app (an activity intent: Android 12+ refuses activity starts from a
  notification's broadcast) and tells the server at once (`POST
/api/calls/:id/accept`, with the sealed session, as a Reply does), so the
  caller stops ringing while Qt starts. Only when the server takes the
  answer does `Main.qml` open the DM and join its call once signed in
  (`Native.callAnswered`, `takeAnsweredCall`); a refusal (the caller hung
  up as it was answered) joins nothing and shows a toast. The in-app sheet
  answers a ring the core never saw the same way. The join waits for the
  DM to open and for the core to show its call, for a minute at most, and
  is dropped when another conversation opens or the account signs out.
  Decline (`push/CallActionReceiver.java`) posts `decline` with the app
  killed. The app shows over the lock screen for a ring and for a call
  answered there, until it ends.
- **Stops.** The core's ring stop and a `call_ring_stop` push take the
  ring, notification and sheet down. A missed ring (timeout, the caller
  hung up) that did not ring in the app leaves a "Missed call" notification
  (channel `missed_calls`) that opens the DM.

The activity's ring and Answer actions act only on the ring the process
holds (the activity is exported, so another app could send them). An
Answer for a ring a killed process posted acts only while that ring's
notification is up: it takes the notification down and joins only if the
server accepts.

Verified on a Galaxy S22 Ultra (Android 16) as Native Spike, side by side
as `dev.yap.app.dmcalls`, against a headless browser as Spike Peer sending
silence: a call from the DM's key answered by the peer, audio both ways by
the byte counts, and hung up from the phone; a call from the peer answered
and declined on the in-app sheet (the DM's record reads "You declined a
call"); with the app in the background past the gateway's minute (the ring
came by push: the gateway reconnected only after Answer) and with its
process killed, the heads-up notification, Answer from it (the app opened
on the call page and joined within about 2 s) and Decline from it (the
server recorded `declined`); with the screen off, the full-screen intent
woke the phone into the sheet over the lock screen, Answer joined, and
the lock screen came back after hanging up; a ring the caller gave up on
left "Missed call". Not verified on the device: cancelling our own ring,
the call page's "busy" and "unavailable" lines, the fixes after review (a
stop or Decline reaching a process that no longer holds the ring, an
answer during sign-in, a refused microphone while answering), and the
emulator.

Not done: a ringback tone for the caller (the core's ring sounds are not
played on the phone), Telecom (headsets, cars and watches answering),
answering with video, a ring while already in another call (the server's
busy auto-decline applies on the gateway only), and a ring that started in
front moving to the notification when the app goes to the background (it
keeps ringing in the app until answered there or it stops).

Next: remote video and shares on the call page (the desktop's
`VideoOutput` seam takes I420 frames; the phone needs a surface for them),
the camera, the in-call bar over the chat, a
landing that shows who is in a channel before joining, the phone's own
audio path (RNNoise, panning, the soundboard), and iOS (AVAudioSession and
CallKit in place of the service).

### Crash reports

Kept on the phone, as the desktop keeps its minidumps
(`native/rust/src/crash.rs`): the app uploads nothing and has no crash
SDK. `android-common/src/dev/yap/qtproto/crash`:

- `CrashReports` (started by the `CrashInit` provider, before any
  activity, service or receiver of the process runs) writes an
  uncaught Java exception's stack to `files/crashes/java-<pid>.txt`; the
  Rust panic hook (yap-android's `src/crash.rs`) writes a panic's message and
  location to `rust-<pid>.txt` (the folder comes in `YAP_CRASH_DIR`).
  Native crashes and ANRs need no handler: the next launch reads Android's
  exit records (`ApplicationExitInfo`, API 30+), the tombstone (API 31+,
  `Tombstone`: the signal, abort message, cause and crashing thread's
  frames, nothing else) and the ANR trace's main thread.
- The next launch joins them by pid into one report, redacted (`Redactor`:
  tokens, keys, emails, IPs, ids, URL paths and queries, user and install
  paths, double-quoted text and long single-quoted text), keeps it as `report-<time>.txt` (the newest
  five; `files/` is not backed up) and asks once, "Yap closed
  unexpectedly": **Share report** hands the text to the share sheet (the
  user picks the app and the recipient and sees the text first),
  **Delete** removes the reports, **Not now** keeps them.
- The redaction and tombstone tests are plain Java (`android/test`; CI's
  "Crash report tests" step):

  ```sh
  cd native/mobile/android
  javac -d /tmp/ct ../../android-common/src/dev/yap/qtproto/crash/{Redactor,Tombstone}.java test/dev/yap/qtproto/crash/CrashReportTest.java
  java -cp /tmp/ct dev.yap.qtproto.crash.CrashReportTest
  ```

- A test build with `YAP_CRASH_TEST=1` in `build.sh`'s environment has a
  trigger (`android/crash-test`; other builds, release ones included, get
  an empty `CrashTest` and no trigger code). This crashes the app three
  seconds later (`java`, `rust` for a panic, or `segv`), with made-up
  secrets in the message for checking the redaction (`dump` prints the
  saved reports to logcat under `yap-crash-dump`, as such a build is not
  debuggable):

  ```sh
  adb shell am start -n <app id>/dev.yap.qtproto.YapActivity --es yap_crash_test rust
  ```

### Build and run the Qt app

Needs:

- Qt 6.11.3: the target Qt (Android, one prefix per ABI, or iOS) and a
  desktop Qt 6.11.3 for the host tools (`QT_HOST_PATH`). `fetch-qt.ps1`
  downloads exactly the archives `qt-sdk.lock.json` names from
  download.qt.io and checks each one's SHA-256; `-Refresh` re-pins them from
  the repository's `Updates.xml` and the `.sha256` files download.qt.io
  publishes next to each archive. Sets: `android-x86_64`,
  `android-arm64_v8a`, `host-linux`, `host-mac`, `ios` (qtbase,
  qtdeclarative, qtsvg, qtimageformats, and ICU on Linux; the host sets
  add qtshadertools, whose `qsb` bakes the name-effect shaders). On Windows
  the host is the custom static Qt in `tools/toolchain.lock.json`. On
  Linux, `qsb` needs libEGL, libGL, libxkbcommon, fontconfig and X11 even
  without a display;
- the Android SDK, NDK r27c (27.2.12479018, the one Qt 6.11.3 for Android
  was built with; `build.sh` takes `$ANDROID_NDK_ROOT` or the SDK's
  `ndk/27.2.12479018`, and NDK 27.1 also works), JDK 17+, Ninja, 7-Zip,
  PowerShell 7, and Rust with the Android targets;
- for voice, the cargo registry's `webrtc-sys` and `libwebrtc` at the
  desktop's pins (`patches/vendor.ps1`, which `build.sh` runs, fetches and
  patches them into `rust/vendor`), and network for the first build of an
  ABI: webrtc-sys downloads LiveKit's prebuilt WebRTC for it (about 150 MB,
  700 MB unpacked, kept in cargo's target folder under the build tree).

```sh
pwsh native/mobile/fetch-qt.ps1 -Dest $YAPM/qt -Set android-x86_64   # + host-linux off Windows
export QT_HOST_PATH=<desktop Qt 6.11.3> ANDROID_SDK_ROOT=<sdk>
YAPM=<a build folder off the system drive>   bash native/mobile/build.sh x86_64 Release   # or arm64-v8a; -D... go to CMake
bash native/mobile/sign.sh <the unsigned APK it prints> yap-qt.apk   # debug keystore by default
adb install -r yap-qt.apk
adb logcat -s yap-core default                             # core log, QML warnings, [frames]
```

#### App Bundle

Google Play takes an Android App Bundle (AAB), not APKs, and makes each
device's APKs from it. `build.sh aab Release [-D...]` builds both ABIs
(each in its own tree, with the same arguments, so one version code; the
target Qts come from `$YAP_QT_DIR/<set dir>`, default `$YAPM/qt`), then
`bundle.sh` merges their Gradle projects (the libraries per ABI, Qt's
per-ABI library lists in `res/values/libs.xml`, the licence notices) and
runs Gradle's `bundleRelease`: `$YAPM/build/qt-aab-Release/yap-qt-unsigned.aab`.
CI does the same across jobs (`bundle.sh stage` in each ABI's job, `merge`
after). `sign.sh` signs an `.aab` with jarsigner (Play reads a JAR
signature from an upload). To install it on a device as Play would:

```sh
bash native/mobile/sign.sh $YAPM/build/qt-aab-Release/yap-qt-unsigned.aab yap-qt.aab
java -jar bundletool.jar build-apks --bundle yap-qt.aab --output yap-qt.apks --connected-device   --ks ~/.android/debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey
java -jar bundletool.jar install-apks --apks yap-qt.apks
```

16 KB pages (Play's requirement for apps targeting Android 15+): the app's
library links with `-z max-page-size=16384` (`CMakeLists.txt`; NDK r27
still defaults to 4 KB), `sign.sh` aligns each APK's uncompressed
libraries at 16 KB offsets (`zipalign -P 16`), and `check-16k.sh` checks
both (`llvm-readelf -l`, `zipalign -c -P 16`). Qt 6.11.3's libraries and
plugins, and the NDK's `libc++_shared.so`, come 16 KB-aligned; libwebrtc
is linked into the app's library. Google Play's own steps (enrolment, the
upload key, the listing) are in `docs/PLAY.md`.

`build.sh` points the downloaded target Qt's `qmake` wrapper (`qmake.bat`
on Windows, a shell wrapper elsewhere) and `target_qt.conf` at
`QT_HOST_PATH`, as aqtinstall does. Gradle's cache and the build tree go
under `$YAPM`; the target Qt defaults to `$YAPM/qt/<set dir>`
(`QT_TARGET_ROOT` overrides it). A rebuild in the same tree keeps libraries
androiddeployqt copied before, so a plugin dropped from the build stays in
the APK until `android-build/libs` is cleared.

Packaging, from CMake cache variables: `YAP_ANDROID_APP_ID` (default
`dev.yap.app`; also the Gradle namespace and the iOS bundle id; CI builds
`dev.yap.app.ci`), `YAP_ANDROID_APP_NAME` (the launcher label, default
"Yap"; CI's "Yap CI"), `YAP_ANDROID_VERSION_CODE` (1) and `YAP_ANDROID_VERSION_NAME` (`VERSION`);
`YAP_ANDROID_COMPILE_SDK` and `YAP_ANDROID_BUILD_TOOLS` pin the SDK
platform and build tools (default: the newest installed). The manifest has
no `package` attribute. The launcher icon is adaptive, with a
monochrome layer for themed icons; the splash is ply-0 (light `#f4f4f5`,
dark `#000000`) with the mark: the system splash on Android 12+, the
window background before, then Qt's sticky splash, which `main.cpp` fades
out at the first frame.

`build.sh ios-simulator Release` configures the same project with Qt for
iOS and builds an unsigned simulator `.app` (x86_64: Qt's iOS libraries
have arm64 device and x86_64 simulator slices only). It is a compile and
link check; nothing runs it.

### Sign-in on a test build

Sign-in shows a device code. Open the link in any signed-in
browser, or approve it with a test account's session:

```
POST https://<kova>/api/pub/apps/<publishable key>/device/lookup   {"userCode": "..."}
POST https://<kova>/api/pub/apps/<publishable key>/device/approve  {"userCode": "..."}
     Authorization: Bearer <session>, Origin: <yap web origin>
```

CI (`.github/workflows/native-mobile.yml`): `qt-android` builds the
x86_64 and arm64-v8a APKs on Ubuntu with the pinned Qt (archives cached by
the lock's hash) and NDK r27c, signs them with the public CI debug key
(`ci/debug.keystore`, so one run's APK installs over another's; never a
release key), and uploads each APK with its `.sha256` (14 days; version
code `100000 + run` for both ABIs, version name
`<VERSION>-ci.<run>+<commit built>`). `qt-android-bundle` merges the two
ABIs into an AAB, signs it with the same CI key, checks it with bundletool
(manifest, both ABIs, the split APKs Play would make) and for 16 KB pages,
and uploads it (14 days). Anyone can sign with that key, so
CI's APKs are a separate app: application id `dev.yap.app.ci`, label "Yap
CI", and no push notifications (no Firebase configuration; the Firebase
project knows `dev.yap.app` only). A CI APK installs beside a tester's
release build, and nothing signed with the public key can update the
release app. Before building, the x86_64 job runs the session vault's tests
(`cargo test` in `vault`). `qt-android-smoke` cold-starts the x86_64 APK
(`YAP_ANDROID_APP_ID=dev.yap.app.ci`) on an API 35 emulator and fails unless it logs `[startup] first frame`
(`smoke.sh`, which also works against a local emulator; it checks
start-up only, not sign-in). `qt-ios` builds the simulator `.app` on macOS when
this folder or the workflow changes, by hand, and weekly. Each job runs only
when its own inputs change.

### Releases

Tester builds of the Qt app are release-please releases, like the desktop's
semver line: no tags are pushed by hand and nothing waits for an approval.
`release-please-config.json` has the app as its own package
(`native/mobile`, release type `simple`, component `qt-android`):
its version is `native/mobile/VERSION`, its changelog
`native/mobile/CHANGELOG.md`, its tags `qt-android-v<x.y.z>`, and
its release PR is separate from the desktop's.

How a release happens:

1. Commits that touch `native/mobile/` with type `feat` or `fix`
   (or a `!` breaking change) count for the app. Use scope `native`,
   as for anything under `native/`, e.g.
   `feat(native): pin a message from its menu on android`. While the
   app is 0.x, `feat` and breaking changes bump the minor version and `fix`
   the patch; `chore`, `refactor`, `build`, `ci`, `docs` and `test` release
   nothing. The desktop's package (".") excludes `native/mobile`,
   so a commit that touches only the app is not in the desktop's changelog;
   one that also touches other paths counts for both. The shared Android
   layer (`native/android-common/`, `native/rust/crates/yap-android/`)
   counts for the app too (`additional-paths`) and not for the desktop.
   Other changes the app picks up from outside its folder (the rest of
   the shared crates under `native/rust/`) do not bump it: release those
   with a commit in the app's folder, or a `Release-As: x.y.z` footer on
   a commit there.
2. On every push to main, `.github/workflows/release-please.yml` opens or
   updates the app's release PR, "chore(main): release qt-android
   <x.y.z>" (branch `release-please--branches--main--components--qt-android`),
   which bumps `VERSION`, writes the changelog and updates
   `.release-please-manifest.json`.
3. Merging that PR is the release. The same workflow then creates
   `qt-android-v<x.y.z>` (tag and GitHub release, with the changelog as its
   notes), marks it a draft pre-release, and calls
   `.github/workflows/qt-android-release.yml` with the tag. That builds the
   tagged commit, signs, smoke-tests, attaches
   `yap-qt-<x.y.z>-arm64-v8a.apk` (phones), `yap-qt-<x.y.z>-x86_64.apk`
   (emulators), `yap-qt-<x.y.z>.aab` (the App Bundle for Google Play,
   both ABIs) and a `.sha256` for each, and publishes the release as
   "Yap for Android (Qt) <x.y.z>": a pre-release, never GitHub's latest
   (that stays with the desktop's releases). Until it is published, the
   release is a draft only maintainers see.
4. If the build fails after the release was created, fix the cause and run
   "Qt Android Release" by hand from main with `release_tag` set to the
   tag: it rebuilds into the same draft and publishes it. If a fix needs new
   code, release a patch version instead and delete the failed draft (the
   tag stays).

The run builds both ABIs without the signing secrets (third-party build
scripts run there; the Firebase client configuration is required, so a
release always has push notifications), merges them into the AAB in
another (checked with bundletool, pinned by SHA-256, and for 16 KB pages),
signs them in a separate job that alone can read the key, and checks that
each APK and the AAB carry exactly the release certificate (SHA-256
`75:E0:D8:E0:22:4A:9F:32:D8:CC:40:C7:B9:5A:E7:82:43:B3:97:21:5A:99:C1:FE:D6:01:50:FC:6E:FF:B8:9C`),
the application id `dev.yap.app`, and the version code and name. It then
cold-starts the x86_64 APK on an emulator, and only then attaches the files
(after checking the APKs are byte for byte the ones the sign job made). The
run's own artifacts are public for a day, as on any public repository.

Test builds: run "Qt Android Release" by hand from main with `release_tag`
empty. It builds that commit as `<VERSION>-build.<run>` and uploads it to a
draft pre-release `qt-android-v<that version>`, which it never publishes and
which creates no tag. Delete the draft when done. A test build is signed
with the same key, so it installs over a release and the next release
installs over it.

The version code is `30000000 + minutes since 2026-01-01 UTC`, from the
clock of the run's plan job, one code for both APKs and the AAB (an AAB
holds every ABI under one code, and Play takes one code per upload). Every
build is above the one before (release or test build) and above every code
shipped before it: the per-ABI `(2000000 + minutes) * 10 + 2` (arm64-v8a)
or `+ 4` (x86_64) codes of 0.3.1 to 0.11.1 (at most 24573684), the earlier
`(1000000 + run) * 10 + digit` builds (0.2.0, 0.3.0) and every CI build
(`100000 + run` now, `run * 10 + digit` before). A CI build and a release
build cannot update each other anyway: they are different apps
(`dev.yap.app.ci` and `dev.yap.app`), and Android installs an update only
when it is signed with the same key.

Testers install and update:

- On the phone, open the newest "Yap for Android (Qt)" release on the
  Releases page, download the arm64-v8a APK and open it; Android asks once
  to allow installs from the browser (or the file manager). The file's
  SHA-256 should match its `.sha256`.
- To update, install a newer release's APK the same way: it replaces the
  app in place and keeps the sign-in and settings. The release's notes say
  what changed.
- A phone with a local build (`dev.yap.app` signed with a debug key) or a
  CI build from before CI had its own id (`dev.yap.app` too) must uninstall it
  once before the first release build (Android reports a signature conflict
  or "App not installed"); after that, releases update each other. Current
  CI builds ("Yap CI") are their own app and stay installed beside it.

Who can have a commit signed: the key is in the `android-release`
environment (secrets `QT_ANDROID_KEYSTORE_BASE64`,
`QT_ANDROID_KEYSTORE_PASSWORD`, `QT_ANDROID_KEY_ALIAS`), whose deployment
policy admits `refs/heads/main` only and has no required reviewers. Both the
release-please call and a dispatch from main run there; pull requests, forks,
other branches and tags never see the key. So whoever can merge to main or
start the workflow on main can have a commit signed. `qt-android-v*` tags are
release-please's: the repository ruleset "Protect qt-android tags" lets only
repository admins create, move or delete them (release-please creates them
with the owner's `RELEASE_TOKEN`; release-please.yml's fallback to
`GITHUB_TOKEN` cannot create them, so the Qt release needs that secret), and
the release workflow has no tag trigger: only release-please's call and a
dispatch from main build.

The key: a PKCS12 keystore (RSA 4096, alias `yapapp`, valid 100 years),
kept by the owner outside the repository with access limited to the owner's
account. Back the keystore and its password up together somewhere offline
or encrypted (a password manager can hold both). A lost key means every
tester uninstalls and reinstalls, since no later build could update theirs;
a leaked key means the same, plus a new key, new secrets and a new
`EXPECTED_CERT_SHA256` in the workflow.

## Core refactors in this branch

Each is its own commit, and the desktop resolves and behaves as before:

1. **The app hands the core its config and data folder.**
   `yap_core::config::set(Config)` (env vars stay the desktop's default
   through `Config::from_env`). The device sign-in's platform and device
   name are now config: Kova accepted `android` from the Qt prototype.
   `yap_cache::profile::set_base(path)` replaces `%LOCALAPPDATA%`. Both
   mobile apps (the Qt app and the archived baseline) used these instead of setting environment variables at
   runtime.
2. **Installer, updater and the Tauri migration behind a `desktop`
   feature** in yap-core (on by default). Mobile builds without them, which
   also drops `rusty-leveldb` (and its stray cdylib) from the mobile graph,
   and yap-core no longer depends on `semver` there. A `yap-desktop` crate can take them when the desktop
   moves to `desktop/`.
3. **Markdown: Qt rich text is fine for QML on mobile.** The shared
   `MessageDelegate` draws the core's `html` (bold, italic, code, links,
   mentions) unchanged on Android. A span tree is only needed if a
   non-Qt view (like the archived Compose baseline) is kept.
4. **The Windows-only libwebrtc patches are already gated.** By inspection
   of `patches/webrtc-sys`: the Media Foundation and D3D11 sources build
   only for `target_os == "windows"`, the decoder factory's hooks are under
   `#if defined(_WIN32)`, and the native-buffer accessor in
   `patches/libwebrtc` is `cfg(target_os = "windows")`. The others (no AV1,
   offer options) are platform-neutral and wanted on mobile too. Cargo's
   `[patch]` is per workspace, so the Qt app's workspace lists the same
   vendored copies (`rust/Cargo.toml`).
5. **The store's call driver is `yap_voice::call`** (feature `store`), moved
   from the desktop's `src/client/voice.rs`: the store's commands and
   voice settings in, its `VoiceUpdate`s out, admission, the disconnect
   beacons, the share's stills. What differs per app is its `Host`: screen
   capture, the videos on screen, the mic meter and the still's JPEG
   encoder. The desktop's file is now that `Host` and re-exports; the
   phone's is `rust/src/voice.rs`. `yap-voice` takes the TLS backend as
   a feature like `yap-core` (`native-tls` by default, `rustls` on the
   phone), and on Android its engine lists no devices (the system routes
   them) and offers `yap_voice::android::init`.

## Crate audit

Each crate was checked by compiling it for `x86_64-linux-android` (NDK 27).

| Crate                           | Android build                                                                                                                               | Desktop-only parts                                                                                                  | Refactor for a portable core                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yap-protocol`                  | builds                                                                                                                                      | none                                                                                                                | none                                                                                                                                                                                                      |
| `yap-cache`                     | builds (rusqlite bundled)                                                                                                                   | none now                                                                                                            | data root from the app: **done** (`profile::set_base`)                                                                                                                                                    |
| `yap-core`                      | builds with `rustls` and without `desktop`                                                                                                  | `shell.rs`'s tray and taskbar rules, `fixture.rs`/`faults.rs` (dev switches), `auth::Keyring` (the `keyring` crate) | TLS feature, config from the app, `desktop` feature: **done**. `Keyring` stays the desktop's `TokenStore`; mobile supplies its own                                                                        |
| `yap-realtime`                  | builds with `rustls`                                                                                                                        | none                                                                                                                | TLS feature: **done**                                                                                                                                                                                     |
| `yap-anim`                      | builds; used by the Qt app's `AnimatedPicture`                                                                                              | none                                                                                                                | none                                                                                                                                                                                                      |
| `yap-webm`                      | builds                                                                                                                                      | none                                                                                                                | none                                                                                                                                                                                                      |
| `yap-ui`                        | builds and runs in the Qt app (x86_64 emulator)                                                                                             | none: what differs per app goes through its `Platform`                                                              | **done**: the models, registry, bridge (`Session`/`Nav`/`Chat`/`Voice`/`Profile`), portable singletons, runtime, gateway, `Yap.Ui` QML and portable C++ moved out of the app crate                        |
| app crate `yap_native`          | not portable                                                                                                                                | the desktop's objects (`Desktop`, `Audio`, `Games`, `Hotkeys`, `Updater`) and its `Platform`                        | stays desktop-only                                                                                                                                                                                        |
| app crate `src/client/voice.rs` | its driver moved to `yap_voice::call`, which builds and runs in the Qt app                                                                  | what is left: the desktop's `Host` (screen capture, video output, the mic meter)                                    | **done**: the Qt-free call driver is `yap_voice::call`                                                                                                                                                    |
| `yap-voice`                     | builds with `rustls` and `libwebrtc` (LiveKit's Android prebuilt) and runs calls in the Qt app (x86_64 emulator; arm64 built)               | Win32 in 5 of 28 files: WASAPI devices, Media Foundation                                                            | **done** for Android: the TLS feature pair, the patched LiveKit crates in the phone's workspace, `yap_voice::android::init` for libwebrtc's JVM and context. iOS: the same with AVAudioSession, not tried |
| `yap-speaker`                   | builds (5 dead-code warnings); linked, not used: the phone's call plays through libwebrtc's device module                                   | the WASAPI engine                                                                                                   | An AAudio/Oboe and AVAudioEngine sink, for the phone's own audio path (RNNoise, panning, the soundboard)                                                                                                  |
| `yap-audio`                     | builds once given the same TLS switch                                                                                                       | none (decode only)                                                                                                  | the TLS feature pair                                                                                                                                                                                      |
| `yap-games`, `yap-hotkeys`      | build (Win32 gated out)                                                                                                                     | the whole purpose                                                                                                   | stay desktop-only                                                                                                                                                                                         |
| `yap-capture`                   | not portable                                                                                                                                | Windows Graphics Capture, D3D11, the game hook                                                                      | stays desktop-only; mobile screen share is MediaProjection / ReplayKit                                                                                                                                    |
| `yap-segment`                   | not portable                                                                                                                                | ORT with DirectML                                                                                                   | stays desktop-only; mobile would use NNAPI/CoreML or ML Kit/Vision                                                                                                                                        |
| desktop `cpp/`                  | `animatedpicture`, `iconprovider`, `ditherprovider` build unchanged; `authmedia`, `composerhighlighter`, `wheelscroll` have no Windows code | window chrome, toasts, thumbbar, WebView2, Media Foundation, D3D11 video, crash dumps                               | none for the portable ones; the rest stay desktop-only                                                                                                                                                    |

## The other options, briefly

- **(b) Whisker** (`github.com/whiskerrs/whisker`, read at `ae60287f`):
  - every screen is Rust (`render!`), laid out by Taffy in Rust and
    projected onto plain Android `ViewGroup`s and UIKit views through a
    custom C ABI;
  - `List` is Rust control flow over a `ScrollView`, not a recycling list;
  - v0.16, with three releases in the last month.

  It shares nothing with the desktop's QML, so it misses the goal.

- **(c) UniFFI core + Compose/SwiftUI**: the archived baseline above. It is the most
  native and the lightest (12 MB download, 60 MB), but every row is written
  twice more and drifts from the desktop's design. It stays the fallback for
  a single surface (recoverable from the archive tag).
- **(d) Hybrids**:
  - the Expo app on the same core through `uniffi-bindgen-react-native`, a
    migration path that freezes nothing;
  - `QtQuickView` to put one Qt Quick surface inside a native app;
  - Compose Multiplatform on iOS (UniFFI's Kotlin bindings are JVM-only, so
    it needs Gobley).

## Next steps for Qt Quick

1. Done: the shared crate and QML module (`yap-ui`, "How the sharing is
   built"). Next on it: the slim-QML size patch for the mobile build, and
   more of the desktop's QML moved into `Yap.Ui` as phone pages need it.
2. Done: the hover and touch flags, the text scale and the touch size
   tokens in `Theme`, and the message sheet with its actions. Left: the
   "feels off" list above.
3. Images over the core's rustls (a `QNetworkAccessManagerFactory`), then
   avatars and attachments (done; GIFs and animated WebP play through
   `AnimatedPicture`, in the list and in the viewer).
4. Size: R8, bytecode-only QML, and a static-Qt measurement.
5. CI: Qt for Android on Ubuntu; Qt for iOS on macOS for a compile check of
   the same QML module.
6. Voice on Android is done for audio ("Voice calls": its "Next" lists
   video, DM calls and the phone's own audio path). Push (FCM) is done
   ("Push notifications"); call rings and APNs are not.
