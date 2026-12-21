//! The desktop preferences and the main window's last rect: two small JSON
//! files beside the snapshot cache, app-wide rather than per user, read
//! before any session starts (close to tray, start minimized and the
//! window rect are needed at launch). Unlike the snapshot they survive a
//! schema change. The shape follows the desktop app's
//! `desktop-settings.json` and `.window-state.json`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::CacheError;

pub const SETTINGS_FILE: &str = "desktop-settings.json";
pub const WINDOW_STATE_FILE: &str = "window-state.json";
pub const EMOJI_FILE: &str = "emoji-prefs.json";
pub const APPEARANCE_FILE: &str = "appearance.json";
pub const SEARCH_FILE: &str = "search-recent.json";
pub const TRUSTED_LINKS_FILE: &str = "trusted-links.json";
pub const GAMES_FILE: &str = "games.json";
pub const COLOR_FILE: &str = "color-recents.json";
pub const VOICE_JOIN_SYNCED_FILE: &str = "voice-join-synced.json";

/// The colour picker's recent colours (`#RRGGBB`), most recent first.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorPrefs {
    pub recents: Vec<String>,
}

/// The theme picked on this device (next-themes' `theme` key on the web):
/// a theme id or `system`. App-wide, like the web's origin storage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppearancePrefs {
    pub theme: String,
}

impl Default for AppearancePrefs {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
        }
    }
}

/// The sound effect switches and volumes (useSoundSettingsStore). The
/// master switch is [`DesktopSettings::sounds`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SoundPrefs {
    /// 0-100, for every UI sound.
    pub sound_volume: u8,
    /// Mentions, replies and DMs.
    pub notifications: bool,
    pub voice_join_leave: bool,
    pub self_connect_disconnect: bool,
    pub mute_deafen: bool,
    pub screen_share: bool,
    pub stream_watcher_activity: bool,
    pub message_received: bool,
    /// Rings and the call connect and end tones (category `calls`).
    pub calls: bool,
    /// 0-100, soundboard playback.
    pub soundboard_volume: u8,
    /// Imported files play instead of the built-in sounds
    /// (`customSounds`, off by default).
    pub custom_sounds: bool,
}

impl Default for SoundPrefs {
    fn default() -> Self {
        Self {
            sound_volume: 100,
            notifications: true,
            voice_join_leave: true,
            self_connect_disconnect: true,
            mute_deafen: true,
            screen_share: true,
            stream_watcher_activity: true,
            message_received: true,
            calls: true,
            soundboard_volume: 100,
            custom_sounds: false,
        }
    }
}

/// The emoji picker's memory (localStorage `chat:emoji:recents:v1` and
/// `chat:emoji:skin-tone:v1` on the web): recent picks, most recent first
/// (native emoji or custom `<:name:id>` tokens), and the skin tone 0-5.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EmojiPrefs {
    pub recents: Vec<String>,
    pub skin_tone: u8,
}

/// The shell's switches, with the desktop app's defaults
/// (`desktop_settings.rs`). Missing fields take their default, unknown ones
/// are ignored, so older and newer builds share the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DesktopSettings {
    /// The `HKCU\…\Run` entry (`Yap`).
    pub open_on_startup: bool,
    /// An autostart launch stays in the tray.
    pub start_minimized: bool,
    /// The close button hides to the tray instead of quitting.
    pub close_to_tray: bool,
    /// Toasts and the tray badge.
    pub desktop_notifications: bool,
    /// UI sounds (useSoundSettingsStore `soundsEnabled`).
    pub sounds: bool,
    /// Which sounds play, and how loud.
    pub sound_settings: SoundPrefs,
    /// "Don't ask again" on the voice switch confirm
    /// (`rm-voice-switch-skip-confirm`).
    pub skip_voice_switch_confirm: bool,
    /// "Don't ask again" on the start call confirm (`rm-start-call-skip-confirm`).
    pub skip_start_call_confirm: bool,
    /// Capture games with the OBS-signed game capture hook instead of
    /// window capture where it can (`gameCaptureHook`, on by default).
    pub game_capture_hook: bool,
    /// The "Voice channel joins" setting this device kept before the
    /// account had it (`voiceJoinNotify`, on by default). The account holds
    /// it now; this is only read to carry an "off" over, once per account
    /// ([`voice_join_migration_due`]).
    pub voice_join_notify: bool,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            open_on_startup: false,
            start_minimized: false,
            close_to_tray: true,
            desktop_notifications: true,
            sounds: true,
            sound_settings: SoundPrefs::default(),
            skip_voice_switch_confirm: false,
            skip_start_call_confirm: false,
            game_capture_hook: true,
            voice_join_notify: true,
        }
    }
}

