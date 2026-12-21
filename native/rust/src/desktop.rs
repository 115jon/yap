//! `Desktop`: the shell settings (close to tray, start minimized, open on
//! startup, notifications, sounds) from `%LOCALAPPDATA%\Yap.Data`, the
//! tray badge and the toasts the core asks for, and the window rect. The OS
//! side (tray, toasts, Run key, single instance) is `DesktopShell` in
//! `cpp/desktopshell.*`; QML wires the two.

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        #[qobject]
        #[qml_element]
        #[qml_singleton]
        #[qproperty(bool, close_to_tray, cxx_name = "closeToTray")]
        #[qproperty(bool, start_minimized, cxx_name = "startMinimized")]
        #[qproperty(bool, open_on_startup, cxx_name = "openOnStartup")]
        #[qproperty(bool, notifications)]
        #[qproperty(bool, sounds)]
        /// The sound effect switches and volumes (NotificationsPanel.tsx).
        #[qproperty(i32, sound_volume, cxx_name = "soundVolume")]
        #[qproperty(bool, sound_notifications, cxx_name = "soundNotifications")]
        #[qproperty(bool, sound_voice_join_leave, cxx_name = "soundVoiceJoinLeave")]
        #[qproperty(bool, sound_connect, cxx_name = "soundConnect")]
        #[qproperty(bool, sound_mute, cxx_name = "soundMute")]
        #[qproperty(bool, sound_screen_share, cxx_name = "soundScreenShare")]
        #[qproperty(bool, sound_stream_viewers, cxx_name = "soundStreamViewers")]
        #[qproperty(i32, soundboard_volume, cxx_name = "soundboardVolume")]
        /// Imported sound files play instead of the built-in ones.
        #[qproperty(bool, custom_sounds, cxx_name = "customSounds")]
        /// "Don't ask again" on the voice switch confirm.
        #[qproperty(bool, skip_voice_switch, cxx_name = "skipVoiceSwitch")]
        /// "Don't ask again" on the start call confirm.
        #[qproperty(bool, skip_start_call, cxx_name = "skipStartCall")]
        /// Ring and call tones (the `calls` sound category).
        #[qproperty(bool, sound_calls, cxx_name = "soundCalls")]
        /// Shares capture games with the OBS-signed hook where they can.
        #[qproperty(bool, game_capture_hook, cxx_name = "gameCaptureHook")]
        /// Unread notifications (capped at 99); 0 with `badgeDot` or nothing.
        #[qproperty(i32, badge_count, cxx_name = "badgeCount")]
        #[qproperty(bool, badge_dot, cxx_name = "badgeDot")]
        #[qproperty(QString, badge_tooltip, cxx_name = "badgeTooltip")]
        /// This process was started by the Run entry (`--autostart`).
        #[qproperty(bool, autostarted)]
        type Desktop = super::DesktopRust;

        /// A toast to show; a click opens `channel_id`. A toast for a
        /// message (`message_id` set) has Reply and Mark as read. `account`
        /// is who it is for; its click and buttons pass it back.
        #[qsignal]
        fn toast(
            self: Pin<&mut Desktop>,
            title: QString,
            summary: QString,
            body: QString,
            channel_id: QString,
            server_id: QString,
            message_id: QString,
            account: QString,
        );

        /// A voice join card to show (the core's rules decided it); `json` is
        /// the event: `{"kind":"show"|"update"|"dismiss", ...}`.
        #[qsignal]
        #[cxx_name = "voiceJoin"]
        fn voice_join(self: Pin<&mut Desktop>, json: QString);

        /// A voice join card for the Windows toast (the window is not in
        /// front): `json` is `{id, channelId, serverId, title, body, logo,
        /// inCall, revision}`, `logo` a local PNG or empty. The same channel
        /// again rewrites its toast.
        #[qsignal]
        #[cxx_name = "voiceJoinToast"]
        fn voice_join_toast(self: Pin<&mut Desktop>, json: QString);

        /// The core took a voice join card down: its toast goes too.
        #[qsignal]
        #[cxx_name = "voiceJoinToastDismiss"]
        fn voice_join_toast_dismiss(self: Pin<&mut Desktop>, channel_id: QString);

        /// Changes one setting (`closeToTray`, `startMinimized`,
        /// `openOnStartup`, `notifications`, `sounds`, or
        /// a sound category:
        /// `soundNotifications`, `soundVoiceJoinLeave`, `soundConnect`,
        /// `soundMute`, `soundScreenShare`, `soundStreamViewers`) and saves it.
        #[qinvokable]
        #[cxx_name = "setSetting"]
        fn set_setting(self: Pin<&mut Desktop>, key: &QString, value: bool);

        /// Whether links to `host` open without the "Leaving Yap"
        /// confirmation (useExternalLinkConfirmation.tsx).
        #[qinvokable]
        #[cxx_name = "isTrustedLinkHost"]
        fn is_trusted_link_host(self: &Desktop, host: &QString) -> bool;

        /// "Trust <host> links from now on": saved on this device.
        #[qinvokable]
        #[cxx_name = "trustLinkHost"]
        fn trust_link_host(self: &Desktop, host: &QString);

        /// `soundVolume` or `soundboardVolume`, 0-100, saved.
        #[qinvokable]
        #[cxx_name = "setVolume"]
        fn set_volume(self: Pin<&mut Desktop>, key: &QString, value: i32);

        /// Plays the notification chime whatever the switches say (Test).
        #[qinvokable]
        #[cxx_name = "playTestSound"]
        fn play_test_sound(self: &Desktop);

        /// A voice join card's click: `action` is `closed` (its time ran out
        /// or Dismiss), `open` (the channel) or `join` (the channel's call).
        #[qinvokable]
        #[cxx_name = "voiceJoinCard"]
        fn voice_join_card(
            self: &Desktop,
            channel_id: &QString,
            server_id: &QString,
            action: &QString,
        );

        /// Opens a channel or DM by id (a toast click); `server_id` may be
        /// empty.
        #[qinvokable]
        #[cxx_name = "openChannel"]
        fn open_channel(self: &Desktop, channel_id: &QString, server_id: &QString);

        /// A toast's Reply: `text` goes to `channel_id` as a reply to
        /// `message_id`.
        #[qinvokable]
        #[cxx_name = "replyFromToast"]
        fn reply_from_toast(
            self: &Desktop,
            channel_id: &QString,
            message_id: &QString,
            text: &QString,
            account: &QString,
        );

        /// A toast's Mark as read: the channel and its notifications.
        #[qinvokable]
        #[cxx_name = "markReadFromToast"]
        fn mark_read_from_toast(self: &Desktop, channel_id: &QString, account: &QString);

        /// A toast was clicked: opens its channel, as `openChannel` does.
        #[qinvokable]
        #[cxx_name = "openFromToast"]
        fn open_from_toast(
            self: &Desktop,
            channel_id: &QString,
            server_id: &QString,
            account: &QString,
        );

        /// Where the window opens: `x,y,w,h,maximized` from the saved rect
        /// placed on `areas` (`x,y,w,h;…`, the monitors' work areas), or
        /// empty for the default.
        #[qinvokable]
        #[cxx_name = "windowPlacement"]
        fn window_placement(self: &Desktop, areas: &QString, primary: i32) -> QString;

        #[qinvokable]
        #[cxx_name = "saveWindowState"]
        fn save_window_state(
            self: &Desktop,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            maximized: bool,
        );

        /// Start in the tray: an autostart launch with start minimized on.
        #[qinvokable]
        #[cxx_name = "launchToTray"]
        fn launch_to_tray(self: &Desktop) -> bool;

        /// The window went on or off screen (minimised or in the tray): a
        /// hidden window drops its voice standby after a grace.
        #[qinvokable]
        #[cxx_name = "setWindowShown"]
        fn set_window_shown(self: &Desktop, shown: bool);

        /// The window became (or stopped being) the active one: a voice
        /// join shows as an in-app card while it is, else as a toast.
        #[qinvokable]
        #[cxx_name = "setWindowActive"]
        fn set_window_active(self: &Desktop, active: bool);
    }

    impl cxx_qt::Threading for Desktop {}
    impl cxx_qt::Initialize for Desktop {}
}

