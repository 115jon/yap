//! "Voice channel joins" on the native client: the value follows the
//! account (`GET /api/users/me`, `USER_PROFILE_UPDATE` from the user's other
//! sessions; absent means on), a flip is saved through update-profile at
//! once and rolled back if the save fails, and a device that kept the
//! setting locally and turned it off writes that "off" to the account once,
//! marked done only after the write succeeded. Nothing here talks to a
//! server.

use std::path::PathBuf;

use serde_json::{json, Value};
use yap_core::store::view::SettingsView;
use yap_core::store::{
    reduce, ApiRequest, Command, Dispatch, Effect, GatewayEvent, Input, RequestId, Snapshot, State,
    ViewUpdate,
};
use yap_core::voice_join::JoinEvent;
use yap_core::{ApiError, Token};

const BASE: &str = "https://api.fixture.invalid";
const SERVER: &str = "srv_fixture";
const VOICE: &str = "chan_fixture_voice";
const ME: &str = "user_fixture_me";

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/protocol/fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).expect("fixture");
    serde_json::from_str(&text).expect("json")
}

struct Client {
    state: State,
    asked: Vec<(RequestId, ApiRequest)>,
    settings: SettingsView,
    /// How many times the shell was told to forget its local value.
    synced: usize,
    /// For which accounts.
    synced_for: Vec<String>,
}

impl Client {
    fn input(&mut self, input: Input) -> Vec<Effect> {
        let fx = reduce(&mut self.state, input);
        for effect in &fx {
            match effect {
                Effect::Http { id, request, .. } => self.asked.push((*id, request.clone())),
                Effect::View(ViewUpdate::Settings(view)) => self.settings = (**view).clone(),
                Effect::View(ViewUpdate::VoiceJoinSynced { user_id }) => {
                    self.synced += 1;
                    self.synced_for.push(user_id.clone());
                }
                _ => {}
            }
        }
        fx
    }

    fn command(&mut self, command: Command) -> Vec<Effect> {
        self.input(Input::User(command))
    }

    fn id_of(&self, wanted: &ApiRequest) -> RequestId {
        self.asked
            .iter()
            .rev()
            .find(|(_, r)| r == wanted)
            .map(|(id, _)| *id)
            .unwrap_or_else(|| panic!("no {wanted:?} in {:#?}", self.asked))
    }

    fn respond(&mut self, request: &ApiRequest, body: Value) -> Vec<Effect> {
        let id = self.id_of(request);
        let result = request.decode(body);
        self.input(Input::Http { id, result })
    }

    fn fail(&mut self, request: &ApiRequest) -> Vec<Effect> {
        let id = self.id_of(request);
        self.input(Input::Http {
            id,
            result: Err(ApiError::Http {
                status: 500,
                message: "Failed to update profile".into(),
            }),
        })
    }

    fn dispatch(&mut self, event: &str, data: Value) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        self.input(Input::Gateway {
            session,
            event: GatewayEvent::Dispatch(Dispatch::decode(event, data).expect("decodes")),
        })
    }

    /// Signed in as `me` (extra fields on the account), the gateway ready
    /// and its quiet window over, so rosters announce joins. `migrate`
    /// is the device's old local "off", told as the gateway starts (after
    /// the account loaded).
    fn online(me: Value, migrate: bool) -> Self {
        let mut client = Self {
            state: State::new(BASE),
            asked: Vec::new(),
            settings: SettingsView::default(),
            synced: 0,
            synced_for: Vec::new(),
        };
        let mut account = fixture("user-me.json");
        if let (Some(account), Some(extra)) = (account.as_object_mut(), me.as_object()) {
            account.extend(extra.clone());
        }
        client.command(Command::UseToken("tok_fixture".into()));
        client.respond(&ApiRequest::Me, account);
        if migrate {
            client.command(migrate_for(ME));
        }
        client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
        let channels = ApiRequest::Channels {
            server_id: SERVER.into(),
        };
        client.respond(&channels, fixture("channels-response.json"));
        let session = client.state.session().expect("session").id;
        let fx = client.input(Input::Gateway {
            session,
            event: GatewayEvent::Ready,
        });
        // The replay window a Ready opens: its end is a delayed input.
        for effect in fx {
            if let Effect::Later { input, .. } = effect {
                if matches!(*input, Input::VoiceJoinQuietEnd { .. }) {
                    client.input(*input);
                }
            }
        }
        client
    }

    /// Someone else's roster for the lounge.
    fn lounge(&mut self, users: &[&str]) -> Vec<Effect> {
        let members: Vec<Value> = users
            .iter()
            .map(|id| json!({ "user_id": id, "username": id, "display_name": id }))
            .collect();
        self.dispatch(
            "VOICE_CHANNEL_STATE_UPDATE",
            json!({ "channel_id": VOICE, "members": members }),
        )
    }
}