/// Game detection's local choices (Settings > Registered games): whether it
/// runs, the games never to show, the ones added by hand, and when each
/// game was last seen running. Kept on this device only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GamesPrefs {
    /// Detect the game being played (on by default).
    pub detection: bool,
    /// Game keys (`app:<id>`, `exe:<file name>`, `steam:<id>`) never shown.
    pub hidden: Vec<String>,
    /// Programs the user registered as games, by executable.
    pub added: Vec<AddedGame>,
    /// Every game seen running, most recent first.
    pub played: Vec<PlayedGame>,
}

impl Default for GamesPrefs {
    fn default() -> Self {
        Self {
            detection: true,
            hidden: Vec::new(),
            added: Vec::new(),
            played: Vec::new(),
        }
    }
}

/// A program added by hand: its executable's file name (lower case) and
/// the name shown for it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AddedGame {
    pub exe: String,
    pub name: String,
}

/// A game seen running: its key, name, catalog icon path (our
/// `/api/game-icons/...`, or empty) and when it last ran (epoch ms).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlayedGame {
    pub key: String,
    pub name: String,
    pub icon: String,
    pub last_played: i64,
}

/// The most games remembered as played.
pub const PLAYED_GAMES_MAX: usize = 200;

impl GamesPrefs {
    /// `key` ran at `at` (ms): it goes first, its name and icon updated.
    pub fn played(&mut self, key: &str, name: &str, icon: &str, at: i64) {
        self.played.retain(|game| game.key != key);
        self.played.insert(
            0,
            PlayedGame {
                key: key.to_owned(),
                name: name.to_owned(),
                icon: icon.to_owned(),
                last_played: at,
            },
        );
        self.played.truncate(PLAYED_GAMES_MAX);
    }

    pub fn is_hidden(&self, key: &str) -> bool {
        self.hidden.iter().any(|hidden| hidden == key)
    }

    pub fn set_hidden(&mut self, key: &str, hidden: bool) {
        self.hidden.retain(|k| k != key);
        if hidden {
            self.hidden.push(key.to_owned());
        }
    }
}

/// The main window's last normal rect (Qt's device-independent pixels) and
/// whether it was maximized.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub maximized: bool,
}

/// `%LOCALAPPDATA%\Yap.Data` (`Yap.Data\profiles\<name>` for a named
/// profile; `crate::profile::data_root`), apart from the Tauri app's and the
/// install's folders. `None` without `LOCALAPPDATA`.
pub fn app_dir() -> Option<PathBuf> {
    crate::profile::data_root()
}

pub(crate) fn read<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Writes through a temporary file and a rename, so a crash never leaves
/// half a file.
pub(crate) fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), CacheError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// A plain `*.json` name in the app folder (no folders, no `..`).
fn app_file_name(file: &str) -> bool {
    file.ends_with(".json")
        && file.len() > 5
        && file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
        && !file.contains("..")
}

/// One of the voice apps' own files (custom sounds, Daily Word boards), as
/// JSON; `None` when missing, unreadable or not a plain file name.
pub fn load_app_file(dir: &Path, file: &str) -> Option<serde_json::Value> {
    app_file_name(file).then(|| read(&dir.join(file))).flatten()
}

/// Replaces one of those files with `contents`, which must be JSON.
pub fn save_app_file(dir: &Path, file: &str, contents: &str) -> Result<(), CacheError> {
    if !app_file_name(file) {
        return Err(CacheError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "not an app file name",
        )));
    }
    let value: serde_json::Value = serde_json::from_str(contents)?;
    write(&dir.join(file), &value)
}

/// The settings in `dir`, or the defaults when the file is missing or does
/// not parse.
pub fn load_settings(dir: &Path) -> DesktopSettings {
    read(&dir.join(SETTINGS_FILE)).unwrap_or_default()
}

pub fn save_settings(dir: &Path, settings: &DesktopSettings) -> Result<(), CacheError> {
    write(&dir.join(SETTINGS_FILE), settings)
}

/// The accounts this device's old local "Voice channel joins" off reached
/// (or whose account already agreed), by user id: the web's
/// `voice_join_notify_synced:<userId>`. The local off is the device's; each
/// account on it carries the off over once.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct VoiceJoinSynced {
    users: Vec<String>,
}

fn load_voice_join_synced(dir: &Path) -> VoiceJoinSynced {
    read(&dir.join(VOICE_JOIN_SYNCED_FILE)).unwrap_or_default()
}