use core::pin::Pin;
use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};

use cxx_qt::{CxxQtThread, Threading};

use cxx_qt_lib::QString;
use yap_cache::settings::{self, DesktopSettings, WindowState};
use yap_core::shell::{self, BadgeView, Rect, ToastView};
use yap_core::store::VoiceJoinAction;
use yap_core::voice_join::{CardView, JoinEvent};

use crate::client::{self, Command};
use crate::gui;
use crate::voice_join_toast::{self as face, Routes, Step};

#[derive(Default)]
pub struct DesktopRust {
    close_to_tray: bool,
    start_minimized: bool,
    open_on_startup: bool,
    notifications: bool,
    sounds: bool,
    sound_volume: i32,
    sound_notifications: bool,
    sound_voice_join_leave: bool,
    sound_connect: bool,
    sound_mute: bool,
    sound_screen_share: bool,
    sound_stream_viewers: bool,
    soundboard_volume: i32,
    custom_sounds: bool,
    skip_voice_switch: bool,
    skip_start_call: bool,
    sound_calls: bool,
    game_capture_hook: bool,
    badge_count: i32,
    badge_dot: bool,
    badge_tooltip: QString,
    autostarted: bool,
}

struct Shared {
    dir: Option<PathBuf>,
    settings: DesktopSettings,
    /// The badge the core last sent (shown only with notifications on).
    badge: BadgeView,
}

