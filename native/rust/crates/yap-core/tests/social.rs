//! Reducer tests for Home and DMs, presence and status, the member panel
//! and the user popout. Inputs go into `reduce`; the tests assert on the
//! rows and effects that come out.

use std::path::PathBuf;

use serde_json::{json, Value};
use yap_core::store::extras::{ExtrasCommand, ExtrasRequest};
use yap_core::store::view::{DmRow, MemberListRow, ProfileView};
use yap_core::store::{
    reduce, ApiRequest, CacheWrite, Command, Dispatch, Effect, GatewayEvent, Input, RequestId, Row,
    State, ViewDiff, ViewUpdate,
};
use yap_core::ApiError;
use yap_protocol::GatewayOp;

const BASE: &str = "https://api.fixture.invalid";
const SERVER: &str = "srv_fixture";
const TEXT: &str = "chan_fixture_text";
const ME: &str = "user_fixture_me";
const DM: &str = "dm_fixture_alice";
const ALICE: &str = "user_fixture_alice";

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/protocol/fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).expect("fixture");
    serde_json::from_str(&text).expect("json")
}

fn user(id: &str, username: &str, display: Option<&str>, status: &str) -> Value {
    json!({
        "id": id, "username": username, "display_name": display,
        "avatar_url": null, "status": status, "custom_status": null,
    })
}

fn dm(id: &str, recipient: Value) -> Value {
    json!({ "id": id, "channel_type": "dm", "name": "x", "created_at": null, "recipient": recipient })
}

fn role(id: &str, name: &str, position: i64, color: &str) -> Value {
    json!({ "id": id, "name": name, "position": position, "color": color, "is_default": false })
}

fn members() -> Value {
    json!([
        { "user": user(ME, "me", Some("Fixture Me"), "online"), "roles": [] },
        { "user": user(ALICE, "alice", Some("Alice"), "online"),
          "roles": [role("r_mod", "Mods", 5, "#ff0000")] },
        { "user": user("user_fixture_bob", "bob", None, "online"), "roles": [] },
        { "user": user("user_fixture_cy", "Cy", None, "offline"),
          "roles": [role("r_mod", "Mods", 5, "#ff0000")] },
    ])
}

fn decode(event: &str, data: Value) -> Dispatch {
    Dispatch::decode(event, data).expect("decodes")
}

struct Client {
    state: State,
    /// The newest id each kind of request went out with.
    asked: Vec<(RequestId, ApiRequest)>,
    rows: Vec<MemberListRow>,
    dms: Vec<DmRow>,
}

impl Client {
    fn input(&mut self, input: Input) -> Vec<Effect> {
        let fx = reduce(&mut self.state, input);
        for effect in &fx {
            match effect {
                Effect::Http { id, request, .. } => self.asked.push((*id, request.clone())),
                Effect::View(ViewUpdate::Members(diff)) => {
                    assert!(diff.clone().apply(&mut self.rows), "{diff:?}");
                }
                Effect::View(ViewUpdate::Dms(diff)) => {
                    assert!(diff.clone().apply(&mut self.dms), "{diff:?}");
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

    fn fail(&mut self, request: &ApiRequest, error: ApiError) -> Vec<Effect> {
        let id = self.id_of(request);
        self.input(Input::Http {
            id,
            result: Err(error),
        })
    }

    fn dispatch(&mut self, event: &str, data: Value) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        self.input(Input::Gateway {
            session,
            event: GatewayEvent::Dispatch(decode(event, data)),
        })
    }

    fn gateway(&mut self, event: GatewayEvent) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        self.input(Input::Gateway { session, event })
    }

    /// Signed in on the fixture server, the first page shown, members and
    /// DMs loaded (Alice's DM), the gateway up and its presence list in.
    fn online() -> Self {
        let mut client = Self {
            state: State::new(BASE),
            asked: Vec::new(),
            rows: Vec::new(),
            dms: Vec::new(),
        };
        client.command(Command::UseToken("tok_fixture".into()));
        client.respond(&ApiRequest::Me, fixture("user-me.json"));
        client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
        let channels = ApiRequest::Channels {
            server_id: SERVER.into(),
        };
        client.respond(&channels, fixture("channels-response.json"));
        let page = ApiRequest::Messages {
            channel_id: TEXT.into(),
            before: None,
        };
        client.respond(&page, fixture("messages-page.json"));
        let members_request = ApiRequest::Members {
            server_id: SERVER.into(),
        };
        client.respond(&members_request, members());
        client.respond(
            &ApiRequest::Dms,
            json!([dm(DM, user(ALICE, "alice", Some("Alice"), "online"))]),
        );
        client.gateway(GatewayEvent::Ready);
        // The subscribe's presence list: everyone but Cy is connected.
        client.dispatch(
            "PRESENCE_LIST",
            json!({ "users": [
                { "user_id": ME, "status": "online" },
                { "user_id": ALICE, "status": "online" },
                { "user_id": "user_fixture_bob", "status": "online" },
            ]}),
        );
        client
    }

    /// A fresh gateway session reloads the DMs; answer with `list`.
    fn reload_dms(&mut self, list: Value) {
        self.gateway(GatewayEvent::Closed);
        self.gateway(GatewayEvent::Ready);
        self.respond(&ApiRequest::Dms, list);
    }

    fn member(&self, id: &str) -> &MemberListRow {
        self.rows
            .iter()
            .find(|r| r.id == id)
            .unwrap_or_else(|| panic!("no {id} in {:#?}", self.rows))
    }

    /// The panel as `label:count` and member ids, top to bottom.
    fn outline(&self) -> Vec<String> {
        self.rows
            .iter()
            .map(|r| match r.user_id.as_str() {
                "" => format!("{}:{}", r.name, r.count),
                id => id.to_owned(),
            })
            .collect()
    }
}

fn views(fx: &[Effect]) -> Vec<&ViewUpdate> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(update) => Some(update),
            _ => None,
        })
        .collect()
}

fn frames(fx: &[Effect]) -> Vec<(i64, Value)> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::GatewaySend(frame) => Some((frame.op, frame.d.clone())),
            _ => None,
        })
        .collect()
}

fn op(code: GatewayOp) -> i64 {
    i64::from(code.code())
}

fn profile(fx: &[Effect]) -> Option<ProfileView> {
    views(fx).into_iter().rev().find_map(|v| match v {
        ViewUpdate::Profile(view) => Some((**view).clone()),
        _ => None,
    })
}

// Member panel

#[test]
fn member_panel_should_group_online_members_by_their_highest_role_then_offline() {
    let client = Client::online();
    assert_eq!(
        client.outline(),
        [
            "Mods:1",
            ALICE,
            "Online:2",
            "user_fixture_bob",
            ME,
            "Offline:1",
            "user_fixture_cy",
        ]
    );
}

#[test]
fn member_panel_should_colour_online_names_with_their_highest_role() {
    let client = Client::online();
    assert_eq!(client.member(ALICE).color, "#ff0000");
}