fn migrate_for(user_id: &str) -> Command {
    Command::VoiceJoinMigrate {
        user_id: user_id.into(),
    }
}

fn patch(fx: &[Effect]) -> Option<Value> {
    fx.iter().find_map(|e| match e {
        Effect::Http {
            request: ApiRequest::UpdateProfile(body),
            ..
        } => Some(body.clone()),
        _ => None,
    })
}

fn cards(fx: &[Effect]) -> Vec<&JoinEvent> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(ViewUpdate::VoiceJoin(event)) => Some(&**event),
            _ => None,
        })
        .collect()
}

fn write(on: bool) -> ApiRequest {
    ApiRequest::UpdateProfile(json!({ "voiceJoinNotify": on }))
}

/// Cards for a join by `stranger`, after an empty roster.
fn join_shows(client: &mut Client, stranger: &str) -> bool {
    client.lounge(&[]);
    let fx = client.lounge(&[stranger]);
    cards(&fx)
        .iter()
        .any(|event| matches!(event, JoinEvent::Show(_)))
}

#[test]
fn an_account_without_the_field_should_read_on() {
    let mut client = Client::online(json!({}), false);
    assert!(client.settings.voice_join_notify);
    assert!(join_shows(&mut client, "user_fixture_alice"));
}

#[test]
fn the_accounts_off_should_show_and_keep_joins_quiet() {
    let mut client = Client::online(json!({ "voice_join_notify": false }), false);
    assert!(!client.settings.voice_join_notify);
    assert!(!join_shows(&mut client, "user_fixture_alice"));
}

#[test]
fn flipping_it_should_save_at_once_and_follow() {
    let mut client = Client::online(json!({}), false);
    let fx = client.command(Command::SetVoiceJoinNotify(false));
    assert_eq!(patch(&fx), Some(json!({ "voiceJoinNotify": false })));
    assert!(!client.settings.voice_join_notify);
    assert!(client.settings.voice_join_notify_saving);

    client.respond(&write(false), json!({ "user": {} }));
    assert!(!client.settings.voice_join_notify);
    assert!(!client.settings.voice_join_notify_saving);
    assert!(client.settings.voice_join_notify_error.is_empty());
    assert!(!join_shows(&mut client, "user_fixture_alice"));

    // And back on.
    let fx = client.command(Command::SetVoiceJoinNotify(true));
    assert_eq!(patch(&fx), Some(json!({ "voiceJoinNotify": true })));
    client.respond(&write(true), json!({ "user": {} }));
    assert!(client.settings.voice_join_notify);
}

#[test]
fn an_unchanged_value_should_send_nothing() {
    let mut client = Client::online(json!({}), false);
    assert_eq!(
        patch(&client.command(Command::SetVoiceJoinNotify(true))),
        None
    );
}

#[test]
fn a_failed_save_should_roll_back_with_the_reason() {
    let mut client = Client::online(json!({}), false);
    client.command(Command::SetVoiceJoinNotify(false));
    client.fail(&write(false));
    assert!(client.settings.voice_join_notify);
    assert!(!client.settings.voice_join_notify_saving);
    assert!(client
        .settings
        .voice_join_notify_error
        .contains("voice channel joins"));
    // The rules rolled back with it.
    assert!(join_shows(&mut client, "user_fixture_alice"));
}

#[test]
fn a_change_from_another_session_should_apply_and_take_a_card_down() {
    let mut client = Client::online(json!({}), false);
    client.lounge(&[]);
    let fx = client.lounge(&["user_fixture_alice"]);
    assert!(cards(&fx)
        .iter()
        .any(|event| matches!(event, JoinEvent::Show(_))));

    let fx = client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ME, "voice_join_notify": false }),
    );
    assert!(!client.settings.voice_join_notify);
    assert!(
        cards(&fx)
            .iter()
            .any(|event| matches!(event, JoinEvent::Dismiss { .. })),
        "the card goes with the setting"
    );

    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ME, "voice_join_notify": true }),
    );
    assert!(client.settings.voice_join_notify);
}