fn shared() -> &'static Mutex<Shared> {
    static SHARED: OnceLock<Mutex<Shared>> = OnceLock::new();
    SHARED.get_or_init(|| {
        let dir = settings::app_dir();
        let settings = dir
            .as_deref()
            .map(settings::load_settings)
            .unwrap_or_default();
        // The game capture hook's files live with the profile's data.
        if let Some(dir) = &dir {
            yap_capture::set_data_dir(dir.clone());
        }
        yap_capture::set_game_capture_hook(settings.game_capture_hook);
        #[cfg(windows)]
        yap_capture::hook::remote_policy::spawn_refresh(Box::new(fetch_capture_policy));
        Mutex::new(Shared {
            dir,
            settings,
            badge: BadgeView::default(),
        })
    })
}

/// The web app's add-only capture blocklist (`/desktop/capture-policy.json`),
/// on the policy thread.
#[cfg(windows)]
fn fetch_capture_policy() -> Result<Vec<u8>, String> {
    use yap_capture::hook::remote_policy::{policy_url, FETCH_LIMIT_BYTES, FETCH_TIMEOUT_LIMIT};
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(async {
        let client = reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT_LIMIT)
            .https_only(true)
            .user_agent(concat!("YapNative/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| e.to_string())?;
        let response = client
            .get(policy_url())
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| e.to_string())?;
        let body = response.bytes().await.map_err(|e| e.to_string())?;
        if body.len() > FETCH_LIMIT_BYTES {
            return Err(format!("policy file is {} bytes", body.len()));
        }
        Ok(body.to_vec())
    })
}

fn with_shared<T>(f: impl FnOnce(&mut Shared) -> T) -> T {
    f(&mut shared().lock().unwrap_or_else(PoisonError::into_inner))
}

/// The settings as saved (read once, then kept current).
pub fn current() -> DesktopSettings {
    with_shared(|s| s.settings)
}

/// The device's sound settings, for join and leave sounds and the
/// automatic clip volume.
pub fn send_local_settings() {
    let s = current();
    yap_ui::apps::send(yap_core::store::apps::AppsCommand::LocalSettings {
        sounds_enabled: s.sounds,
        sound_volume: s.sound_settings.sound_volume,
        soundboard_volume: s.sound_settings.soundboard_volume,
    });
}

/// An account signed in. This device kept "Voice channel joins" off before
/// the account had the setting, and this account has not heard of it yet:
/// the core writes it up. Each account on the device gets it once.
pub fn voice_join_signed_in(user_id: &str) {
    let due = with_shared(|s| s.dir.clone())
        .is_some_and(|dir| settings::voice_join_migration_due(&dir, user_id));
    if due {
        client::command(Command::VoiceJoinMigrate {
            user_id: user_id.to_owned(),
        });
    }
}