#[test]
fn member_panel_should_not_colour_offline_names() {
    let client = Client::online();
    assert_eq!(client.member("user_fixture_cy").color, "");
}

#[test]
fn member_panel_should_mark_the_server_owner() {
    // servers-list.json: the fixture server is owned by the fixture user.
    let client = Client::online();
    assert!(client.member(ME).owner);
}

#[test]
fn presence_list_should_move_unlisted_members_offline_without_a_reset() {
    let mut client = Client::online();
    let fx = client.dispatch(
        "PRESENCE_LIST",
        json!({ "users": [
            { "user_id": ME, "status": "online" },
            { "user_id": ALICE, "status": "dnd" },
        ]}),
    );
    let resets = views(&fx)
        .iter()
        .filter(|v| matches!(v, ViewUpdate::Members(ViewDiff::Reset(_))))
        .count();
    assert_eq!(resets, 0);
    assert_eq!(
        client.outline(),
        [
            "Mods:1",
            ALICE,
            "Online:1",
            ME,
            // Offline sorts by role too.
            "Offline:2",
            "user_fixture_cy",
            "user_fixture_bob",
        ]
    );
}

#[test]
fn presence_update_should_light_the_status_and_move_the_member() {
    let mut client = Client::online();
    client.dispatch("PRESENCE_LIST", json!({ "users": [{ "user_id": ME }] }));
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": "user_fixture_cy", "status": "idle" }),
    );
    let cy = client.member("user_fixture_cy");
    assert_eq!((cy.presence.as_str(), cy.online), ("idle", true));
}

#[test]
fn presence_update_without_a_custom_status_should_keep_the_known_one() {
    let mut client = Client::online();
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "online", "custom_status": "lunch" }),
    );
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "idle" }),
    );
    assert_eq!(client.member(ALICE).custom_status, "lunch");
}

#[test]
fn presence_update_with_a_null_custom_status_should_clear_it() {
    let mut client = Client::online();
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "online", "custom_status": "lunch" }),
    );
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "online", "custom_status": null }),
    );
    assert_eq!(client.member(ALICE).custom_status, "");
}

#[test]
fn member_add_should_list_the_newcomer_online() {
    let mut client = Client::online();
    client.dispatch(
        "GUILD_MEMBER_ADD",
        json!({ "server_id": SERVER, "user": user("user_fixture_dee", "dee", None, "online"), "roles": [] }),
    );
    assert!(client.member("user_fixture_dee").online);
}

#[test]
fn member_remove_should_drop_the_row() {
    let mut client = Client::online();
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": "user_fixture_bob" }),
    );
    assert!(client.rows.iter().all(|r| r.id != "user_fixture_bob"));
}

#[test]
fn member_update_should_regroup_by_the_new_roles() {
    let mut client = Client::online();
    client.dispatch(
        "GUILD_MEMBER_UPDATE",
        json!({ "server_id": SERVER, "user_id": "user_fixture_bob",
                "roles": [role("r_dj", "DJs", 2, "#00ff00")] }),
    );
    assert_eq!(
        client.outline()[..6],
        [
            "Mods:1".to_owned(),
            ALICE.to_owned(),
            "DJs:1".to_owned(),
            "user_fixture_bob".to_owned(),
            "Online:1".to_owned(),
            ME.to_owned(),
        ]
    );
}

#[test]
fn member_update_should_take_roles_sent_with_a_numeric_default_flag() {
    let mut client = Client::online();
    client.dispatch(
        "GUILD_MEMBER_UPDATE",
        json!({ "server_id": SERVER, "user_id": "user_fixture_bob",
                "roles": [{ "id": "r_all", "name": "everyone", "position": 0, "is_default": 1 }] }),
    );
    assert!(client.outline().contains(&"Online:2".to_owned()));
}

#[test]
fn typing_should_show_on_the_member_row() {
    let mut client = Client::online();
    client.dispatch(
        "TYPING_START",
        json!({ "channel_id": TEXT, "user_id": ALICE }),
    );
    assert!(client.member(ALICE).typing);
}

#[test]
fn profile_update_should_rename_the_member_and_the_dm() {
    let mut client = Client::online();
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ALICE, "display_name": "Alice B", "avatar_url": "/api/avatars/a.png" }),
    );
    assert_eq!(
        (
            client.member(ALICE).name.as_str(),
            client.dms[0].name.as_str(),
            client.dms[0].avatar.as_str(),
        ),
        (
            "Alice B",
            "Alice B",
            "https://api.fixture.invalid/api/avatars/a.png"
        )
    );
}

// Home and DMs

#[test]
fn dm_list_should_show_the_recipient_with_presence() {
    let client = Client::online();
    let row = &client.dms[0];
    assert_eq!(
        (
            row.name.as_str(),
            row.presence.as_str(),
            row.user_id.as_str()
        ),
        ("Alice", "online", ALICE)
    );
}

#[test]
fn select_home_should_show_home_with_no_conversation_open() {
    let mut client = Client::online();
    let fx = client.command(Command::SelectHome);
    assert!(views(&fx).contains(&&ViewUpdate::Home(true)));
    assert_eq!(client.state.active_channel(), None);
}

#[test]
fn select_home_should_unsubscribe_the_open_channel() {
    let mut client = Client::online();
    let fx = client.command(Command::SelectHome);
    assert_eq!(
        frames(&fx),
        [(
            op(GatewayOp::ChannelUnsubscribe),
            json!({ "channel_id": TEXT })
        )]
    );
}

#[test]
fn opening_a_dm_should_load_it_like_a_channel() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    client.id_of(&ApiRequest::Messages {
        channel_id: DM.into(),
        before: None,
    });
    assert_eq!(client.state.active_channel(), Some(DM));
}

#[test]
fn opening_a_dm_should_name_the_recipient_in_the_header() {
    let mut client = Client::online();
    let fx = client.command(Command::SelectChannel(DM.into()));
    let shown = views(&fx);
    assert!(shown.contains(&&ViewUpdate::ActiveChannel {
        id: DM.into(),
        name: "Alice".into()
    }));
    assert!(shown.iter().any(
        |v| matches!(v, ViewUpdate::ActiveDm(dm) if dm.username == "alice" && dm.user_id == ALICE)
    ));
}