#[test]
fn someone_elses_profile_update_should_not_touch_it() {
    let mut client = Client::online(json!({}), false);
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": "user_fixture_alice", "voice_join_notify": false }),
    );
    assert!(client.settings.voice_join_notify);
}

#[test]
fn a_local_off_with_the_account_on_should_be_written_once() {
    let mut client = Client::online(json!({}), true);
    // Asked for as soon as the account answered.
    assert!(
        client
            .asked
            .iter()
            .any(|(_, request)| *request == write(false)),
        "{:#?}",
        client.asked
    );
    // Shown as saving, not yet settled.
    assert!(client.settings.voice_join_notify_saving);
    assert_eq!(client.synced, 0, "not done before the write");

    client.respond(&write(false), json!({ "user": {} }));
    assert_eq!(client.synced, 1, "marked done after the write");
    assert!(!client.settings.voice_join_notify);
    assert!(!client.settings.voice_join_notify_saving);
    assert!(!join_shows(&mut client, "user_fixture_alice"));

    // Never again: a later account load writes nothing.
    let before = client.asked.len();
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ME, "voice_join_notify": true }),
    );
    assert_eq!(client.asked.len(), before);
    assert!(
        client.settings.voice_join_notify,
        "the account's word stands"
    );
}

#[test]
fn a_local_off_the_account_already_has_should_write_nothing_and_settle() {
    let client = Client::online(json!({ "voice_join_notify": false }), true);
    assert!(
        client
            .asked
            .iter()
            .all(|(_, request)| !matches!(request, ApiRequest::UpdateProfile(_))),
        "{:#?}",
        client.asked
    );
    // The shell was told as the account loaded.
    assert_eq!(client.synced, 1);
    assert!(!client.settings.voice_join_notify);
}

#[test]
fn a_failed_migration_should_not_be_marked_done_and_should_retry() {
    let mut client = Client::online(json!({}), true);
    client.fail(&write(false));
    assert_eq!(client.synced, 0, "not done after a failure");
    assert!(
        client.settings.voice_join_notify,
        "the account still says on"
    );
    assert!(!client.settings.voice_join_notify_saving);

    // The next account load tries again.
    let before = client.asked.len();
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ME, "voice_join_notify": true }),
    );
    assert_eq!(client.asked.len(), before + 1);
    client.respond(&write(false), json!({ "user": {} }));
    assert_eq!(client.synced, 1);
    assert!(!client.settings.voice_join_notify);
}

#[test]
fn sign_out_should_drop_a_pending_migration_for_the_next_account() {
    let mut client = Client::online(json!({}), true);
    client.fail(&write(false));
    client.command(Command::SignOut);

    // The next account signs in and the shell does not ask for it (that
    // account already has the device's old off): nothing is written.
    client.asked.clear();
    client.command(Command::UseToken("tok_fixture_two".into()));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    assert!(
        client
            .asked
            .iter()
            .all(|(_, request)| !matches!(request, ApiRequest::UpdateProfile(_))),
        "{:#?}",
        client.asked
    );
    assert_eq!(client.synced, 0);
}

#[test]
fn a_local_on_should_never_migrate() {
    let client = Client::online(json!({}), false);
    assert!(client
        .asked
        .iter()
        .all(|(_, request)| !matches!(request, ApiRequest::UpdateProfile(_))));
}

#[test]
fn an_explicit_choice_should_settle_a_pending_migration_for_good() {
    let mut client = Client::online(json!({}), true);
    client.fail(&write(false));
    // The user picks on, which the account already says: nothing to write,
    // but the old local value must never overrule the choice.
    client.command(Command::SetVoiceJoinNotify(true));
    assert_eq!(client.synced, 1);
    let before = client.asked.len();
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ME, "voice_join_notify": true }),
    );
    assert_eq!(client.asked.len(), before, "no migration after a choice");
    assert!(client.settings.voice_join_notify);
}

#[test]
fn a_flip_during_the_migration_write_should_wait_for_it() {
    let mut client = Client::online(json!({}), true);
    let fx = client.command(Command::SetVoiceJoinNotify(true));
    assert_eq!(patch(&fx), None);
    client.respond(&write(false), json!({ "user": {} }));
    let fx = client.command(Command::SetVoiceJoinNotify(true));
    assert_eq!(patch(&fx), Some(json!({ "voiceJoinNotify": true })));
}

const OTHER: &str = "user_fixture_other";