/// The core wrote the old local "off" to `user_id` (or it already agreed):
/// never carried over to that account again.
pub(crate) fn on_voice_join_synced(user_id: &str) {
    let Some(dir) = with_shared(|s| s.dir.clone()) else {
        return;
    };
    if let Err(error) = settings::mark_voice_join_notify_synced(&dir, user_id) {
        eprintln!("[desktop] voice join migration not saved: {error}");
    }
}

/// What the tray shows: the core's badge, or nothing with notifications
/// off (desktop-native-sync.ts clears it then).
fn shown_badge() -> BadgeView {
    with_shared(|s| {
        if s.settings.desktop_notifications {
            s.badge.clone()
        } else {
            BadgeView::default()
        }
    })
}

fn apply_badge(mut desktop: Pin<&mut qobject::Desktop>) {
    let badge = shown_badge();
    desktop
        .as_mut()
        .set_badge_count(i32::try_from(badge.count).unwrap_or(i32::MAX));
    desktop.as_mut().set_badge_dot(badge.dot);
    desktop.set_badge_tooltip(QString::from(badge.tooltip.as_str()));
}

fn apply_settings(mut desktop: Pin<&mut qobject::Desktop>, s: DesktopSettings) {
    desktop.as_mut().set_close_to_tray(s.close_to_tray);
    desktop.as_mut().set_start_minimized(s.start_minimized);
    desktop.as_mut().set_open_on_startup(s.open_on_startup);
    desktop.as_mut().set_notifications(s.desktop_notifications);
    let sound = s.sound_settings;
    desktop
        .as_mut()
        .set_sound_volume(i32::from(sound.sound_volume));
    desktop
        .as_mut()
        .set_sound_notifications(sound.notifications);
    desktop
        .as_mut()
        .set_sound_voice_join_leave(sound.voice_join_leave);
    desktop
        .as_mut()
        .set_sound_connect(sound.self_connect_disconnect);
    desktop.as_mut().set_sound_mute(sound.mute_deafen);
    desktop.as_mut().set_sound_screen_share(sound.screen_share);
    desktop
        .as_mut()
        .set_sound_stream_viewers(sound.stream_watcher_activity);
    desktop
        .as_mut()
        .set_soundboard_volume(i32::from(sound.soundboard_volume));
    desktop.as_mut().set_custom_sounds(sound.custom_sounds);
    desktop
        .as_mut()
        .set_skip_voice_switch(s.skip_voice_switch_confirm);
    desktop
        .as_mut()
        .set_skip_start_call(s.skip_start_call_confirm);
    desktop.as_mut().set_sound_calls(sound.calls);
    desktop.as_mut().set_game_capture_hook(s.game_capture_hook);
    yap_capture::set_game_capture_hook(s.game_capture_hook);
    desktop.set_sounds(s.sounds);
}

/// Saves `next` as the settings and shows it.
fn store(mut desktop: Pin<&mut qobject::Desktop>, next: DesktopSettings) {
    let dir = with_shared(|s| {
        s.settings = next;
        s.dir.clone()
    });
    if let Some(dir) = dir {
        if let Err(error) = settings::save_settings(&dir, &next) {
            eprintln!("[desktop] settings not saved: {error}");
        }
    }
    apply_settings(desktop.as_mut(), next);
    apply_badge(desktop);
    send_local_settings();
    yap_audio::player::set_soundboard_volume(next.sound_settings.soundboard_volume);
}

/// The core's badge changed.
pub(crate) fn on_badge(badge: BadgeView) {
    with_shared(|s| s.badge = badge);
    if let Some(desktop) = gui::object::<qobject::Desktop>() {
        apply_badge(desktop);
    }
}

/// A toast's action, for the account it was shown for only.
fn from_toast(account: &QString, command: Command) {
    client::command(Command::FromToast {
        account: account.to_string(),
        command: Box::new(command),
    });
}