fn recent(fx: &[Effect]) -> Vec<(String, String)> {
    views(fx)
        .into_iter()
        .filter_map(|v| match v {
            ViewUpdate::Recent(target) => {
                Some((target.server_id.clone(), target.channel_id.clone()))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_dm_and_a_channel_should_each_be_recorded_under_their_own_scope() {
    let mut client = Client::online();
    let fx = client.command(Command::SelectChannel(DM.into()));
    assert_eq!(recent(&fx), [("@me".to_owned(), DM.to_owned())]);
    let fx = client.command(Command::SelectChannel(TEXT.into()));
    assert_eq!(recent(&fx), [(SERVER.to_owned(), TEXT.to_owned())]);
    let named = views(&fx).into_iter().any(|v| {
        matches!(v, ViewUpdate::Recent(target)
            if target.name == "general" && !target.server_name.is_empty())
    });
    assert!(named);
}

#[test]
fn a_dm_should_list_the_two_of_you_in_the_member_panel() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    assert_eq!(client.outline(), ["Online:2", ALICE, ME]);
}

#[test]
fn mention_suggestions_in_a_dm_should_offer_the_recipient() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    let fx = client.command(Command::MentionQuery(Some("ali".into())));
    let hit = views(&fx).into_iter().find_map(|v| match v {
        ViewUpdate::Mentions(ViewDiff::Insert { rows, .. }) => Some(rows[0].id.clone()),
        _ => None,
    });
    assert_eq!(hit.as_deref(), Some(ALICE));
}

#[test]
fn a_new_dm_message_should_mark_the_dm_unread_and_put_it_on_the_rail() {
    let mut client = Client::online();
    client.dispatch(
        "MESSAGE_CREATE",
        json!({ "id": "m_dm", "channel_id": DM, "author_id": ALICE,
                "content": "hi", "created_at": "2026-11-04T13:00:00.000Z" }),
    );
    let row = &client.dms[0];
    assert_eq!((row.unread, row.rail, row.rail_count), (true, 0, 1));
}

/// A DM message at `minute` past 13:00.
fn dm_message(id: &str, author: &str, content: &str, minute: u32) -> Value {
    json!({ "id": id, "channel_id": DM, "author_id": author, "content": content,
            "created_at": format!("2026-11-04T13:{minute:02}:00.000Z") })
}

#[test]
fn a_dm_row_should_preview_the_last_message_as_one_plain_line() {
    let mut client = Client::online();
    assert_eq!(client.dms[0].preview, "");
    client.dispatch(
        "MESSAGE_CREATE",
        dm_message("m1", ALICE, "**see**\n  `this`   now", 1),
    );
    assert_eq!(client.dms[0].preview, "see this now");
    // Ours says so; the newest wins.
    client.dispatch("MESSAGE_CREATE", dm_message("m2", ME, "on my way", 2));
    assert_eq!(client.dms[0].preview, "You: on my way");
    // An older message arriving late does not take its place.
    client.dispatch("MESSAGE_CREATE", dm_message("m0", ALICE, "earlier", 0));
    assert_eq!(client.dms[0].preview, "You: on my way");
}

#[test]
fn a_dm_preview_should_name_attachments_and_stop_at_80_characters() {
    let mut client = Client::online();
    let mut files = dm_message("m1", ALICE, "", 1);
    files["attachments"] = json!([{ "filename": "cat.png", "content_type": "image/png",
                                    "url": "https://cdn.fixture.invalid/cat.png" }]);
    client.dispatch("MESSAGE_CREATE", files);
    assert_eq!(client.dms[0].preview, "Attachment");
    client.dispatch("MESSAGE_CREATE", dm_message("m2", ALICE, &"word ".repeat(40), 2));
    let line = &client.dms[0].preview;
    assert_eq!(line.chars().count(), 80);
    assert!(line.ends_with("word\u{2026}"), "{line}");
}

#[test]
fn a_dm_preview_should_follow_an_edit_and_a_delete_of_its_message() {
    let mut client = Client::online();
    client.dispatch("MESSAGE_CREATE", dm_message("m1", ALICE, "first", 1));
    // An edit is a patch: the id, the channel and the new text.
    client.dispatch(
        "MESSAGE_UPDATE",
        json!({ "id": "m1", "channel_id": DM, "content": "first, edited" }),
    );
    assert_eq!(client.dms[0].preview, "first, edited");
    // No list shows previews: the line stays empty.
    client.dispatch("MESSAGE_DELETE", json!({ "id": "m1", "channel_id": DM }));
    assert_eq!(client.dms[0].preview, "");
}

#[test]
fn a_deleted_preview_should_be_refilled_for_a_list_that_shows_previews() {
    let mut client = Client::online();
    let latest = ApiRequest::Extras(ExtrasRequest::LatestMessage {
        channel_id: DM.into(),
    });
    client.command(Command::Extras(ExtrasCommand::LoadDmPreviews));
    client.respond(&latest, json!([dm_message("m1", ALICE, "older", 1)]));
    client.dispatch("MESSAGE_CREATE", dm_message("m2", ALICE, "newest", 2));
    assert_eq!(client.dms[0].preview, "newest");
    // The previewed message goes: the line asks again and shows what is left.
    let fx = client.dispatch("MESSAGE_DELETE", json!({ "id": "m2", "channel_id": DM }));
    assert!(fx
        .iter()
        .any(|e| matches!(e, Effect::Http { request, .. } if *request == latest)));
    assert_eq!(client.dms[0].preview, "");
    client.respond(&latest, json!([dm_message("m1", ALICE, "older", 1)]));
    assert_eq!(client.dms[0].preview, "older");
}

#[test]
fn a_failed_dm_preview_should_be_asked_again_by_the_next_list() {
    let mut client = Client::online();
    let latest = ApiRequest::Extras(ExtrasRequest::LatestMessage {
        channel_id: DM.into(),
    });
    client.command(Command::Extras(ExtrasCommand::LoadDmPreviews));
    // A server error is not a sign-out: the line stays empty.
    client.fail(
        &latest,
        ApiError::Http {
            status: 500,
            message: String::new(),
        },
    );
    assert_eq!(client.dms[0].preview, "");
    let fx = client.command(Command::Extras(ExtrasCommand::LoadDmPreviews));
    assert!(fx
        .iter()
        .any(|e| matches!(e, Effect::Http { request, .. } if *request == latest)));
    client.respond(&latest, json!([dm_message("m1", ALICE, "back", 1)]));
    assert_eq!(client.dms[0].preview, "back");
}

#[test]
fn a_dm_preview_should_load_with_the_open_channel() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    let page = ApiRequest::Messages {
        channel_id: DM.into(),
        before: None,
    };
    client.respond(
        &page,
        json!([dm_message("m1", ME, "older", 1), dm_message("m2", ALICE, "newest", 2)]),
    );
    assert_eq!(client.dms[0].preview, "newest");
}

#[test]
fn a_dm_preview_should_load_for_a_dm_not_seen_yet_once() {
    let mut client = Client::online();
    // The read-state list names times only: nothing fills the line.
    assert_eq!(client.dms[0].preview, "");
    let latest = ApiRequest::Extras(ExtrasRequest::LatestMessage {
        channel_id: DM.into(),
    });
    // Not asked until a list that shows previews says so.
    assert!(!client.asked.iter().any(|(_, r)| *r == latest));
    let fx = client.command(Command::Extras(ExtrasCommand::LoadDmPreviews));
    assert!(fx
        .iter()
        .any(|e| matches!(e, Effect::Http { request, .. } if *request == latest)));
    client.respond(
        &latest,
        json!([dm_message("m1", ALICE, "see you at **8**", 1)]),
    );
    assert_eq!(client.dms[0].preview, "see you at 8");
    // Once per DM and session; and none for one that has a line already.
    let fx = client.command(Command::Extras(ExtrasCommand::LoadDmPreviews));
    assert!(!fx.iter().any(|e| matches!(e, Effect::Http { .. })));
}

#[test]
fn dm_notifications_should_count_on_the_dm_row() {
    let mut client = Client::online();
    client.dispatch(
        "NOTIFICATION_CREATE",
        json!({ "id": "n1", "type": "dm", "channel_id": DM, "message_id": "m_dm" }),
    );
    assert_eq!(client.dms[0].mentions, 1);
}

#[test]
fn every_unread_dm_should_count_for_the_rail() {
    let mut client = Client::online();
    let list: Vec<Value> = (0..5)
        .map(|i| {
            dm(
                &format!("dm_{i}"),
                user(&format!("u_{i}"), "u", None, "online"),
            )
        })
        .collect();
    client.reload_dms(Value::Array(list));
    let mut unread = 0;
    for i in 0..4 {
        let fx = client.dispatch(
            "MESSAGE_CREATE",
            json!({ "id": format!("m_{i}"), "channel_id": format!("dm_{i}"),
                    "author_id": format!("u_{i}"), "content": "hi",
                    "created_at": "2026-11-04T13:00:00.000Z" }),
        );
        for v in views(&fx) {
            if let ViewUpdate::DmUnread(n) = v {
                unread = *n;
            }
        }
    }
    assert_eq!(unread, 4);
}

#[test]
fn dm_channel_create_should_put_the_dm_on_top() {
    let mut client = Client::online();
    client.dispatch(
        "DM_CHANNEL_CREATE",
        dm("dm_new", user("user_fixture_bob", "bob", None, "online")),
    );
    assert_eq!(client.dms[0].id, "dm_new");
}

#[test]
fn a_message_in_an_unknown_channel_should_reload_the_dms() {
    let mut client = Client::online();
    let fx = client.dispatch(
        "MESSAGE_CREATE",
        json!({ "id": "m_x", "channel_id": "dm_unknown", "author_id": "u_x",
                "content": "hi", "created_at": "2026-11-04T13:00:00.000Z" }),
    );
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::Http {
            request: ApiRequest::Dms,
            ..
        }
    )));
}