/// `user_id`'s account already has this device's old local off (or agreed).
pub fn voice_join_notify_synced(dir: &Path, user_id: &str) -> bool {
    load_voice_join_synced(dir)
        .users
        .iter()
        .any(|user| user == user_id)
}

/// Remembers that `user_id`'s account has the old local off: never carried
/// over to it again.
pub fn mark_voice_join_notify_synced(dir: &Path, user_id: &str) -> Result<(), CacheError> {
    let mut synced = load_voice_join_synced(dir);
    if user_id.is_empty() || synced.users.iter().any(|user| user == user_id) {
        return Ok(());
    }
    synced.users.push(user_id.to_owned());
    write(&dir.join(VOICE_JOIN_SYNCED_FILE), &synced)
}

/// This device turned "Voice channel joins" off before the account had the
/// setting, and that has not been written to `user_id`'s account yet.
pub fn voice_join_migration_due(dir: &Path, user_id: &str) -> bool {
    !user_id.is_empty()
        && !load_settings(dir).voice_join_notify
        && !voice_join_notify_synced(dir, user_id)
}

/// The saved window rect, if one was saved and it has a size.
pub fn load_window_state(dir: &Path) -> Option<WindowState> {
    read::<WindowState>(&dir.join(WINDOW_STATE_FILE)).filter(|s| s.width > 0 && s.height > 0)
}

pub fn save_window_state(dir: &Path, state: &WindowState) -> Result<(), CacheError> {
    write(&dir.join(WINDOW_STATE_FILE), state)
}

/// Game detection's choices in `dir`; the defaults when missing or unreadable.
pub fn load_games(dir: &Path) -> GamesPrefs {
    read(&dir.join(GAMES_FILE)).unwrap_or_default()
}

pub fn save_games(dir: &Path, prefs: &GamesPrefs) -> Result<(), CacheError> {
    write(&dir.join(GAMES_FILE), prefs)
}

/// The theme picked on this device; the default when missing or unreadable.
pub fn load_appearance(dir: &Path) -> AppearancePrefs {
    read(&dir.join(APPEARANCE_FILE)).unwrap_or_default()
}

pub fn save_appearance(dir: &Path, prefs: &AppearancePrefs) -> Result<(), CacheError> {
    write(&dir.join(APPEARANCE_FILE), prefs)
}

/// The picker's memory in `dir`; empty when missing or unreadable.
pub fn load_emoji(dir: &Path) -> EmojiPrefs {
    read(&dir.join(EMOJI_FILE)).unwrap_or_default()
}

pub fn save_emoji(dir: &Path, prefs: &EmojiPrefs) -> Result<(), CacheError> {
    write(&dir.join(EMOJI_FILE), prefs)
}

/// The colour picker's recents in `dir`; empty when missing or unreadable.
pub fn load_colors(dir: &Path) -> ColorPrefs {
    read(&dir.join(COLOR_FILE)).unwrap_or_default()
}

pub fn save_colors(dir: &Path, prefs: &ColorPrefs) -> Result<(), CacheError> {
    write(&dir.join(COLOR_FILE), prefs)
}

/// The hosts whose links open without the "Leaving Yap" confirmation
/// (localStorage `ralph-meet:trusted-external-link-domains` on the web):
/// lower case, sorted. Empty when missing or unreadable.
pub fn load_trusted_link_hosts(dir: &Path) -> Vec<String> {
    read::<Vec<String>>(&dir.join(TRUSTED_LINKS_FILE)).unwrap_or_default()
}

/// Adds `host` (lower-cased) to the trusted hosts and saves them.
pub fn trust_link_host(dir: &Path, host: &str) -> Result<(), CacheError> {
    let host = host.trim().to_ascii_lowercase();
    let mut hosts = load_trusted_link_hosts(dir);
    if host.is_empty() || hosts.contains(&host) {
        return Ok(());
    }
    hosts.push(host);
    hosts.sort();
    write(&dir.join(TRUSTED_LINKS_FILE), &hosts)
}

/// Recent message searches by scope key (`s:<server>`, `c:<channel>`;
/// localStorage `rm:search-recent:<scope>` on the web), each entry as the
/// web stores it. Empty when missing or unreadable.
pub fn load_search_recents(dir: &Path) -> BTreeMap<String, Vec<serde_json::Value>> {
    read(&dir.join(SEARCH_FILE)).unwrap_or_default()
}