/// The core asks for a toast; dropped with notifications off.
pub(crate) fn on_toast(toast: &ToastView) {
    if !current().desktop_notifications {
        return;
    }
    if let Some(desktop) = gui::object::<qobject::Desktop>() {
        desktop.toast(
            QString::from(toast.title.as_str()),
            QString::from(toast.summary.as_str()),
            QString::from(toast.body.as_str()),
            QString::from(toast.channel_id.as_str()),
            QString::from(toast.server_id.as_str()),
            QString::from(toast.message_id.as_str()),
            QString::from(toast.account.as_str()),
        );
    }
}

/// The window is the active one (not behind a game, minimised or in the
/// tray), as QML last said.
static WINDOW_ACTIVE: AtomicBool = AtomicBool::new(false);

/// The `Desktop` object's thread, for a face that arrives from the network.
static DESKTOP: Mutex<Option<CxxQtThread<qobject::Desktop>>> = Mutex::new(None);

thread_local! {
    /// Where each voice join card went (the GUI thread's).
    static ROUTES: RefCell<Routes> = RefCell::new(Routes::default());
}

/// The core decided a voice join card. With the window in front it is the
/// in-app card; else it is a Windows toast (with desktop notifications on),
/// and never both for one join.
pub(crate) fn on_voice_join(event: &JoinEvent) {
    let steps = ROUTES.with_borrow_mut(|routes| {
        routes.plan(
            event,
            WINDOW_ACTIVE.load(Ordering::Acquire),
            current().desktop_notifications,
        )
    });
    for step in steps {
        run_step(step);
    }
}

fn run_step(step: Step) {
    match step {
        Step::InApp(event) => {
            let json = serde_json::to_string(&event).unwrap_or_default();
            if let Some(desktop) = gui::object::<qobject::Desktop>() {
                desktop.voice_join(QString::from(json.as_str()));
            }
        }
        Step::Toast(card) => show_voice_join_toast(&card, None),
        Step::ToastDismiss(channel_id) => {
            if let Some(desktop) = gui::object::<qobject::Desktop>() {
                desktop.voice_join_toast_dismiss(QString::from(channel_id.as_str()));
            }
        }
        Step::Closed {
            channel_id,
            server_id,
        } => client::command(Command::VoiceJoinCard {
            channel_id,
            server_id,
            action: VoiceJoinAction::Closed,
        }),
        Step::Fetch(card) => fetch_face(card),
    }
}

/// The toast, with the first joiner's face as its logo when there is one.
fn show_voice_join_toast(card: &CardView, logo: Option<&std::path::Path>) {
    let Some(desktop) = gui::object::<qobject::Desktop>() else {
        return;
    };
    let logo = logo.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let json = serde_json::json!({
        "id": card.id,
        "channelId": card.channel_id,
        "serverId": card.server_id,
        "title": card.toast_title,
        "body": card.toast_body,
        "logo": logo,
        "inCall": card.in_call,
        "revision": card.revision,
    });
    desktop.voice_join_toast(QString::from(json.to_string().as_str()));
}

/// The face is in (or is not coming): the toast goes up, unless its card was
/// taken down meanwhile or the window came to the front (the toast would
/// double the card the window now shows).
fn face_ready(channel_id: &str, logo: Option<PathBuf>) {
    let Some(card) = ROUTES.with_borrow_mut(|routes| routes.finish(channel_id)) else {
        return;
    };
    if WINDOW_ACTIVE.load(Ordering::Acquire) {
        run_step(Step::Closed {
            channel_id: card.channel_id,
            server_id: card.server_id,
        });
        return;
    }
    show_voice_join_toast(&card, logo.as_deref());
}

/// Gets the first joiner's face (a kept copy, else the network), then
/// shows the toast. Any failure shows it without a logo.
fn fetch_face(card: CardView) {
    let channel_id = card.channel_id.clone();
    let url = card.faces.first().map(|p| p.avatar.clone()).unwrap_or_default();
    let dir = with_shared(|s| s.dir.clone());
    let Some(path) = dir.map(|dir| face::face_path(&dir, &url)) else {
        return face_ready(&channel_id, None);
    };
    if path.is_file() {
        return face_ready(&channel_id, Some(path));
    }
    let qt = DESKTOP
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let (Some(runtime), Some(qt)) = (crate::webm::media_runtime(), qt) else {
        return face_ready(&channel_id, None);
    };
    runtime.spawn(async move {
        let made = face::make_face(&url, &path).await;
        if let Err(error) = &made {
            eprintln!("[desktop] voice join face: {error}");
        }
        let logo = made.is_ok().then_some(path);
        let _ = qt.queue(move |_| face_ready(&channel_id, logo));
    });
}