#[test]
fn open_dm_with_a_known_recipient_should_open_it_without_a_request() {
    let mut client = Client::online();
    let fx = client.command(Command::OpenDm(ALICE.into()));
    assert!(!fx.iter().any(|e| matches!(
        e,
        Effect::Http {
            request: ApiRequest::OpenDm { .. },
            ..
        }
    )));
    assert_eq!(client.state.active_channel(), Some(DM));
}

#[test]
fn open_dm_with_someone_new_should_create_and_open_it() {
    let mut client = Client::online();
    let request = ApiRequest::OpenDm {
        user_id: "user_fixture_bob".into(),
    };
    client.command(Command::OpenDm("user_fixture_bob".into()));
    client.respond(
        &request,
        dm("dm_bob", user("user_fixture_bob", "bob", None, "online")),
    );
    assert_eq!(
        (client.state.active_channel(), client.dms[0].id.as_str()),
        (Some("dm_bob"), "dm_bob")
    );
}

#[test]
fn open_dm_should_send_the_target_user() {
    let request = ApiRequest::OpenDm {
        user_id: "u1".into(),
    };
    assert_eq!(
        (request.path(), request.body()),
        ("/api/dms".to_owned(), json!({ "target_user_id": "u1" }))
    );
}

#[test]
fn select_server_from_home_should_leave_home() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    let fx = client.command(Command::SelectServer(SERVER.into()));
    assert!(views(&fx).contains(&&ViewUpdate::Home(false)));
}

#[test]
fn a_tree_that_answers_in_home_should_not_leave_the_dm() {
    let mut client = Client::online();
    client.command(Command::SelectServer(SERVER.into()));
    client.command(Command::SelectChannel(DM.into()));
    let channels = ApiRequest::Channels {
        server_id: SERVER.into(),
    };
    client.respond(&channels, fixture("channels-response.json"));
    assert_eq!(client.state.active_channel(), Some(DM));
}

// Status

#[test]
fn set_status_should_store_broadcast_and_show_it() {
    let mut client = Client::online();
    let fx = client.command(Command::SetStatus {
        status: "dnd".into(),
        custom_status: Some(" focus ".into()),
    });
    let shown = views(&fx).into_iter().find_map(|v| match v {
        ViewUpdate::Me(me) => Some((me.status.clone(), me.custom_status.clone())),
        _ => None,
    });
    assert_eq!(shown, Some(("dnd".into(), "focus".into())));
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::Http { request: ApiRequest::SetPresence { status, custom_status }, .. }
            if status == "dnd" && custom_status.as_deref() == Some("focus")
    )));
    assert_eq!(
        frames(&fx),
        [(op(GatewayOp::PresenceUpdate), json!({ "status": "dnd" }))]
    );
}

#[test]
fn set_status_should_persist_me() {
    let mut client = Client::online();
    let fx = client.command(Command::SetStatus {
        status: "idle".into(),
        custom_status: None,
    });
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::CacheWrite { write: CacheWrite::Me(me), .. } if me.status.as_deref() == Some("idle")
    )));
}

#[test]
fn set_presence_body_should_send_null_to_clear_the_custom_status() {
    let request = ApiRequest::SetPresence {
        status: "online".into(),
        custom_status: None,
    };
    assert_eq!(
        request.body(),
        json!({ "status": "online", "custom_status": null })
    );
}

#[test]
fn set_status_should_ignore_unknown_statuses() {
    let mut client = Client::online();
    let fx = client.command(Command::SetStatus {
        status: "away".into(),
        custom_status: None,
    });
    assert!(fx.is_empty());
}

#[test]
fn ready_should_send_a_status_that_is_not_online() {
    let mut client = Client::online();
    client.command(Command::SetStatus {
        status: "offline".into(),
        custom_status: None,
    });
    client.gateway(GatewayEvent::Closed);
    let fx = client.gateway(GatewayEvent::Ready);
    assert_eq!(
        frames(&fx).first(),
        Some(&(
            op(GatewayOp::PresenceUpdate),
            json!({ "status": "offline" })
        ))
    );
}

#[test]
fn invisible_should_show_me_offline_in_the_member_panel() {
    let mut client = Client::online();
    client.dispatch("PRESENCE_LIST", json!({ "users": [{ "user_id": ME }] }));
    client.command(Command::SetStatus {
        status: "offline".into(),
        custom_status: None,
    });
    assert!(!client.member(ME).online);
}

#[test]
fn my_status_from_another_device_should_update_the_account_row() {
    let mut client = Client::online();
    let fx = client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ME, "status": "idle" }),
    );
    assert!(views(&fx)
        .iter()
        .any(|v| matches!(v, ViewUpdate::Me(me) if me.status == "idle")));
}