pub fn save_search_recents(
    dir: &Path,
    recents: &BTreeMap<String, Vec<serde_json::Value>>,
) -> Result<(), CacheError> {
    write(&dir.join(SEARCH_FILE), recents)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusted_link_hosts_should_be_kept_lower_case_sorted_and_once() {
        let dir = tempfile::tempdir().expect("dir");
        assert!(load_trusted_link_hosts(dir.path()).is_empty());
        trust_link_host(dir.path(), "Example.COM").expect("trust");
        trust_link_host(dir.path(), "a.example").expect("trust");
        trust_link_host(dir.path(), "example.com").expect("trust again");
        assert_eq!(
            load_trusted_link_hosts(dir.path()),
            vec!["a.example".to_owned(), "example.com".to_owned()]
        );
    }

    #[test]
    fn app_files_should_round_trip_and_refuse_other_paths() {
        let dir = tempfile::tempdir().expect("dir");
        save_app_file(dir.path(), "wordle.json", r#"{"k":[1]}"#).expect("save");
        assert_eq!(
            load_app_file(dir.path(), "wordle.json"),
            Some(serde_json::json!({"k": [1]}))
        );
        assert!(save_app_file(dir.path(), "../x.json", "{}").is_err());
        assert!(save_app_file(dir.path(), "a/b.json", "{}").is_err());
        assert!(save_app_file(dir.path(), "x.json", "not json").is_err());
        assert!(load_app_file(dir.path(), "missing.json").is_none());
    }

    #[test]
    fn games_prefs_should_round_trip_and_keep_the_newest_first() {
        let dir = tempfile::tempdir().expect("dir");
        let mut prefs = load_games(dir.path());
        assert!(prefs.detection && prefs.played.is_empty());
        prefs.played("app:1", "Celeste", "", 10);
        prefs.played("app:2", "Hades", "", 20);
        prefs.played("app:1", "Celeste", "/api/game-icons/1/x.png", 30);
        prefs.set_hidden("app:2", true);
        prefs.set_hidden("app:2", true);
        save_games(dir.path(), &prefs).expect("save");
        let back = load_games(dir.path());
        assert_eq!(back, prefs);
        assert_eq!(back.played[0].key, "app:1");
        assert_eq!(back.played[0].last_played, 30);
        assert_eq!(back.hidden, vec!["app:2".to_owned()]);
        assert!(back.is_hidden("app:2") && !back.is_hidden("app:1"));
    }

    #[test]
    fn defaults_match_the_desktop_app() {
        let s = DesktopSettings::default();
        assert!(s.close_to_tray && s.desktop_notifications && s.sounds);
        assert!(!s.open_on_startup && !s.start_minimized);
    }

    #[test]
    fn a_missing_file_reads_as_defaults() {
        let dir = tempfile::tempdir().expect("dir");
        assert_eq!(load_settings(dir.path()), DesktopSettings::default());
    }

    #[test]
    fn settings_round_trip() {
        let dir = tempfile::tempdir().expect("dir");
        let settings = DesktopSettings {
            close_to_tray: false,
            sounds: false,
            ..DesktopSettings::default()
        };
        save_settings(dir.path(), &settings).expect("save");
        assert_eq!(load_settings(dir.path()), settings);
    }

    #[test]
    fn missing_fields_take_defaults_and_unknown_ones_are_ignored() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            r#"{"startMinimized": true, "hardwareAcceleration": false}"#,
        )
        .expect("write");
        let settings = load_settings(dir.path());
        assert!(settings.start_minimized && settings.close_to_tray);
    }

    #[test]
    fn the_game_capture_hook_should_default_on_and_read_the_desktop_key() {
        let dir = tempfile::tempdir().expect("dir");
        assert!(DesktopSettings::default().game_capture_hook);
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            r#"{"gameCaptureHook": false}"#,
        )
        .expect("write");
        assert!(!load_settings(dir.path()).game_capture_hook);
    }

    #[test]
    fn voice_join_notify_should_default_on_and_read_its_key() {
        let dir = tempfile::tempdir().expect("dir");
        assert!(DesktopSettings::default().voice_join_notify);
        assert!(load_settings(dir.path()).voice_join_notify);
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            r#"{"voiceJoinNotify": false}"#,
        )
        .expect("write");
        assert!(!load_settings(dir.path()).voice_join_notify);
    }

    #[test]
    fn the_voice_join_migration_should_be_due_only_for_a_local_off_not_yet_synced() {
        let dir = tempfile::tempdir().expect("dir");
        assert!(!voice_join_migration_due(dir.path(), "ana"), "on needs nothing");
        let off = DesktopSettings {
            voice_join_notify: false,
            ..DesktopSettings::default()
        };
        save_settings(dir.path(), &off).expect("save");
        assert!(voice_join_migration_due(dir.path(), "ana"));
        assert!(!voice_join_migration_due(dir.path(), ""), "nobody signed in");
        mark_voice_join_notify_synced(dir.path(), "ana").expect("mark");
        assert!(voice_join_notify_synced(dir.path(), "ana"));
        assert!(!voice_join_migration_due(dir.path(), "ana"), "done stays done");
    }

    #[test]
    fn each_account_should_carry_the_local_off_over_once_on_its_own() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            r#"{"voiceJoinNotify": false}"#,
        )
        .expect("write");
        assert!(voice_join_migration_due(dir.path(), "ana"));
        assert!(voice_join_migration_due(dir.path(), "ben"));

        mark_voice_join_notify_synced(dir.path(), "ana").expect("mark");
        assert!(!voice_join_migration_due(dir.path(), "ana"));
        assert!(
            voice_join_migration_due(dir.path(), "ben"),
            "ben does not inherit ana's migration"
        );

        mark_voice_join_notify_synced(dir.path(), "ben").expect("mark");
        mark_voice_join_notify_synced(dir.path(), "ben").expect("mark again");
        assert!(!voice_join_migration_due(dir.path(), "ben"));
        assert!(!voice_join_migration_due(dir.path(), "ana"));
        assert_eq!(load_voice_join_synced(dir.path()).users, ["ana", "ben"]);
    }

    #[test]
    fn a_corrupt_file_reads_as_defaults() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(dir.path().join(SETTINGS_FILE), "{not json").expect("write");
        assert_eq!(load_settings(dir.path()), DesktopSettings::default());
    }

    #[test]
    fn window_state_round_trips() {
        let dir = tempfile::tempdir().expect("dir");
        let state = WindowState {
            x: -1200,
            y: 40,
            width: 1280,
            height: 800,
            maximized: true,
        };
        save_window_state(dir.path(), &state).expect("save");
        assert_eq!(load_window_state(dir.path()), Some(state));
    }

    #[test]
    fn sound_prefs_default_to_every_sound_at_full_volume() {
        let s = SoundPrefs::default();
        assert_eq!((s.sound_volume, s.soundboard_volume), (100, 100));
    }

    #[test]
    fn sound_prefs_round_trip_inside_the_settings_file() {
        let dir = tempfile::tempdir().expect("dir");
        let settings = DesktopSettings {
            sound_settings: SoundPrefs {
                sound_volume: 40,
                mute_deafen: false,
                ..SoundPrefs::default()
            },
            ..DesktopSettings::default()
        };
        save_settings(dir.path(), &settings).expect("save");
        assert_eq!(load_settings(dir.path()), settings);
    }

    #[test]
    fn an_older_settings_file_gets_default_sound_prefs() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(dir.path().join(SETTINGS_FILE), r#"{"sounds": false}"#).expect("write");
        assert_eq!(
            load_settings(dir.path()).sound_settings,
            SoundPrefs::default()
        );
    }

    #[test]
    fn appearance_defaults_to_midnight() {
        let dir = tempfile::tempdir().expect("dir");
        assert_eq!(load_appearance(dir.path()).theme, "dark");
    }

    #[test]
    fn appearance_round_trips() {
        let dir = tempfile::tempdir().expect("dir");
        let prefs = AppearancePrefs {
            theme: "miku-light".into(),
        };
        save_appearance(dir.path(), &prefs).expect("save");
        assert_eq!(load_appearance(dir.path()), prefs);
    }

    #[test]
    fn emoji_prefs_round_trip() {
        let dir = tempfile::tempdir().expect("dir");
        let prefs = EmojiPrefs {
            recents: vec!["🔥".into(), "<:yap:1>".into()],
            skin_tone: 3,
        };
        save_emoji(dir.path(), &prefs).expect("save");
        assert_eq!(load_emoji(dir.path()), prefs);
    }

    #[test]
    fn color_prefs_round_trip() {
        let dir = tempfile::tempdir().expect("dir");
        assert_eq!(load_colors(dir.path()), ColorPrefs::default());
        let prefs = ColorPrefs {
            recents: vec!["#33CCFF".into(), "#000000".into()],
        };
        save_colors(dir.path(), &prefs).expect("save");
        assert_eq!(load_colors(dir.path()), prefs);
    }

    #[test]
    fn an_empty_window_rect_is_ignored() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(
            dir.path().join(WINDOW_STATE_FILE),
            r#"{"x":0,"y":0,"width":0,"height":0}"#,
        )
        .expect("write");
        assert_eq!(load_window_state(dir.path()), None);
    }
}