impl gui::Slot for qobject::Desktop {
    yap_ui::slot_cell!(qobject::Desktop);

    fn restore(mut self: Pin<&mut Self>) {
        apply_settings(self.as_mut(), current());
        self.as_mut().set_autostarted(autostarted());
        apply_badge(self);
    }
}

impl cxx_qt::Initialize for qobject::Desktop {
    fn initialize(mut self: Pin<&mut Self>) {
        *DESKTOP.lock().unwrap_or_else(PoisonError::into_inner) = Some(self.qt_thread());
        gui::register(self.as_mut());
    }
}

impl Drop for DesktopRust {
    fn drop(&mut self) {
        *DESKTOP.lock().unwrap_or_else(PoisonError::into_inner) = None;
        gui::unregister::<qobject::Desktop>();
    }
}

/// `--autostart` on this process's command line (lossy: a non-Unicode
/// argument must not panic `std::env::args`).
fn autostarted() -> bool {
    shell::launched_by_autostart(std::env::args_os().map(|a| a.to_string_lossy().into_owned()))
}

fn parse_rects(text: &str) -> Vec<Rect> {
    text.split(';')
        .filter_map(|part| {
            let n: Vec<i32> = part
                .split(',')
                .map(|v| v.trim().parse().ok())
                .collect::<Option<_>>()?;
            match n[..] {
                [x, y, width, height] => Some(Rect {
                    x,
                    y,
                    width,
                    height,
                }),
                _ => None,
            }
        })
        .collect()
}

impl qobject::Desktop {
    pub fn set_setting(self: Pin<&mut Self>, key: &QString, value: bool) {
        let key = key.to_string();
        let mut next = current();
        let sound = &mut next.sound_settings;
        let field = match key.as_str() {
            "closeToTray" => &mut next.close_to_tray,
            "startMinimized" => &mut next.start_minimized,
            "openOnStartup" => &mut next.open_on_startup,
            "notifications" => &mut next.desktop_notifications,
            "sounds" => &mut next.sounds,
            "soundNotifications" => &mut sound.notifications,
            "soundVoiceJoinLeave" => &mut sound.voice_join_leave,
            "soundConnect" => &mut sound.self_connect_disconnect,
            "soundMute" => &mut sound.mute_deafen,
            "soundScreenShare" => &mut sound.screen_share,
            "soundStreamViewers" => &mut sound.stream_watcher_activity,
            "customSounds" => &mut sound.custom_sounds,
            "skipVoiceSwitch" => &mut next.skip_voice_switch_confirm,
            "skipStartCall" => &mut next.skip_start_call_confirm,
            "soundCalls" => &mut sound.calls,
            "gameCaptureHook" => &mut next.game_capture_hook,
            _ => {
                eprintln!("[desktop] unknown setting {key}");
                return;
            }
        };
        *field = value;
        store(self, next);
    }

    pub fn is_trusted_link_host(&self, host: &QString) -> bool {
        let host = host.to_string().to_ascii_lowercase();
        settings::app_dir()
            .is_some_and(|dir| settings::load_trusted_link_hosts(&dir).contains(&host))
    }

    pub fn trust_link_host(&self, host: &QString) {
        let Some(dir) = settings::app_dir() else {
            return;
        };
        // Trust is an enhancement: the link still opens if this fails.
        if let Err(error) = settings::trust_link_host(&dir, &host.to_string()) {
            eprintln!("[desktop] trusted links not saved: {error}");
        }
    }

    pub fn set_volume(self: Pin<&mut Self>, key: &QString, value: i32) {
        let volume = u8::try_from(value.clamp(0, 100)).unwrap_or(100);
        let mut next = current();
        match key.to_string().as_str() {
            "soundVolume" => next.sound_settings.sound_volume = volume,
            "soundboardVolume" => next.sound_settings.soundboard_volume = volume,
            other => {
                eprintln!("[desktop] unknown volume {other}");
                return;
            }
        }
        store(self, next);
    }