// The popout

#[test]
fn show_profile_should_fetch_the_full_profile() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    client.id_of(&ApiRequest::Profile {
        user_id: ALICE.into(),
    });
}

#[test]
fn show_profile_should_show_what_the_lists_know_with_roles_at_once() {
    let mut client = Client::online();
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    let view = profile(&fx).expect("profile");
    assert_eq!(
        (view.name.as_str(), view.role_names, view.role_colors),
        ("Alice", vec!["Mods".to_owned()], vec!["#ff0000".to_owned()])
    );
}

#[test]
fn the_profile_roles_should_carry_their_ids_for_the_remove_keys() {
    let mut client = Client::online();
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    let view = profile(&fx).expect("profile");
    assert_eq!(view.role_ids.len(), view.role_names.len());
    assert!(view.role_ids.iter().all(|id| !id.is_empty()));
}

#[test]
fn the_profile_answer_should_add_the_bio_and_banner() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["bio"] = json!(" hi there ");
    full["profile_banner_color"] = json!("#123456");
    let fx = client.respond(
        &ApiRequest::Profile {
            user_id: ALICE.into(),
        },
        json!({ "user": full, "mutualServers": { "count": 0, "items": [] } }),
    );
    let view = profile(&fx).expect("profile");
    assert_eq!(
        (view.bio.as_str(), view.banner_color.as_str()),
        ("hi there", "#123456")
    );
}

#[test]
fn the_profile_bio_should_carry_its_markdown_as_rich_text() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["bio"] = json!("**bold** and *soft*");
    let fx = client.respond(
        &ApiRequest::Profile {
            user_id: ALICE.into(),
        },
        json!({ "user": full, "mutualServers": { "count": 0, "items": [] } }),
    );
    let view = profile(&fx).expect("profile");
    assert_eq!(view.bio, "**bold** and *soft*");
    // The message grammar: the bold cut by family, no markers left.
    assert_eq!(
        view.bio_html,
        yap_core::markdown::to_html("**bold** and *soft*", false)
    );
    assert!(!view.bio_html.contains("**"), "{}", view.bio_html);
}

#[test]
fn a_profile_without_a_bio_should_have_no_rich_bio() {
    let mut client = Client::online();
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    assert_eq!(profile(&fx).expect("profile").bio_html, "");
}

#[test]
fn the_full_profile_should_list_mutual_friends_and_the_account_date() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["created_at"] = json!("2026-11-05T02:40:01.498Z");
    let fx = client.respond(
        &ApiRequest::Profile {
            user_id: ALICE.into(),
        },
        json!({ "user": full, "mutualServers": { "count": 0, "items": [] },
            "mutualFriends": { "count": 3, "items": [{ "id": "f1", "username": "bob", "display_name": "Bobby" }] } }),
    );
    let view = profile(&fx).expect("profile");
    let friends: Value = serde_json::from_str(&view.mutual_friends).expect("json");
    assert_eq!(
        (
            friends["count"].as_i64(),
            friends["items"][0]["name"].as_str(),
            friends["items"][0]["initial"].as_str()
        ),
        (Some(3), Some("Bobby"), Some("B"))
    );
    // Not a member with a join date here: when the account was made.
    let since: Value = serde_json::from_str(&view.member_since).expect("json");
    assert_eq!(
        (since["label"].as_str(), since["value"].as_str()),
        (Some("Account Created"), Some("Nov 5, 2026"))
    );
}

#[test]
fn a_prefetched_profile_should_open_with_its_banner_at_once() {
    let mut client = Client::online();
    client.command(Command::PrefetchProfile(ALICE.into()));
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["profile_banner_color"] = json!("#123456");
    client.respond(
        &ApiRequest::Profile {
            user_id: ALICE.into(),
        },
        json!({ "user": full, "mutualServers": { "count": 0, "items": [] } }),
    );
    // A second hover asks nothing.
    let fx = client.command(Command::PrefetchProfile(ALICE.into()));
    assert!(!fx.iter().any(|e| matches!(e, Effect::Http { .. })));
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    assert_eq!(profile(&fx).expect("profile").banner_color, "#123456");
}

#[test]
fn a_prefetch_that_lands_after_the_popout_opened_should_fill_it() {
    let mut client = Client::online();
    client.command(Command::PrefetchProfile(ALICE.into()));
    // Opening joins the prefetch that is still out; its answer fills the card.
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["bio"] = json!("early");
    let request = ApiRequest::Profile {
        user_id: ALICE.into(),
    };
    let (first, _) = *client
        .asked
        .iter()
        .find(|(_, r)| *r == request)
        .expect("prefetch asked");
    let result =
        request.decode(json!({ "user": full, "mutualServers": { "count": 0, "items": [] } }));
    let fx = client.input(Input::Http { id: first, result });
    assert_eq!(profile(&fx).expect("profile").bio, "early");
}

#[test]
fn my_own_profile_should_not_be_fetched() {
    let mut client = Client::online();
    let fx = client.command(Command::ShowProfile(Some(ME.into())));
    assert!(!fx.iter().any(|e| matches!(e, Effect::Http { .. })));
    assert!(profile(&fx).expect("profile").me);
}

#[test]
fn closing_the_profile_should_keep_the_card_while_it_animates_out() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let fx = client.command(Command::ShowProfile(None));
    // Nothing blanks the card; the popout is closed for the store.
    assert_eq!(profile(&fx), None);
    assert_eq!(client.state.profile_user(), None);
}

// The popout's cache

const ALICE_REQUEST: fn() -> ApiRequest = || ApiRequest::Profile {
    user_id: ALICE.into(),
};

fn full_alice(bio: &str) -> Value {
    let mut full = user(ALICE, "alice", Some("Alice"), "online");
    full["bio"] = json!(bio);
    json!({ "user": full,
        "mutualServers": { "count": 1, "items": [{ "id": "s1", "name": "Lab", "icon_url": null }] },
        "mutualFriends": { "count": 2, "items": [{ "id": "f1", "username": "bob", "display_name": "Bobby" }] } })
}

fn profile_asks(client: &Client) -> usize {
    client
        .asked
        .iter()
        .filter(|(_, r)| matches!(r, ApiRequest::Profile { .. }))
        .count()
}

impl Client {
    fn command_at(&mut self, command: Command, now_ms: i64) -> Vec<Effect> {
        self.input(Input::UserAt { command, now_ms })
    }
}

fn opened_and_answered(client: &mut Client, at: i64) {
    client.command_at(Command::ShowProfile(Some(ALICE.into())), at);
    client.respond(&ALICE_REQUEST(), full_alice("hello"));
}

#[test]
fn reopening_inside_a_minute_should_ask_nothing_and_paint_everything_at_once() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    assert_eq!(profile_asks(&client), 1);
    client.command_at(Command::ShowProfile(None), 2_000);
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 30_000);
    assert_eq!(profile_asks(&client), 1, "no second request");
    assert!(!fx.iter().any(|e| matches!(e, Effect::Http { .. })));
    // The same card as before: nothing to push to the UI at all.
    assert_eq!(profile(&fx), None);
    assert_eq!(client.state.profile_user(), Some(ALICE));
}