/// The last launch's session, shown from the cache with `cached` as the
/// account's fields: the account's own answer has not come yet.
fn cached_launch(cached: Value) -> Client {
    let mut client = Client {
        state: State::new(BASE),
        asked: Vec::new(),
        settings: SettingsView::default(),
        synced: 0,
        synced_for: Vec::new(),
    };
    let mut account = fixture("user-me.json");
    if let (Some(account), Some(extra)) = (account.as_object_mut(), cached.as_object()) {
        account.extend(extra.clone());
    }
    let snapshot = Snapshot {
        me: serde_json::from_value(account).expect("me"),
        servers: serde_json::from_value(fixture("servers-list.json")).expect("servers"),
        channels: vec![(
            SERVER.into(),
            serde_json::from_value(fixture("channels-response.json")).expect("channels"),
        )],
        active_server: Some(SERVER.into()),
        active_channel: None,
        messages: Vec::new(),
        written_at_ms: 0,
        voice: None,
        scroll_positions: Vec::new(),
        last_channels: Vec::new(),
        collapsed_categories: Vec::new(),
    };
    client.command(Command::Start);
    client.input(Input::TokenLoaded(Some(Token::new("tok_fixture"))));
    client.input(Input::SnapshotLoaded(Some(Box::new(snapshot))));
    client
}

fn writes_asked(client: &Client) -> bool {
    client
        .asked
        .iter()
        .any(|(_, request)| matches!(request, ApiRequest::UpdateProfile(_)))
}

#[test]
fn a_cached_launch_should_follow_the_cached_accounts_off_at_once() {
    let ready = |json: Value| {
        let mut client = cached_launch(json);
        let session = client.state.session().expect("session").id;
        let fx = client.input(Input::Gateway {
            session,
            event: GatewayEvent::Ready,
        });
        for effect in fx {
            if let Effect::Later { input, .. } = effect {
                if matches!(*input, Input::VoiceJoinQuietEnd { .. }) {
                    client.input(*input);
                }
            }
        }
        client
    };
    // Before the account answered: the cached off already holds.
    let mut off = ready(json!({ "voice_join_notify": false }));
    assert!(!join_shows(&mut off, "user_fixture_alice"));
    // Control: a cached account without the field announces.
    let mut on = ready(json!({}));
    assert!(join_shows(&mut on, "user_fixture_alice"));
    // The fresh answer says on: it follows.
    off.respond(&ApiRequest::Me, fixture("user-me.json"));
    assert!(join_shows(&mut off, "user_fixture_bob"));
}

#[test]
fn a_migration_asked_on_a_cached_launch_should_wait_for_the_fresh_account() {
    let mut client = cached_launch(json!({}));
    client.command(migrate_for(ME));
    assert!(
        !writes_asked(&client),
        "the cached copy may be old: {:#?}",
        client.asked
    );
    assert_eq!(client.synced, 0);

    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    assert!(
        client
            .asked
            .iter()
            .any(|(_, request)| *request == write(false)),
        "{:#?}",
        client.asked
    );
    client.respond(&write(false), json!({ "user": {} }));
    assert_eq!(client.synced_for, vec![ME.to_owned()]);
}

#[test]
fn a_cached_off_the_fresh_account_does_not_have_should_not_settle_a_migration() {
    // Cached: off (an old copy). Fresh: on. The migration waits for the
    // fresh answer, so it writes "off" (the device's word), once.
    let mut client = cached_launch(json!({ "voice_join_notify": false }));
    client.command(migrate_for(ME));
    assert_eq!(client.synced, 0, "the cached off is not the account's word");
    assert!(!writes_asked(&client));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    assert!(client
        .asked
        .iter()
        .any(|(_, request)| *request == write(false)));
}

#[test]
fn a_stale_migration_for_the_last_account_should_be_ignored() {
    let mut client = Client::online(json!({}), false);
    client.command(Command::SignOut);

    // Another account signs in; the first account's ask arrives late.
    client.asked.clear();
    client.command(Command::UseToken("tok_fixture_two".into()));
    let mut other = fixture("user-me.json");
    other["id"] = json!(OTHER);
    client.respond(&ApiRequest::Me, other);
    client.command(migrate_for(ME));
    assert!(!writes_asked(&client), "{:#?}", client.asked);
    assert_eq!(client.synced, 0);
    assert!(client.settings.voice_join_notify);

    // Its own ask still works, and settles for that account only.
    client.command(migrate_for(OTHER));
    assert!(client
        .asked
        .iter()
        .any(|(_, request)| *request == write(false)));
    client.respond(&write(false), json!({ "user": {} }));
    assert_eq!(client.synced_for, vec![OTHER.to_owned()]);
}