    pub fn play_test_sound(&self) {
        crate::sound::play_test(yap_core::shell::Sound::Notification);
    }

    pub fn open_channel(&self, channel_id: &QString, server_id: &QString) {
        let server_id = server_id.to_string();
        client::command(Command::OpenChannel {
            channel_id: channel_id.to_string(),
            server_id: (!server_id.is_empty()).then_some(server_id),
        });
    }

    pub fn voice_join_card(&self, channel_id: &QString, server_id: &QString, action: &QString) {
        let action = match action.to_string().as_str() {
            "open" => VoiceJoinAction::Open,
            "join" => VoiceJoinAction::Join,
            _ => VoiceJoinAction::Closed,
        };
        // Whatever it asked, the card is over.
        ROUTES.with_borrow_mut(|routes| routes.closed(&channel_id.to_string()));
        client::command(Command::VoiceJoinCard {
            channel_id: channel_id.to_string(),
            server_id: server_id.to_string(),
            action,
        });
    }

    pub fn set_window_active(&self, active: bool) {
        WINDOW_ACTIVE.store(active, Ordering::Release);
    }

    pub fn reply_from_toast(
        &self,
        channel_id: &QString,
        message_id: &QString,
        text: &QString,
        account: &QString,
    ) {
        let (nonce, sent_at) = crate::bridge::stamp();
        from_toast(
            account,
            Command::ToastReply {
                channel_id: channel_id.to_string(),
                message_id: message_id.to_string(),
                content: text.to_string(),
                nonce,
                sent_at,
            },
        );
    }

    pub fn mark_read_from_toast(&self, channel_id: &QString, account: &QString) {
        from_toast(account, Command::ToastMarkRead(channel_id.to_string()));
    }

    pub fn open_from_toast(&self, channel_id: &QString, server_id: &QString, account: &QString) {
        let server_id = Some(server_id.to_string()).filter(|id| !id.is_empty());
        from_toast(
            account,
            Command::OpenChannel {
                channel_id: channel_id.to_string(),
                server_id,
            },
        );
    }

    pub fn set_window_shown(&self, shown: bool) {
        client::command(Command::WindowShown(shown));
    }

    pub fn window_placement(&self, areas: &QString, primary: i32) -> QString {
        let Some(saved) = with_shared(|s| s.dir.clone())
            .as_deref()
            .and_then(settings::load_window_state)
        else {
            return QString::default();
        };
        let areas = parse_rects(&areas.to_string());
        let rect = Rect {
            x: saved.x,
            y: saved.y,
            width: saved.width,
            height: saved.height,
        };
        let primary = usize::try_from(primary).unwrap_or_default();
        match shell::place(rect, &areas, primary) {
            Some(r) => QString::from(
                format!(
                    "{},{},{},{},{}",
                    r.x,
                    r.y,
                    r.width,
                    r.height,
                    u8::from(saved.maximized)
                )
                .as_str(),
            ),
            None => QString::default(),
        }
    }

    pub fn save_window_state(&self, x: i32, y: i32, width: i32, height: i32, maximized: bool) {
        let state = WindowState {
            x,
            y,
            width,
            height,
            maximized,
        };
        if let Some(dir) = with_shared(|s| s.dir.clone()) {
            if let Err(error) = settings::save_window_state(&dir, &state) {
                eprintln!("[desktop] window state not saved: {error}");
            }
        }
    }

    pub fn launch_to_tray(&self) -> bool {
        shell::launch_to_tray(autostarted(), current().start_minimized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_work_areas() {
        assert_eq!(
            parse_rects("0,0,1920,1040;1920,-200,2560,1400"),
            [
                Rect {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1040
                },
                Rect {
                    x: 1920,
                    y: -200,
                    width: 2560,
                    height: 1400
                }
            ]
        );
    }

    #[test]
    fn skips_malformed_areas() {
        assert!(parse_rects("1,2,3;x,1,2,3").is_empty());
    }
}