#[test]
fn a_reopened_card_should_carry_the_mutuals_and_bio_from_the_cache() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(Some("user_fixture_bob".into())), 2_000);
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    let view = profile(&fx).expect("profile");
    assert_eq!(view.bio, "hello");
    let servers: Value = serde_json::from_str(&view.mutual_servers).expect("json");
    let friends: Value = serde_json::from_str(&view.mutual_friends).expect("json");
    assert_eq!(
        (
            servers["count"].as_i64(),
            friends["items"][0]["name"].as_str()
        ),
        (Some(1), Some("Bobby"))
    );
}

#[test]
fn reopening_after_a_minute_should_paint_the_cache_and_refetch_once() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 70_000);
    assert_eq!(profile_asks(&client), 2);
    // Painted from the cache at once: it is the card already shown, so
    // nothing is pushed (and nothing blanks while the refresh is out).
    assert_eq!(profile(&fx), None);
    assert_eq!(client.state.profile_user(), Some(ALICE));
    // Hide and show again while the refresh is out: it is joined.
    client.command_at(Command::ShowProfile(None), 70_100);
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 70_200);
    assert_eq!(profile_asks(&client), 2);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("newer"));
    assert_eq!(profile(&fx).expect("profile").bio, "newer");
}

#[test]
fn a_show_should_join_a_prefetch_in_flight() {
    let mut client = Client::online();
    client.command(Command::PrefetchProfile(ALICE.into()));
    client.command(Command::ShowProfile(Some(ALICE.into())));
    client.command(Command::PrefetchProfile(ALICE.into()));
    assert_eq!(profile_asks(&client), 1);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("joined"));
    assert_eq!(profile(&fx).expect("profile").bio, "joined");
}

#[test]
fn a_failed_joined_prefetch_should_show_an_error_and_retry() {
    let mut client = Client::online();
    client.command(Command::PrefetchProfile(ALICE.into()));
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let id = client.id_of(&ALICE_REQUEST());
    let fx = client.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 500,
            message: "boom".into(),
        }),
    });
    assert!(!profile(&fx).expect("profile").load_error.is_empty());
    // Try again asks once more and the answer clears the error.
    client.command(Command::ShowProfile(Some(ALICE.into())));
    assert_eq!(profile_asks(&client), 2);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("back"));
    let view = profile(&fx).expect("profile");
    assert_eq!((view.load_error.as_str(), view.bio.as_str()), ("", "back"));
}

#[test]
fn a_failed_refresh_behind_a_painted_card_should_stay_silent() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 90_000);
    let id = client.id_of(&ALICE_REQUEST());
    let fx = client.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 500,
            message: "boom".into(),
        }),
    });
    assert_eq!(profile(&fx), None);
}

#[test]
fn a_late_answer_for_one_user_should_not_land_on_another() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let alice = client.id_of(&ALICE_REQUEST());
    client.command(Command::ShowProfile(Some("user_fixture_bob".into())));
    let result = ALICE_REQUEST().decode(full_alice("alice's bio"));
    let fx = client.input(Input::Http { id: alice, result });
    assert_eq!(client.state.profile_user(), Some("user_fixture_bob"));
    assert_eq!(profile(&fx), None);
    // It is kept for Alice, though: her card opens complete, no request.
    let asked = profile_asks(&client);
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    assert_eq!(profile_asks(&client), asked);
    assert_eq!(profile(&fx).expect("profile").bio, "alice's bio");
}

#[test]
fn a_profile_update_should_patch_the_cached_profile() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    client.dispatch(
        "USER_PROFILE_UPDATE",
        json!({ "user_id": ALICE, "display_name": "Alicia" }),
    );
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), 1);
    assert_eq!(profile(&fx).expect("profile").name, "Alicia");
}

#[test]
fn relationship_changes_should_make_cached_profiles_stale() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    client.dispatch(
        "RELATIONSHIP_REMOVE",
        json!({ "user_id": "user_fixture_bob" }),
    );
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), 2);
    // Painted from the cache meanwhile: no blank card.
    assert_eq!(profile(&fx), None);
    assert_eq!(client.state.profile_user(), Some(ALICE));
}

#[test]
fn a_relationship_change_should_refetch_only_the_card_of_that_user() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    // Someone else's: Alice's card is stale but is not asked for again now.
    client.dispatch(
        "RELATIONSHIP_REMOVE",
        json!({ "user_id": "user_fixture_bob" }),
    );
    assert_eq!(profile_asks(&client), 1);
    client.dispatch("RELATIONSHIP_REMOVE", json!({ "user_id": ALICE }));
    assert_eq!(profile_asks(&client), 2);
}

#[test]
fn a_relationship_change_should_stale_every_cached_profile_without_asking() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(Some("user_fixture_bob".into())), 1_500);
    client.respond(
        &ApiRequest::Profile {
            user_id: "user_fixture_bob".into(),
        },
        json!({ "user": user("user_fixture_bob", "bob", None, "online"),
            "mutualServers": { "count": 0, "items": [] } }),
    );
    let asked = profile_asks(&client);
    // Bob's card is open: a change for Cy marks both, asks for neither.
    client.dispatch(
        "RELATIONSHIP_REMOVE",
        json!({ "user_id": "user_fixture_cy" }),
    );
    assert_eq!(profile_asks(&client), asked);
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 2_000);
    assert_eq!(profile_asks(&client), asked + 1);
}

#[test]
fn changes_while_a_card_is_being_fetched_should_send_one_follow_up() {
    let mut client = Client::online();
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 1_000);
    assert_eq!(profile_asks(&client), 1);
    // A burst, for her and for others: joined, never a second request out.
    for n in 0..20 {
        client.dispatch(
            "GUILD_MEMBER_ADD",
            json!({ "server_id": SERVER, "roles": [],
                "user": user(&format!("user_burst_{n}"), "burst", None, "online") }),
        );
        client.dispatch(
            "GUILD_MEMBER_REMOVE",
            json!({ "server_id": SERVER, "user_id": ALICE }),
        );
        client.dispatch("RELATIONSHIP_REMOVE", json!({ "user_id": ALICE }));
    }
    assert_eq!(profile_asks(&client), 1);
    // It answers: the older answer paints, and exactly one more goes out.
    let fx = client.respond(&ALICE_REQUEST(), full_alice("older"));
    assert_eq!(profile(&fx).expect("profile").bio, "older");
    assert_eq!(profile_asks(&client), 2);
    // More changes while the follow-up is out: again joined.
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": ALICE }),
    );
    assert_eq!(profile_asks(&client), 2);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("newer"));
    assert_eq!(profile(&fx).expect("profile").bio, "newer");
    assert_eq!(profile_asks(&client), 3);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("newest"));
    assert_eq!(profile(&fx).expect("profile").bio, "newest");
    assert_eq!(profile_asks(&client), 3, "settled: nothing more is asked");
}

#[test]
fn the_older_answer_should_not_replace_the_newer_after_a_follow_up() {
    let mut client = Client::online();
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 1_000);
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": ALICE }),
    );
    client.respond(&ALICE_REQUEST(), full_alice("older"));
    client.respond(&ALICE_REQUEST(), full_alice("newer"));
    // Current and settled: a reopen inside the minute asks nothing.
    client.command_at(Command::ShowProfile(None), 2_000);
    let fx = client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), 2);
    assert_eq!(profile(&fx), None);
    assert_eq!(client.state.profile_user(), Some(ALICE));
}

#[test]
fn a_failed_answer_before_a_follow_up_should_not_fail_the_card() {
    let mut client = Client::online();
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 1_000);
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": ALICE }),
    );
    let id = client.id_of(&ALICE_REQUEST());
    let fx = client.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 500,
            message: "boom".into(),
        }),
    });
    assert_eq!(profile_asks(&client), 2, "the follow-up is on its way");
    assert_eq!(profile(&fx), None);
    let fx = client.respond(&ALICE_REQUEST(), full_alice("back"));
    assert_eq!(profile(&fx).expect("profile").bio, "back");
}

#[test]
fn a_member_leaving_should_make_only_their_cached_profile_stale() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": "user_fixture_bob" }),
    );
    client.dispatch(
        "GUILD_MEMBER_ADD",
        json!({ "server_id": SERVER, "roles": [],
            "user": user("user_fixture_dee", "dee", None, "online") }),
    );
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), 1, "Alice is still current");
    client.command_at(Command::ShowProfile(None), 3_500);
    client.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": SERVER, "user_id": ALICE }),
    );
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 4_000);
    assert_eq!(profile_asks(&client), 2);
}

#[test]
fn me_joining_a_server_should_make_every_cached_profile_stale() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.dispatch(
        "GUILD_MEMBER_ADD",
        json!({ "server_id": "srv_other", "roles": [],
            "user": user(ME, "me", Some("Fixture Me"), "online") }),
    );
    assert_eq!(profile_asks(&client), 2, "the open card refetches");
}

#[test]
fn leaving_a_server_should_make_cached_profiles_stale() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    client.dispatch("GUILD_DELETE", json!({ "id": SERVER }));
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), 2);
}

#[test]
fn the_cache_should_drop_the_least_recently_used_profile_when_full() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    for n in 0..199 {
        let id = format!("user_cached_{n}");
        client.command_at(Command::PrefetchProfile(id.clone()), 1_000);
        let request = ApiRequest::Profile {
            user_id: id.clone(),
        };
        client.respond(
            &request,
            json!({ "user": user(&id, &id, None, "online"),
                "mutualServers": { "count": 0, "items": [] } }),
        );
    }
    // Alice was used last by a show: touch her again, then overflow.
    client.command_at(Command::ShowProfile(None), 1_500);
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 1_600);
    client.command_at(Command::ShowProfile(None), 1_700);
    let id = "user_cached_extra".to_owned();
    client.command_at(Command::PrefetchProfile(id.clone()), 1_800);
    client.respond(
        &ApiRequest::Profile {
            user_id: id.clone(),
        },
        json!({ "user": user(&id, &id, None, "online"),
            "mutualServers": { "count": 0, "items": [] } }),
    );
    let asked = profile_asks(&client);
    // Alice survived; the oldest prefetch did not.
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 2_000);
    assert_eq!(profile_asks(&client), asked);
    client.command_at(Command::ShowProfile(Some("user_cached_0".into())), 2_100);
    assert_eq!(profile_asks(&client), asked + 1);
}

#[test]
fn a_hidden_card_should_not_be_re_emitted_when_nothing_changed() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    // Presence and member traffic while closed pushes no card.
    let fx = client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "idle" }),
    );
    assert_eq!(profile(&fx), None);
}

#[test]
fn another_users_card_should_replace_the_old_one_in_a_single_update() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(None), 2_000);
    let fx = client.command_at(Command::ShowProfile(Some("user_fixture_bob".into())), 3_000);
    let view = profile(&fx).expect("profile");
    assert_eq!(
        (view.user_id.as_str(), view.bio.as_str()),
        ("user_fixture_bob", "")
    );
}

#[test]
fn sign_out_should_forget_profiles_mutuals_errors_and_answers_in_flight() {
    let mut client = Client::online();
    opened_and_answered(&mut client, 1_000);
    client.command_at(Command::ShowProfile(Some("user_fixture_bob".into())), 2_000);
    let bob = client.id_of(&ApiRequest::Profile {
        user_id: "user_fixture_bob".into(),
    });
    let fx = client.command(Command::SignOut);
    assert_eq!(profile(&fx), Some(ProfileView::default()));
    client.command(Command::UseToken("tok_fixture".into()));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    // The answer for the earlier account arrives late: dropped.
    let result = ApiRequest::Profile {
        user_id: "user_fixture_bob".into(),
    }
    .decode(
        json!({ "user": user("user_fixture_bob", "bob", None, "online"),
        "mutualServers": { "count": 0, "items": [] } }),
    );
    let fx = client.input(Input::Http { id: bob, result });
    assert_eq!(profile(&fx), None);
    // Nothing cached carries over.
    let asked = profile_asks(&client);
    client.command_at(Command::ShowProfile(Some(ALICE.into())), 3_000);
    assert_eq!(profile_asks(&client), asked + 1);
}

#[test]
fn roles_should_be_pending_until_the_members_load() {
    let mut client = Client::online();
    client.command(Command::SignOut);
    client.command(Command::UseToken("tok_fixture".into()));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
    client.respond(
        &ApiRequest::Channels {
            server_id: SERVER.into(),
        },
        fixture("channels-response.json"),
    );
    let members_request = ApiRequest::Members {
        server_id: SERVER.into(),
    };
    client.id_of(&members_request);
    let fx = client.command(Command::ShowProfile(Some(ME.into())));
    assert!(profile(&fx).expect("profile").roles_pending);
    let fx = client.respond(&members_request, members());
    assert!(!profile(&fx).expect("profile").roles_pending);
}

#[test]
fn a_failed_members_load_should_end_the_roles_placeholder() {
    let mut client = Client::online();
    client.command(Command::SignOut);
    client.command(Command::UseToken("tok_fixture".into()));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
    client.respond(
        &ApiRequest::Channels {
            server_id: SERVER.into(),
        },
        fixture("channels-response.json"),
    );
    let members_request = ApiRequest::Members {
        server_id: SERVER.into(),
    };
    let id = client.id_of(&members_request);
    let fx = client.command(Command::ShowProfile(Some(ME.into())));
    assert!(profile(&fx).expect("profile").roles_pending);
    let fx = client.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 500,
            message: "boom".into(),
        }),
    });
    assert!(!profile(&fx).expect("profile").roles_pending);
}

#[test]
fn roles_should_be_known_on_the_first_frame_once_members_are_loaded() {
    let mut client = Client::online();
    let fx = client.command(Command::ShowProfile(Some(ALICE.into())));
    let view = profile(&fx).expect("profile");
    assert!(!view.roles_pending);
    assert_eq!(view.role_names, vec!["Mods".to_owned()]);
}

#[test]
fn the_popouts_role_load_should_skip_inside_a_minute_and_never_flip_back_to_loading() {
    let mut client = Client::online();
    let roles = ApiRequest::Admin(yap_core::store::AdminRequest::Roles {
        server_id: SERVER.into(),
    });
    let load = || {
        Command::Admin(yap_core::store::AdminCommand::LoadRolesIfStale {
            server_id: SERVER.into(),
        })
    };
    let asks = |client: &Client| client.asked.iter().filter(|(_, r)| *r == roles).count();
    client.command_at(load(), 1_000);
    assert_eq!(asks(&client), 1);
    // Still loading: a second open joins it.
    client.command_at(load(), 1_100);
    assert_eq!(asks(&client), 1);
    client.respond(&roles, json!([]));
    client.command_at(load(), 30_000);
    assert_eq!(asks(&client), 1, "fresh");
    // Stale: refreshed behind the list, which never reads as loading.
    let fx = client.command_at(load(), 70_000);
    assert_eq!(asks(&client), 2);
    assert!(!views(&fx)
        .iter()
        .any(|v| matches!(v, ViewUpdate::Admin(admin) if admin.roles.is_loading())));
}

#[test]
fn the_settings_pages_role_load_should_reload_every_time_behind_the_list() {
    let mut client = Client::online();
    let roles = ApiRequest::Admin(yap_core::store::AdminRequest::Roles {
        server_id: SERVER.into(),
    });
    let load = || {
        Command::Admin(yap_core::store::AdminCommand::Load {
            server_id: SERVER.into(),
            list: yap_core::store::AdminList::Roles,
        })
    };
    let asks = |client: &Client| client.asked.iter().filter(|(_, r)| *r == roles).count();
    client.command_at(load(), 1_000);
    client.respond(&roles, json!([]));
    assert_eq!(asks(&client), 1);
    // A page mounting again inside the minute asks again, the list stays
    // on screen, and a second mount while it is out joins it.
    let fx = client.command_at(load(), 2_000);
    assert_eq!(asks(&client), 2);
    assert!(!views(&fx)
        .iter()
        .any(|v| matches!(v, ViewUpdate::Admin(admin) if admin.roles.is_loading())));
    client.command_at(load(), 2_100);
    assert_eq!(asks(&client), 2);
    // The popout's load right after is current and asks nothing.
    client.respond(&roles, json!([]));
    client.command_at(
        Command::Admin(yap_core::store::AdminCommand::LoadRolesIfStale {
            server_id: SERVER.into(),
        }),
        2_200,
    );
    assert_eq!(asks(&client), 2);
}

#[test]
fn sign_out_should_empty_the_dm_list_and_the_member_panel() {
    let mut client = Client::online();
    client.command(Command::SignOut);
    assert_eq!((client.dms.len(), client.rows.len()), (0, 0));
}

#[test]
fn google_avatars_should_go_through_the_media_proxy() {
    let mut client = Client::online();
    let mut alice = user(ALICE, "alice", Some("Alice"), "online");
    alice["avatar_url"] = json!("https://lh3.googleusercontent.com/a/b=s96");
    client.reload_dms(json!([dm(DM, alice)]));
    assert_eq!(
        client.dms[0].avatar,
        "https://api.fixture.invalid/api/proxy-media?url=https%3A%2F%2Flh3.googleusercontent.com%2Fa%2Fb%3Ds96"
    );
}

#[test]
fn dm_rows_should_be_keyed_by_channel() {
    let client = Client::online();
    assert_eq!(client.dms[0].key(), DM);
}

#[test]
fn a_post_in_another_channel_should_not_clear_the_typer() {
    let mut client = Client::online();
    client.dispatch(
        "TYPING_START",
        json!({ "channel_id": TEXT, "user_id": ALICE }),
    );
    client.dispatch(
        "MESSAGE_CREATE",
        json!({ "id": "m_dm", "channel_id": DM, "author_id": ALICE,
                "content": "hi", "created_at": "2026-11-04T13:00:00.000Z" }),
    );
    assert!(client.member(ALICE).typing);
}

/// Signed in again, at Home, before any `PRESENCE_LIST` (the server sends
/// one only on `ChannelSubscribe`).
fn home_without_a_presence_list(status: &str) -> Client {
    let mut client = Client::online();
    client.command(Command::SignOut);
    client.command(Command::UseToken("tok_fixture".into()));
    client.respond(&ApiRequest::Me, fixture("user-me.json"));
    client.respond(
        &ApiRequest::Dms,
        json!([dm(DM, user(ALICE, "alice", Some("Alice"), status))]),
    );
    client
}

#[test]
fn dm_presence_should_show_the_rest_status_before_the_presence_list() {
    let client = home_without_a_presence_list("dnd");
    assert_eq!(client.dms[0].presence, "dnd");
}

#[test]
fn dm_presence_should_follow_updates_before_the_presence_list() {
    let mut client = home_without_a_presence_list("online");
    client.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "offline" }),
    );
    assert_eq!(client.dms[0].presence, "offline");
}

#[test]
fn dm_presence_should_follow_the_presence_list_once_it_arrives() {
    let mut client = home_without_a_presence_list("online");
    client.dispatch("PRESENCE_LIST", json!({ "users": [] }));
    assert_eq!(client.dms[0].presence, "offline");
}

#[test]
fn closing_a_card_for_someone_else_should_keep_the_open_one() {
    let mut client = Client::online();
    client.command(Command::ShowProfile(Some(ALICE.into())));
    let fx = client.command(Command::HideProfile(ME.into()));
    assert!(fx.is_empty());
    assert_eq!(client.state.profile_user(), Some(ALICE));
}

#[test]
fn a_server_channel_from_home_should_leave_home() {
    let mut client = Client::online();
    client.command(Command::SelectHome);
    let fx = client.command(Command::SelectChannel(TEXT.into()));
    assert!(views(&fx).contains(&&ViewUpdate::Home(false)));
}

#[test]
fn select_server_from_a_dm_should_close_the_dm_and_open_its_channel_at_once() {
    let mut client = Client::online();
    client.command(Command::SelectChannel(DM.into()));
    let fx = client.command(Command::SelectServer(SERVER.into()));
    // The server's tree is loaded: its last channel opens in the same
    // batch, before the tree's refetch answers.
    assert_eq!(client.state.active_channel(), Some(TEXT));
    assert!(views(&fx)
        .iter()
        .any(|v| matches!(v, ViewUpdate::ActiveDm(dm) if dm.user_id.is_empty())));
}
