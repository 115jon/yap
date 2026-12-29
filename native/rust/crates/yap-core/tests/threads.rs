//! Threads, pins, jump to message and the message link: request shapes as
//! the web sends them, the thread panel's rows and live updates, reply
//! counts, pinning with its permission and rollback, and the detached
//! window a jump loads (read marks, live messages, newer pages, jump to
//! present).

use std::path::PathBuf;

use serde_json::{json, Value};
use yap_core::admin::perm;
use yap_core::store::extras::{ExtrasCommand, ExtrasRequest};
use yap_core::store::view::MessageRow;
use yap_core::store::{
    message_link, reduce, ApiRequest, ApiResponse, CacheWrite, Command, Dispatch, Effect,
    GatewayEvent, Input, Method, PanelsView, PinsCommand, RequestId, State, ThreadCommand,
    ThreadRequest, ViewDiff, ViewUpdate,
};
use yap_core::ApiError;

const BASE: &str = "https://api.fixture.invalid";
const SERVER: &str = "srv_fixture";
const A: &str = "chan_a";
const B: &str = "chan_b";
const ME: &str = "user_fixture_me";
const ALICE: &str = "user_fixture_alice";

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/protocol/fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).expect("fixture");
    serde_json::from_str(&text).expect("json")
}

fn user(id: &str, username: &str) -> Value {
    json!({ "id": id, "username": username, "display_name": null, "avatar_url": null })
}

/// A message by Alice (or me), `minute` minutes past noon.
fn msg(channel: &str, id: &str, author: &str, minute: u32) -> Value {
    json!({
        "id": id, "channel_id": channel, "author_id": author,
        "author": user(author, if author == ME { "me" } else { "alice" }),
        "content": format!("text of {id}"), "is_pinned": false,
        "created_at": format!("2026-11-04T12:{minute:02}:00.000Z"),
        "attachments": [], "embeds": [],
    })
}

fn reply(channel: &str, id: &str, author: &str, minute: u32, parent: &str) -> Value {
    let mut message = msg(channel, id, author, minute);
    message["reply_to_id"] = json!(parent);
    message
}

fn tree() -> Value {
    json!({
        "categories": [],
        "channels": [
            { "id": A, "server_id": SERVER, "name": "general", "channel_type": "text",
              "category_id": null, "position": 0 },
            { "id": B, "server_id": SERVER, "name": "random", "channel_type": "text",
              "category_id": null, "position": 1 },
        ],
    })
}

fn members(my_permissions: i64) -> Value {
    let role = |id: &str, permissions: i64| {
        json!({ "id": id, "name": id, "color": null, "permissions": permissions,
                "position": 0, "is_default": false })
    };
    json!([
        { "user": user(ME, "me"), "roles": [role("r_me", my_permissions)] },
        { "user": user(ALICE, "alice"), "roles": [role("r_alice", 0)] },
    ])
}

fn page(messages: Vec<Value>, more: bool) -> Value {
    json!({ "messages": messages, "hasMoreBefore": more, "hasMoreAfter": false })
}

/// m1..m3 in A: m1 by Alice, m2 my reply to it, m3 Alice's.
fn three() -> Vec<Value> {
    vec![
        msg(A, "m1", ALICE, 0),
        reply(A, "m2", ME, 1, "m1"),
        msg(A, "m3", ALICE, 2),
    ]
}

fn threads(request: ThreadRequest) -> ApiRequest {
    ApiRequest::Threads(request)
}

#[derive(Clone, Default)]
struct Seen {
    rows: Vec<MessageRow>,
    thread: Vec<MessageRow>,
    pins: Vec<MessageRow>,
    panels: PanelsView,
    jumps: Vec<String>,
    newer: (bool, bool),
}

#[derive(Clone)]
struct Client {
    state: State,
    asked: Vec<(RequestId, ApiRequest)>,
    seen: Seen,
}

impl Client {
    fn input(&mut self, input: Input) -> Vec<Effect> {
        let fx = reduce(&mut self.state, input);
        for effect in &fx {
            match effect {
                Effect::Http { id, request, .. } => self.asked.push((*id, request.clone())),
                Effect::View(update) => self.see(update),
                _ => {}
            }
        }
        // The server takes a read at once: these tests count them.
        for effect in &fx {
            if let Effect::Http { id, request, .. } = effect {
                if matches!(request, ApiRequest::MarkRead { .. }) {
                    let result = request.decode(json!({}));
                    let more = reduce(&mut self.state, Input::Http { id: *id, result });
                    assert!(more.is_empty(), "{more:?}");
                }
            }
        }
        fx
    }

    fn see(&mut self, update: &ViewUpdate) {
        let seen = &mut self.seen;
        let apply = |diff: &ViewDiff<MessageRow>, rows: &mut Vec<MessageRow>| {
            assert!(diff.clone().apply(rows), "{diff:?}");
        };
        match update {
            ViewUpdate::Messages(diff) => apply(diff, &mut seen.rows),
            ViewUpdate::ThreadMessages(diff) => apply(diff, &mut seen.thread),
            ViewUpdate::PinnedMessages(diff) => apply(diff, &mut seen.pins),
            ViewUpdate::Panels(view) => seen.panels = (**view).clone(),
            ViewUpdate::JumpTo(id) => seen.jumps.push(id.clone()),
            ViewUpdate::Newer { loading, more } => seen.newer = (*loading, *more),
            _ => {}
        }
    }

    fn command(&mut self, command: Command) -> Vec<Effect> {
        self.input(Input::User(command))
    }

    fn last(&self, pick: impl Fn(&ApiRequest) -> bool) -> Option<(RequestId, ApiRequest)> {
        self.asked.iter().rev().find(|(_, r)| pick(r)).cloned()
    }

    fn asked_for(&self, request: &ApiRequest) -> bool {
        self.asked.iter().any(|(_, r)| r == request)
    }

    fn respond(&mut self, request: &ApiRequest, body: Value) -> Vec<Effect> {
        let (id, _) = self
            .last(|r| r == request)
            .unwrap_or_else(|| panic!("no {request:?} in {:#?}", self.asked));
        let result = request.decode(body);
        self.input(Input::Http { id, result })
    }

    fn fail(&mut self, request: &ApiRequest, status: u16) -> Vec<Effect> {
        let (id, _) = self.last(|r| r == request).expect("asked");
        let result = Err(ApiError::Http {
            status,
            message: "nope".into(),
        });
        self.input(Input::Http { id, result })
    }

    fn dispatch(&mut self, event: &str, data: Value) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        let dispatch = Dispatch::decode(event, data).expect("decodes");
        self.input(Input::Gateway {
            session,
            event: GatewayEvent::Dispatch(dispatch),
        })
    }

    /// Signed in, channel A open with `messages`, members loaded with my
    /// role's `permissions`, read states answered, the list at its end.
    fn online(messages: Vec<Value>, permissions: i64) -> Self {
        Self::online_in(tree(), messages, permissions)
    }

    /// `online` with [`three`], allowed to manage messages in A itself too.
    fn moderator() -> Self {
        let mut tree = tree();
        tree["channels"][0]["permissions"] = json!(perm::MANAGE_MESSAGES);
        Self::online_in(tree, three(), perm::MANAGE_MESSAGES)
    }

    fn online_in(tree: Value, messages: Vec<Value>, permissions: i64) -> Self {
        let mut client = Self {
            state: State::new(BASE),
            asked: Vec::new(),
            seen: Seen::default(),
        };
        client.command(Command::UseToken("tok_fixture".into()));
        client.respond(&ApiRequest::Me, fixture("user-me.json"));
        client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
        let channels = ApiRequest::Channels {
            server_id: SERVER.into(),
        };
        client.respond(&channels, tree);
        client.respond(&messages_of(A), page(messages, true));
        let members_request = ApiRequest::Members {
            server_id: SERVER.into(),
        };
        client.respond(&members_request, members(permissions));
        client.respond(
            &ApiRequest::ReadStates,
            json!({ "read_states": [], "last_messages": [] }),
        );
        client.respond(&ApiRequest::Notifications, json!({ "notifications": [] }));
        let session = client.state.session().expect("session").id;
        client.input(Input::Gateway {
            session,
            event: GatewayEvent::Ready,
        });
        client.command(Command::SetAtBottom(true));
        client
    }

    fn row(&self, id: &str) -> &MessageRow {
        self.seen
            .rows
            .iter()
            .find(|r| r.id == id)
            .unwrap_or_else(|| panic!("no row {id}"))
    }

    fn ids(rows: &[MessageRow]) -> Vec<&str> {
        rows.iter().map(|r| r.id.as_str()).collect()
    }

    fn open_thread(&mut self, root: &str, replies: Vec<Value>) {
        self.command(Command::Thread(ThreadCommand::Open(root.into())));
        let root_message = self
            .state
            .messages()
            .and_then(|log| log.get(root))
            .map(|m| serde_json::to_value(m).expect("encodes"))
            .unwrap_or_else(|| msg(A, root, ALICE, 0));
        let body = json!({ "root": root_message, "replies": replies, "reply_count": 0 });
        self.respond(&thread_of(root), body);
    }

    fn mark_reads(&self) -> usize {
        self.asked
            .iter()
            .filter(|(_, r)| matches!(r, ApiRequest::MarkRead { .. }))
            .count()
    }
}

fn messages_of(channel: &str) -> ApiRequest {
    ApiRequest::Messages {
        channel_id: channel.into(),
        before: None,
    }
}

fn thread_of(root: &str) -> ApiRequest {
    threads(ThreadRequest::Thread {
        channel_id: A.into(),
        message_id: root.into(),
    })
}

fn pins_of(channel: &str) -> ApiRequest {
    threads(ThreadRequest::Pins {
        channel_id: channel.into(),
    })
}

fn set_pin(id: &str, pinned: bool) -> ApiRequest {
    threads(ThreadRequest::SetPin {
        channel_id: A.into(),
        message_id: id.into(),
        pinned,
    })
}

fn around(channel: &str, id: &str) -> ApiRequest {
    threads(ThreadRequest::Around {
        channel_id: channel.into(),
        message_id: id.into(),
    })
}

fn jump(channel: &str, id: &str) -> Command {
    Command::JumpToMessage {
        channel_id: channel.into(),
        message_id: id.into(),
    }
}

/// A window around `old5` in A: old1..old9, more after it.
fn window(more_after: bool) -> Value {
    let messages: Vec<Value> = (1..=9)
        .map(|i| msg(A, &format!("old{i}"), ALICE, i))
        .collect();
    json!({ "messages": messages, "hasMoreBefore": true, "hasMoreAfter": more_after })
}

/// Channel A jumped to `old5`, the window detached.
fn detached() -> Client {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "old5"));
    client.respond(&around(A, "old5"), window(true));
    client
}

// Request shapes

#[test]
fn thread_request_should_ask_for_the_root_by_message_id() {
    let request = ThreadRequest::Thread {
        channel_id: A.into(),
        message_id: "m1".into(),
    };
    assert_eq!(
        (request.method(), request.path()),
        (
            Method::Get,
            "/api/channels/chan_a/thread?message_id=m1".into()
        )
    );
}

#[test]
fn pin_request_should_put_the_message_id_and_flag() {
    let request = ThreadRequest::SetPin {
        channel_id: A.into(),
        message_id: "m1".into(),
        pinned: true,
    };
    assert_eq!(
        (request.method(), request.path(), request.body()),
        (
            Method::Put,
            "/api/channels/chan_a/pins".into(),
            json!({ "message_id": "m1", "pinned": true })
        )
    );
}

#[test]
fn around_request_should_carry_only_the_message_id() {
    let request = ThreadRequest::Around {
        channel_id: A.into(),
        message_id: "m 1".into(),
    };
    assert_eq!(request.path(), "/api/channels/chan_a/messages?around=m%201");
}

#[test]
fn after_request_should_encode_the_cursor_with_a_limit_of_50() {
    let request = ThreadRequest::After {
        channel_id: A.into(),
        after: "2026-11-04T12:00:00.000Z|m1".into(),
    };
    assert_eq!(
        request.path(),
        "/api/channels/chan_a/messages?after=2026-11-04T12%3A00%3A00.000Z%7Cm1&limit=50"
    );
}

#[test]
fn message_link_should_match_the_web_format() {
    assert_eq!(
        message_link("https://yap.example/", Some(SERVER), A, "m1"),
        "https://yap.example/chat/srv_fixture/chan_a?message=m1"
    );
}

#[test]
fn message_link_outside_a_server_should_use_at_me() {
    assert_eq!(
        message_link("https://yap.example", None, "dm_1", "m1"),
        "https://yap.example/chat/%40me/dm_1?message=m1"
    );
}

#[test]
fn message_unpin_should_decode_its_id() {
    let dispatch = Dispatch::decode(
        "MESSAGE_UNPIN",
        json!({ "id": "m1", "channel_id": A, "is_pinned": false }),
    );
    assert!(matches!(dispatch, Some(Dispatch::MessageUnpin(e)) if e.id == "m1"));
}

// Reply counts

#[test]
fn a_page_should_carry_reply_counts() {
    let mut root = msg(A, "m1", ALICE, 0);
    root["reply_count"] = json!(4);
    let client = Client::online(vec![root], 0);
    assert_eq!(client.row("m1").reply_count, 4);
}

#[test]
fn a_live_reply_should_bump_its_parents_count() {
    let mut client = Client::online(three(), 0);
    client.dispatch("MESSAGE_CREATE", reply(A, "m4", ALICE, 3, "m1"));
    assert_eq!(client.row("m1").reply_count, 1);
}

#[test]
fn a_deleted_reply_should_lower_its_parents_count() {
    let mut root = msg(A, "m1", ALICE, 0);
    root["reply_count"] = json!(1);
    let mut client = Client::online(vec![root, reply(A, "m2", ME, 1, "m1")], 0);
    client.dispatch("MESSAGE_DELETE", json!({ "id": "m2", "channel_id": A }));
    assert_eq!(client.row("m1").reply_count, 0);
}

#[test]
fn our_reply_should_count_once_after_its_echo() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Send {
        content: "hi".into(),
        reply_to_id: Some("m1".into()),
        nonce: "n1".into(),
        sent_at: "2026-11-04T12:05:00.000Z".into(),
    });
    let mut echo = reply(A, "m9", ME, 5, "m1");
    echo["nonce"] = json!("n1");
    client.dispatch("MESSAGE_CREATE", echo);
    assert_eq!(client.row("m1").reply_count, 1);
}

// The thread panel

#[test]
fn a_thread_should_show_its_root_then_the_replies() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "m2", ME, 1, "m1")]);
    assert_eq!(Client::ids(&client.seen.thread), ["m1", "m2"]);
}

#[test]
fn thread_rows_should_hide_the_reply_quote() {
    let mut client = Client::online(three(), 0);
    let mut answer = reply(A, "m2", ME, 1, "m1");
    answer["reply_to"] = json!({ "id": "m1", "content": "text of m1", "author_id": ALICE });
    client.open_thread("m1", vec![answer]);
    assert_eq!(client.seen.thread[1].reply_id, "");
}

#[test]
fn replies_by_one_author_within_five_minutes_should_group() {
    let mut client = Client::online(three(), 0);
    client.open_thread(
        "m1",
        vec![
            reply(A, "r1", ME, 1, "m1"),
            reply(A, "r2", ME, 3, "m1"),
            reply(A, "r3", ME, 9, "m1"),
        ],
    );
    let grouped: Vec<bool> = client.seen.thread.iter().map(|r| r.grouped).collect();
    assert_eq!(grouped, [false, false, true, false]);
}

#[test]
fn a_thread_should_count_its_replies() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "m2", ME, 1, "m1")]);
    assert_eq!(client.seen.panels.thread_replies, 1);
}

#[test]
fn a_failed_thread_load_should_say_why() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Thread(ThreadCommand::Open("m1".into())));
    client.fail(&thread_of("m1"), 500);
    assert_eq!(
        client.seen.panels.thread_error,
        "Unable to load this thread. Try again in a moment."
    );
}

#[test]
fn a_live_reply_should_append_to_the_open_thread() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.dispatch("MESSAGE_CREATE", reply(A, "m4", ALICE, 3, "m1"));
    assert_eq!(Client::ids(&client.seen.thread), ["m1", "m4"]);
}

#[test]
fn a_message_that_is_not_a_reply_should_stay_out_of_the_thread() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 3));
    assert_eq!(Client::ids(&client.seen.thread), ["m1"]);
}

#[test]
fn a_deleted_reply_should_leave_the_thread() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "m2", ME, 1, "m1")]);
    client.dispatch("MESSAGE_DELETE", json!({ "id": "m2", "channel_id": A }));
    assert_eq!(Client::ids(&client.seen.thread), ["m1"]);
}

#[test]
fn an_edit_should_reach_a_thread_row() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "r1", ALICE, 1, "m1")]);
    client.dispatch(
        "MESSAGE_UPDATE",
        json!({ "id": "r1", "channel_id": A, "content": "changed", "updated_at": "2026-11-04T13:00:00.000Z" }),
    );
    assert_eq!(client.seen.thread[1].body, "changed");
}

/// Only the thread had the reply: the channel opened since is not written.
#[test]
fn a_refused_reaction_in_the_thread_writes_no_other_channel() {
    let mut c = thread_only_reply();
    c.command(Command::ToggleReaction {
        message_id: "r9".into(),
        emoji: "+1".into(),
    });
    c.command(Command::SelectChannel(B.into()));
    let react = ApiRequest::React {
        channel_id: A.into(),
        message_id: "r9".into(),
        emoji: "+1".into(),
        add: true,
    };
    let fx = c.fail(&react, 500);
    let written = fx.iter().any(|e| matches!(e, Effect::CacheWrite { .. }));
    assert!(!written, "{fx:?}");
}

#[test]
fn a_reaction_should_reach_a_thread_row() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "r1", ALICE, 1, "m1")]);
    client.dispatch(
        "REACTION_ADD",
        json!({ "message_id": "r1", "channel_id": A, "user_id": ALICE, "emoji": "+1" }),
    );
    assert!(!client.seen.thread[1].reactions.is_empty());
}

fn thread_send(content: &str) -> Command {
    Command::Thread(ThreadCommand::Send {
        content: content.into(),
        nonce: "t1".into(),
        sent_at: "2026-11-04T12:30:00.000Z".into(),
    })
}

fn thread_post() -> ApiRequest {
    ApiRequest::SendMessage {
        channel_id: A.into(),
        content: "hello".into(),
        reply_to_id: Some("m1".into()),
        nonce: "t1".into(),
        attachment_ids: Vec::new(),
        nsfw_attachment_ids: Vec::new(),
    }
}

#[test]
fn a_thread_reply_should_post_with_the_root_as_reply_to_id() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.command(thread_send("  hello "));
    assert!(client.asked_for(&thread_post()));
}

#[test]
fn a_thread_reply_should_show_pending_at_once() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.command(thread_send("hello"));
    assert!(client.seen.thread[1].pending);
}

#[test]
fn a_failed_thread_reply_should_drop_its_row() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.command(thread_send("hello"));
    client.fail(&thread_post(), 500);
    assert_eq!(Client::ids(&client.seen.thread), ["m1"]);
}

#[test]
fn the_echo_should_take_the_pending_thread_rows_place() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![]);
    client.command(thread_send("hello"));
    let mut echo = reply(A, "m9", ME, 30, "m1");
    echo["nonce"] = json!("t1");
    client.dispatch("MESSAGE_CREATE", echo);
    assert_eq!(Client::ids(&client.seen.thread), ["m1", "m9"]);
}

#[test]
fn closing_the_thread_should_empty_its_rows() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "m2", ME, 1, "m1")]);
    client.command(Command::Thread(ThreadCommand::Close));
    assert!(client.seen.thread.is_empty());
}

// Pins

#[test]
fn manage_messages_should_allow_pinning() {
    let client = Client::online(three(), perm::MANAGE_MESSAGES);
    assert!(client.seen.panels.can_pin);
}

#[test]
fn a_plain_member_should_not_pin() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "m1".into(),
        pinned: true,
    }));
    assert!(!client.asked_for(&set_pin("m1", true)));
}

#[test]
fn pinning_should_put_the_pin_and_show_the_glyph_at_once() {
    let mut client = Client::online(three(), perm::MANAGE_MESSAGES);
    client.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "m1".into(),
        pinned: true,
    }));
    assert!(client.asked_for(&set_pin("m1", true)) && client.row("m1").pinned);
}

#[test]
fn a_refused_pin_should_be_undone() {
    let mut client = Client::online(three(), perm::MANAGE_MESSAGES);
    client.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "m1".into(),
        pinned: true,
    }));
    client.fail(&set_pin("m1", true), 400);
    assert!(!client.row("m1").pinned);
}

#[test]
fn a_refused_unpin_should_put_it_back_on_the_list() {
    let mut pinned = msg(A, "m1", ALICE, 0);
    pinned["is_pinned"] = json!(true);
    let mut client = Client::online(vec![pinned.clone()], perm::MANAGE_MESSAGES);
    client.command(Command::Pins(PinsCommand::Open));
    client.respond(&pins_of(A), json!([pinned]));
    client.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "m1".into(),
        pinned: false,
    }));
    client.fail(&set_pin("m1", false), 500);
    assert_eq!(Client::ids(&client.seen.pins), ["m1"]);
}

#[test]
fn pins_should_load_once_per_channel() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Pins(PinsCommand::Open));
    client.respond(&pins_of(A), json!([]));
    client.command(Command::Pins(PinsCommand::Open));
    let asked = client
        .asked
        .iter()
        .filter(|(_, r)| *r == pins_of(A))
        .count();
    assert_eq!(asked, 1);
}

#[test]
fn a_pin_dispatch_should_add_the_message_newest_first() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Pins(PinsCommand::Open));
    let mut old = msg(A, "m1", ALICE, 0);
    old["is_pinned"] = json!(true);
    client.respond(&pins_of(A), json!([old]));
    let mut pinned = msg(A, "m3", ALICE, 2);
    pinned["is_pinned"] = json!(true);
    client.dispatch("MESSAGE_PIN", pinned);
    assert_eq!(Client::ids(&client.seen.pins), ["m3", "m1"]);
}

#[test]
fn a_pin_dispatch_should_flag_the_row() {
    let mut client = Client::online(three(), 0);
    let mut pinned = msg(A, "m3", ALICE, 2);
    pinned["is_pinned"] = json!(true);
    client.dispatch("MESSAGE_PIN", pinned);
    assert!(client.row("m3").pinned);
}

#[test]
fn an_unpin_dispatch_should_take_it_off_the_list() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Pins(PinsCommand::Open));
    let mut old = msg(A, "m1", ALICE, 0);
    old["is_pinned"] = json!(true);
    client.respond(&pins_of(A), json!([old]));
    client.dispatch(
        "MESSAGE_UNPIN",
        json!({ "id": "m1", "channel_id": A, "is_pinned": false }),
    );
    assert!(client.seen.pins.is_empty());
}

#[test]
fn a_pin_in_another_channel_should_stay_off_the_list() {
    let mut client = Client::online(three(), 0);
    client.command(Command::Pins(PinsCommand::Open));
    client.respond(&pins_of(A), json!([]));
    let mut pinned = msg(B, "b1", ALICE, 2);
    pinned["is_pinned"] = json!(true);
    client.dispatch("MESSAGE_PIN", pinned);
    assert!(client.seen.pins.is_empty());
}

// Jump to message

#[test]
fn jumping_to_a_loaded_message_should_highlight_it_without_a_request() {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "m2"));
    assert!(client.seen.jumps == ["m2"] && !client.asked_for(&around(A, "m2")));
}

#[test]
fn jumping_to_an_unloaded_message_should_ask_for_its_window() {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "old5"));
    assert!(client.asked_for(&around(A, "old5")));
}

#[test]
fn the_window_should_replace_the_list_and_highlight_the_message() {
    let client = detached();
    assert!(
        Client::ids(&client.seen.rows).first() == Some(&"old1") && client.seen.jumps == ["old5"]
    );
}

#[test]
fn a_window_short_of_the_end_should_detach_the_list() {
    let client = detached();
    assert_eq!(client.seen.newer, (false, true));
}

#[test]
fn a_detached_list_should_not_mark_read_at_its_end() {
    let mut client = detached();
    let before = client.mark_reads();
    client.command(Command::SetAtBottom(true));
    assert_eq!(client.mark_reads(), before);
}

#[test]
fn a_detached_list_should_not_append_live_messages() {
    let mut client = detached();
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 30));
    assert!(!client.seen.rows.iter().any(|r| r.id == "m4"));
}

#[test]
fn a_live_message_in_a_detached_window_should_not_mark_read() {
    let mut client = detached();
    let before = client.mark_reads();
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 30));
    assert_eq!(client.mark_reads(), before);
}

#[test]
fn a_live_reply_in_a_detached_window_should_bump_a_loaded_parent() {
    let mut client = detached();
    assert_eq!(client.row("old5").reply_count, 0);
    client.dispatch("MESSAGE_CREATE", reply(A, "m4", ALICE, 30, "old5"));
    assert!(client.row("old5").reply_count == 1 && !client.seen.rows.iter().any(|r| r.id == "m4"));
}

#[test]
fn a_detached_window_should_not_reach_the_cache() {
    let mut client = detached();
    let edit = json!({ "id": "old5", "channel_id": A, "content": "changed" });
    let fx = client.dispatch("MESSAGE_UPDATE", edit);
    let wrote = fx.iter().any(|e| {
        matches!(
            e,
            Effect::CacheWrite {
                write: CacheWrite::Messages { .. },
                ..
            }
        )
    });
    assert!(!wrote);
}

fn after_old9() -> ApiRequest {
    threads(ThreadRequest::After {
        channel_id: A.into(),
        after: "2026-11-04T12:09:00.000Z|old9".into(),
    })
}

#[test]
fn load_newer_should_ask_after_the_windows_newest_message() {
    let mut client = detached();
    client.command(Command::LoadNewer);
    assert!(client.asked_for(&after_old9()));
}

#[test]
fn the_newest_page_should_attach_the_list_and_mark_it_read() {
    let mut client = detached();
    client.command(Command::SetAtBottom(true));
    client.command(Command::LoadNewer);
    let before = client.mark_reads();
    let rest = json!({ "messages": [msg(A, "m4", ALICE, 30)], "hasMoreAfter": false });
    client.respond(&after_old9(), rest);
    assert!(client.seen.newer == (false, false) && client.mark_reads() > before);
}

#[test]
fn jump_to_present_should_load_the_newest_page_in_place_of_the_window() {
    let mut client = detached();
    client.command(Command::JumpToPresent);
    client.respond(&messages_of(A), page(three(), true));
    assert_eq!(Client::ids(&client.seen.rows), ["m1", "m2", "m3"]);
}

#[test]
fn jump_to_present_should_end_a_mark_unread() {
    let mut client = detached();
    client.command(Command::Extras(
        yap_core::store::extras::ExtrasCommand::MarkUnread("old5".into()),
    ));
    let (_, unread) = client
        .last(|r| matches!(r, ApiRequest::Extras(_)))
        .expect("a Mark unread request");
    let held = client.state.read_at(A).expect("a mark").to_owned();
    client.respond(&unread, json!({ "channel_id": A, "last_read_at": held }));
    client.command(Command::JumpToPresent);
    client.respond(&messages_of(A), page(three(), true));
    client.command(Command::SetAtBottom(true));
    let before = client.mark_reads();
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 40));
    assert_eq!(client.mark_reads(), before + 1);
    assert_eq!(client.state.read_at(A), Some("2026-11-04T12:40:00.000Z"));
}

#[test]
fn jumping_into_another_channel_should_open_it_then_jump() {
    let mut client = Client::online(three(), 0);
    client.command(jump(B, "b2"));
    client.respond(
        &messages_of(B),
        page(vec![msg(B, "b1", ALICE, 0), msg(B, "b2", ALICE, 1)], false),
    );
    assert!(client.state.active_channel() == Some(B) && client.seen.jumps == ["b2"]);
}

#[test]
fn jumping_into_an_unknown_channel_should_say_it_is_not_available() {
    let mut client = Client::online(three(), 0);
    let fx = client.command(jump("chan_nowhere", "m1"));
    assert!(fx.contains(&Effect::View(ViewUpdate::Notice(
        "That channel isn't available".into()
    ))));
    assert_eq!(client.state.active_channel(), Some(A));
}

#[test]
fn a_reply_quote_jump_outside_the_page_should_use_the_window() {
    let mut client = Client::online(three(), 0);
    client.command(jump(B, "old"));
    client.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 0)], true));
    assert!(client.asked_for(&around(B, "old")));
}

#[test]
fn a_detached_send_should_go_back_to_the_newest_page() {
    let mut client = detached();
    client.command(Command::Send {
        content: "hi".into(),
        reply_to_id: None,
        nonce: "n2".into(),
        sent_at: "2026-11-04T12:40:00.000Z".into(),
    });
    assert!(client.asked_for(&messages_of(A)));
}

#[test]
fn the_window_answer_should_decode_both_flags() {
    let request = around(A, "old5");
    let decoded = request.decode(window(true));
    assert!(matches!(
        decoded,
        Ok(ApiResponse::Threads(
            yap_core::store::ThreadResponse::Window {
                has_more_before: true,
                has_more_after: true,
                ..
            }
        ))
    ));
}

// The thread's own replies: edit, delete and react from the panel when the
// open list has not loaded them

/// Thread m1 open with m2 (also in the list) and r9, ours and in the
/// thread only.
fn thread_only_reply() -> Client {
    let mut client = Client::online(three(), 0);
    client.open_thread(
        "m1",
        vec![reply(A, "m2", ME, 1, "m1"), reply(A, "r9", ME, 9, "m1")],
    );
    client
}

fn edit_of(id: &str, content: &str) -> ApiRequest {
    ApiRequest::EditMessage {
        channel_id: A.into(),
        message_id: id.into(),
        content: content.into(),
    }
}

fn edit(id: &str, content: &str) -> Command {
    Command::EditMessage {
        message_id: id.into(),
        content: content.into(),
    }
}

fn delete_of(id: &str) -> ApiRequest {
    ApiRequest::DeleteMessage {
        channel_id: A.into(),
        message_id: id.into(),
    }
}

fn thumbs_up(id: &str) -> Command {
    Command::ToggleReaction {
        message_id: id.into(),
        emoji: "+1".into(),
    }
}

fn thread_row<'a>(client: &'a Client, id: &str) -> Option<&'a MessageRow> {
    client.seen.thread.iter().find(|r| r.id == id)
}

#[test]
fn editing_a_thread_only_reply_should_patch_it_on_the_server() {
    let mut client = thread_only_reply();
    client.command(edit("r9", "fixed"));
    assert!(client.asked_for(&edit_of("r9", "fixed")));
}

#[test]
fn editing_a_thread_only_reply_should_show_at_once() {
    let mut client = thread_only_reply();
    client.command(edit("r9", "fixed"));
    assert_eq!(
        thread_row(&client, "r9").map(|r| r.body.as_str()),
        Some("fixed")
    );
}

fn confirmed_edit(id: &str, revision: i64, text: &str) -> Value {
    json!({"id":id, "channel_id":A, "content":text, "content_revision":revision,
           "updated_at":"2026-11-04T12:12:00.000Z"})
}

#[test]
fn second_edit_shows_immediately_and_a_refusal_restores_the_confirmed_text() {
    for id in ["m2", "r9"] {
        let mut c = thread_only_reply();
        c.command(edit(id, "first"));
        c.respond(&edit_of(id, "first"), confirmed_edit(id, 1, "first"));
        let check = |c: &Client, text: &str| {
            assert_eq!(thread_row(c, id).unwrap().body, text);
            if id == "m2" {
                assert_eq!(c.row(id).body, text);
                let row = c.state.messages().unwrap().get(id).unwrap();
                assert_eq!(row.content_revision, Some(1));
                assert_eq!(row.updated_at.as_deref(), Some("2026-11-04T12:12:00.000Z"));
            } else {
                assert!(c.state.messages().unwrap().get(id).is_none());
            }
        };
        check(&c, "first");
        c.command(edit(id, "second"));
        check(&c, "second");
        let fx = c.fail(&edit_of(id, "second"), 403);
        check(&c, "first");
        assert!(fx
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Notice(_)))));
    }
}

/// The thread's read misses another device's edit and lands after the
/// delete: only the row being deleted holds the newer text.
#[test]
fn a_refused_edit_restores_the_newer_text_of_a_refused_delete() {
    let mut c = Client::online(vec![msg(A, "m1", ME, 0)], 0);
    c.dispatch("MESSAGE_UPDATE", confirmed_edit("m1", 1, "elsewhere"));
    c.command(Command::Thread(ThreadCommand::Open("m1".into())));
    c.command(Command::DeleteMessage("m1".into()));
    let body = json!({ "root": msg(A, "m1", ME, 0), "replies": [], "reply_count": 0 });
    c.respond(&thread_of("m1"), body);
    assert_eq!(thread_row(&c, "m1").unwrap().body, "text of m1");
    c.command(edit("m1", "unsaved"));
    c.fail(&delete_of("m1"), 500);
    assert_eq!(c.row("m1").body, "unsaved");
    c.fail(&edit_of("m1", "unsaved"), 500);
    assert_eq!(c.row("m1").body, "elsewhere");
}

/// The echo of a send can come after the answer to an edit of it.
#[test]
fn a_late_echo_does_not_bring_the_text_before_an_edit_back() {
    let mut c = thread_only_reply();
    c.command(edit("m2", "mine"));
    c.respond(&edit_of("m2", "mine"), confirmed_edit("m2", 1, "mine"));
    c.dispatch("MESSAGE_CREATE", reply(A, "m2", ME, 1, "m1"));
    let row = c.state.messages().unwrap().get("m2").unwrap();
    assert_eq!(row.content_revision, Some(1));
    assert_eq!(c.row("m2").body, "mine");
    assert_eq!(thread_row(&c, "m2").unwrap().body, "mine");
    // The same for a reply that only the thread has so far.
    c.command(edit("r9", "mine"));
    c.respond(&edit_of("r9", "mine"), confirmed_edit("r9", 1, "mine"));
    c.dispatch("MESSAGE_CREATE", reply(A, "r9", ME, 9, "m1"));
    assert_eq!(thread_row(&c, "r9").unwrap().body, "mine");
    assert_eq!(c.row("r9").body, "mine");
}

/// The thread brings the first edit's saved text before its answer: the list
/// still shows the second one.
#[test]
fn a_second_edit_shows_in_the_list_when_the_thread_is_newer() {
    let mut c = thread_only_reply();
    c.command(edit("m2", "one"));
    c.command(Command::Thread(ThreadCommand::Open("m1".into())));
    let mut saved = reply(A, "m2", ME, 1, "m1");
    saved["content"] = json!("one");
    saved["content_revision"] = json!(1);
    let body = json!({ "root": msg(A, "m1", ALICE, 0), "replies": [saved], "reply_count": 1 });
    c.respond(&thread_of("m1"), body);
    c.command(edit("m2", "two"));
    assert_eq!(c.row("m2").body, "two");
    assert_eq!(thread_row(&c, "m2").unwrap().body, "two");
}

/// The thread is opened again during an edit, and its read is older.
#[test]
fn a_thread_older_than_an_answered_edit_keeps_the_edit() {
    let mut c = thread_only_reply();
    c.command(edit("r9", "mine"));
    c.command(Command::Thread(ThreadCommand::Open("m1".into())));
    c.respond(&edit_of("r9", "mine"), confirmed_edit("r9", 1, "mine"));
    let body = json!({ "root": msg(A, "m1", ALICE, 0),
                       "replies": [reply(A, "r9", ME, 9, "m1")], "reply_count": 1 });
    c.respond(&thread_of("m1"), body);
    assert_eq!(thread_row(&c, "r9").unwrap().body, "mine");
}

/// A jump's window with our pinned message, the pins open, and an edit of it
/// in flight.
fn editing_a_pin() -> Client {
    let mut c = Client::online(three(), perm::MANAGE_MESSAGES);
    let mut old = msg(A, "old", ME, 0);
    old["is_pinned"] = json!(true);
    c.command(Command::Pins(PinsCommand::Open));
    c.respond(&pins_of(A), json!([old]));
    c.command(jump(A, "old"));
    let window = json!({ "messages": [old], "hasMoreBefore": true, "hasMoreAfter": true });
    c.respond(&around(A, "old"), window);
    c.command(edit("old", "one"));
    assert_eq!(c.seen.pins[0].body, "one");
    c
}

/// The list leaves the pinned message before the edits are answered.
#[test]
fn the_pins_follow_an_edit_the_list_no_longer_has() {
    let mut c = editing_a_pin();
    c.command(edit("old", "two"));
    c.command(Command::JumpToPresent);
    c.respond(&messages_of(A), page(three(), true));
    assert!(c.state.messages().unwrap().get("old").is_none());
    assert_eq!(c.seen.pins[0].body, "two");
    // The server's text, not only ours; the waiting edit stays shown.
    c.respond(&edit_of("old", "one"), confirmed_edit("old", 1, "one!"));
    assert_eq!(c.seen.pins[0].body, "two");
    c.fail(&edit_of("old", "two"), 500);
    assert_eq!(c.seen.pins[0].body, "one!");
}

#[test]
fn pins_kept_for_another_channel_do_not_keep_a_refused_edit() {
    let mut c = editing_a_pin();
    c.command(Command::SelectChannel(B.into()));
    c.command(Command::Pins(PinsCommand::Open));
    c.fail(&edit_of("old", "one"), 500);
    c.command(Command::SelectChannel(A.into()));
    c.command(Command::Pins(PinsCommand::Open));
    assert!(c.seen.pins.iter().all(|pin| pin.body != "one"));
}

/// The edit is refused while the unpin still waits for its answer.
#[test]
fn a_refused_unpin_does_not_bring_a_refused_edit_back() {
    let mut c = editing_a_pin();
    c.command(Command::JumpToPresent);
    c.respond(&messages_of(A), page(three(), true));
    c.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "old".into(),
        pinned: false,
    }));
    c.fail(&edit_of("old", "one"), 500);
    c.fail(&set_pin("old", false), 500);
    assert_eq!(c.seen.pins[0].body, "text of old");
}

/// Alice's pinned message, which only the pins have, with its unpin in flight.
fn unpinning() -> Client {
    let mut c = Client::online(three(), perm::MANAGE_MESSAGES);
    let mut old = msg(A, "old", ALICE, 0);
    old["is_pinned"] = json!(true);
    c.command(Command::Pins(PinsCommand::Open));
    c.respond(&pins_of(A), json!([old]));
    c.command(Command::Pins(PinsCommand::SetPinned {
        message_id: "old".into(),
        pinned: false,
    }));
    assert!(c.seen.pins.is_empty());
    c
}

#[test]
fn a_refused_unpin_comes_back_with_the_newest_text() {
    let mut c = unpinning();
    c.dispatch("MESSAGE_UPDATE", confirmed_edit("old", 2, "newest"));
    // An older update can come late.
    c.dispatch("MESSAGE_UPDATE", confirmed_edit("old", 1, "older"));
    c.fail(&set_pin("old", false), 500);
    assert_eq!(Client::ids(&c.seen.pins), ["old"]);
    assert_eq!(c.seen.pins[0].body, "newest");
    assert!(c.seen.pins[0].pinned);
}

#[test]
fn a_refused_unpin_does_not_bring_a_deleted_message_back() {
    // Another message's delete changes nothing.
    for (deleted, pins) in [("old", &[][..]), ("m3", &["old"][..])] {
        let mut c = unpinning();
        c.dispatch("MESSAGE_DELETE", json!({ "id": deleted, "channel_id": A }));
        c.fail(&set_pin("old", false), 500);
        assert_eq!(Client::ids(&c.seen.pins), pins, "{deleted}");
    }
}

/// Our reply, which only the thread has, as the pins' answer lists it.
fn pinned_reply(text: &str, revision: i64) -> Value {
    let mut pin = reply(A, "r9", ME, 9, "m1");
    pin["is_pinned"] = json!(true);
    pin["content"] = json!(text);
    pin["content_revision"] = json!(revision);
    pin
}

/// The pins were read before the edit was saved.
#[test]
fn pins_older_than_an_answered_edit_keep_the_edit() {
    let mut c = thread_only_reply();
    c.command(Command::Pins(PinsCommand::Open));
    c.command(edit("r9", "mine"));
    c.respond(&edit_of("r9", "mine"), confirmed_edit("r9", 1, "mine"));
    c.respond(&pins_of(A), json!([pinned_reply("before", 0)]));
    assert_eq!(c.seen.pins[0].body, "mine");
}

/// Only the pins have the text another device saved during the edit.
#[test]
fn a_refused_edit_restores_the_newer_text_of_the_pins() {
    let mut c = thread_only_reply();
    c.command(edit("r9", "mine"));
    c.command(Command::Pins(PinsCommand::Open));
    c.respond(&pins_of(A), json!([pinned_reply("elsewhere", 1)]));
    assert_eq!(c.seen.pins[0].body, "mine");
    c.fail(&edit_of("r9", "mine"), 500);
    assert_eq!(c.seen.pins[0].body, "elsewhere");
}

#[test]
fn an_older_row_in_the_list_does_not_replace_the_pins_text() {
    let mut row = msg(A, "m1", ME, 0);
    row["is_pinned"] = json!(true);
    let mut c = Client::online(vec![row.clone()], 0);
    c.command(Command::Pins(PinsCommand::Open));
    row["content"] = json!("newer");
    row["content_revision"] = json!(1);
    c.respond(&pins_of(A), json!([row]));
    assert_eq!(c.seen.pins[0].body, "newer");
}

#[test]
fn second_edit_uses_the_current_revision_until_the_server_confirms_it() {
    let mut c = thread_only_reply();
    c.dispatch("MESSAGE_UPDATE", confirmed_edit("m2", 3, "first"));
    c.command(edit("m2", "second"));
    c.dispatch("MESSAGE_UPDATE", confirmed_edit("m2", 2, "stale"));
    assert_eq!(c.row("m2").body, "second");
    c.respond(
        &edit_of("m2", "second"),
        confirmed_edit("m2", 4, "accepted"),
    );
    assert_eq!(c.row("m2").body, "accepted");
    assert_eq!(thread_row(&c, "m2").unwrap().body, "accepted");
    assert_eq!(
        c.state
            .messages()
            .unwrap()
            .get("m2")
            .unwrap()
            .content_revision,
        Some(4)
    );
}

#[test]
fn second_edit_refusal_preserves_live_changes() {
    for changed in [true, false] {
        let mut c = thread_only_reply();
        c.dispatch("MESSAGE_UPDATE", confirmed_edit("m2", 1, "first"));
        c.command(edit("m2", "second"));
        if changed {
            c.dispatch("MESSAGE_UPDATE", confirmed_edit("m2", 2, "elsewhere"));
        }
        c.dispatch(
            "REACTION_ADD",
            json!({"channel_id":A,"message_id":"m2","user_id":ALICE,"emoji":"+1"}),
        );
        c.fail(&edit_of("m2", "second"), 403);
        let row = c.state.messages().unwrap().get("m2").unwrap();
        assert_eq!(row.content, if changed { "elsewhere" } else { "first" });
        assert_eq!(thread_row(&c, "m2").unwrap().body, row.content);
        assert_eq!(row.reactions.len(), 1);
    }
}

#[test]
fn an_edit_in_flight_shows_the_same_text_in_the_list_and_the_thread() {
    // As a reply, then as the root of its own thread.
    for root in ["m1", "m2"] {
        for first_saved in [true, false] {
            let mut c = Client::online(three(), 0);
            c.command(edit("m2", "one"));
            // The thread loads during the flight, with the server's text.
            let mut old = msg(A, "m2", ME, 1);
            old["content_revision"] = json!(0);
            if root == "m1" {
                old["reply_to_id"] = json!("m1");
                c.open_thread("m1", vec![old]);
            } else {
                c.command(Command::Thread(ThreadCommand::Open("m2".into())));
                let body = json!({ "root": old, "replies": [], "reply_count": 0 });
                c.respond(&thread_of("m2"), body);
            }
            let check = |c: &Client, text: &str| {
                assert_eq!(c.row("m2").body, text, "list, thread of {root}");
                assert_eq!(thread_row(c, "m2").expect("m2").body, text, "of {root}");
            };
            check(&c, "one");
            c.command(edit("m2", "two"));
            check(&c, "two");
            if first_saved {
                c.dispatch("MESSAGE_UPDATE", confirmed_edit("m2", 1, "one"));
                check(&c, "two");
                c.respond(&edit_of("m2", "one"), confirmed_edit("m2", 1, "one"));
            } else {
                c.fail(&edit_of("m2", "one"), 500);
            }
            check(&c, "two");
            c.fail(&edit_of("m2", "two"), 500);
            check(&c, if first_saved { "one" } else { "text of m2" });
        }
    }
}

/// A was left with m2 in its list, and is opened again by a jump.
#[test]
fn an_edit_after_a_jump_does_not_bring_a_deleted_row_back() {
    for deleted_here in [true, false] {
        let mut c = Client::online(three(), 0);
        c.command(Command::SelectChannel(B.into()));
        c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 0)], false));
        c.command(jump(A, "m2"));
        c.respond(&messages_of(A), page(three(), false));
        c.command(edit("m2", "one"));
        assert_eq!(c.row("m2").body, "one");
        if deleted_here {
            c.command(Command::DeleteMessage("m2".into()));
        } else {
            c.dispatch("MESSAGE_DELETE", json!({ "id": "m2", "channel_id": A }));
        }
        assert_eq!(Client::ids(&c.seen.rows), ["m1", "m3"]);
        c.respond(&edit_of("m2", "one"), confirmed_edit("m2", 1, "one"));
        assert_eq!(Client::ids(&c.seen.rows), ["m1", "m3"]);
    }
}

#[test]
fn a_refused_thread_edit_should_put_the_old_text_back() {
    let mut client = thread_only_reply();
    client.command(edit("r9", "fixed"));
    client.fail(&edit_of("r9", "fixed"), 500);
    assert_eq!(
        thread_row(&client, "r9").map(|r| r.body.as_str()),
        Some("text of r9")
    );
}

#[test]
fn a_refused_thread_edit_should_not_add_the_reply_to_the_list() {
    let mut client = thread_only_reply();
    client.command(edit("r9", "fixed"));
    client.fail(&edit_of("r9", "fixed"), 500);
    assert_eq!(Client::ids(&client.seen.rows), ["m1", "m2", "m3"]);
}

#[test]
fn another_persons_thread_reply_should_not_be_edited() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "r8", ALICE, 8, "m1")]);
    client.command(edit("r8", "mine now"));
    assert!(!client.asked_for(&edit_of("r8", "mine now")));
}

#[test]
fn deleting_a_thread_only_reply_should_delete_it_on_the_server() {
    let mut client = thread_only_reply();
    client.command(Command::DeleteMessage("r9".into()));
    assert!(client.asked_for(&delete_of("r9")));
}

#[test]
fn deleting_a_thread_only_reply_should_take_it_out_of_the_thread() {
    let mut client = thread_only_reply();
    client.command(Command::DeleteMessage("r9".into()));
    assert_eq!(Client::ids(&client.seen.thread), ["m1", "m2"]);
}

#[test]
fn deleting_a_thread_only_reply_should_lower_the_roots_count_once() {
    let mut root = msg(A, "m1", ALICE, 0);
    root["reply_count"] = json!(2);
    let mut client = Client::online(vec![root, reply(A, "m2", ME, 1, "m1")], 0);
    client.open_thread(
        "m1",
        vec![reply(A, "m2", ME, 1, "m1"), reply(A, "r9", ME, 9, "m1")],
    );
    client.command(Command::DeleteMessage("r9".into()));
    client.dispatch("MESSAGE_DELETE", json!({ "id": "r9", "channel_id": A }));
    assert_eq!(client.row("m1").reply_count, 1);
}

#[test]
fn a_refused_thread_delete_should_put_the_reply_back() {
    let mut client = thread_only_reply();
    client.command(Command::DeleteMessage("r9".into()));
    client.fail(&delete_of("r9"), 500);
    assert_eq!(Client::ids(&client.seen.thread), ["m1", "m2", "r9"]);
}

#[test]
fn a_refused_thread_delete_should_leave_the_list_alone() {
    let mut client = thread_only_reply();
    client.command(Command::DeleteMessage("r9".into()));
    client.fail(&delete_of("r9"), 500);
    assert_eq!(Client::ids(&client.seen.rows), ["m1", "m2", "m3"]);
}

#[test]
fn another_persons_thread_reply_should_need_manage_messages_to_delete() {
    let mut client = Client::online(three(), 0);
    client.open_thread("m1", vec![reply(A, "r8", ALICE, 8, "m1")]);
    client.command(Command::DeleteMessage("r8".into()));
    assert!(!client.asked_for(&delete_of("r8")));
}

#[test]
fn a_thread_reaction_should_show_at_once() {
    let mut client = thread_only_reply();
    client.command(thumbs_up("r9"));
    assert!(thread_row(&client, "r9").is_some_and(|r| r.reactions.contains("+1")));
}

#[test]
fn a_thread_reaction_echo_should_change_nothing() {
    let mut client = thread_only_reply();
    client.command(thumbs_up("r9"));
    let shown = thread_row(&client, "r9").map(|r| r.reactions.clone());
    client.dispatch(
        "REACTION_ADD",
        json!({ "message_id": "r9", "channel_id": A, "user_id": ME, "emoji": "+1" }),
    );
    assert_eq!(
        thread_row(&client, "r9").map(|r| r.reactions.clone()),
        shown
    );
}

#[test]
fn a_refused_thread_reaction_should_be_taken_back() {
    let mut client = thread_only_reply();
    client.command(thumbs_up("r9"));
    let react = ApiRequest::React {
        channel_id: A.into(),
        message_id: "r9".into(),
        emoji: "+1".into(),
        add: true,
    };
    client.fail(&react, 500);
    assert!(thread_row(&client, "r9").is_some_and(|r| !r.reactions.contains("+1")));
}

/// Alice's and my +1 on `id`, with the list of who reacted open.
fn thumbs_from_both(client: &mut Client, id: &str) {
    for user in [ALICE, ME] {
        client.dispatch(
            "REACTION_ADD",
            json!({ "message_id": id, "channel_id": A, "user_id": user, "emoji": "+1" }),
        );
    }
    client.command(Command::Extras(ExtrasCommand::ShowReactions {
        message_id: id.into(),
        emoji: None,
    }));
}

fn remove_alices(client: &mut Client) -> Vec<Effect> {
    client.command(Command::Extras(ExtrasCommand::RemoveReaction {
        emoji: "+1".into(),
        user_id: ALICE.into(),
    }))
}

fn removal_of_alices(id: &str) -> ApiRequest {
    ApiRequest::Extras(ExtrasRequest::RemoveReaction {
        channel_id: A.into(),
        message_id: id.into(),
        emoji: "+1".into(),
        target_user_id: ALICE.into(),
    })
}

/// The people the open list names after `fx`, when it changed.
fn named(fx: &[Effect]) -> Option<Vec<String>> {
    fx.iter().rev().find_map(|e| match e {
        Effect::View(ViewUpdate::Extras(view)) => {
            let people = view.reactions.people.iter();
            Some(people.map(|p| p.user_id.clone()).collect())
        }
        _ => None,
    })
}

/// The +1 on `id`: how many, and whether mine is one of them.
fn thumbs(rows: &[MessageRow], id: &str) -> (i64, bool) {
    let row = rows.iter().find(|r| r.id == id).expect("a row");
    let chips: Vec<Value> = serde_json::from_str(&row.reactions).expect("chips");
    let chip = chips.iter().find(|c| c["emoji"] == "+1").expect("a chip");
    (chip["count"].as_i64().unwrap(), chip["mine"] == true)
}

/// r9 is only in the thread, m2 in the list and the thread.
#[test]
fn a_moderator_removal_reaches_every_copy_and_a_refusal_puts_it_back() {
    for id in ["r9", "m2"] {
        for refused in [false, true] {
            let mut c = Client::moderator();
            c.open_thread(
                "m1",
                vec![reply(A, "m2", ME, 1, "m1"), reply(A, "r9", ALICE, 9, "m1")],
            );
            thumbs_from_both(&mut c, id);
            assert_eq!(thumbs(&c.seen.thread, id), (2, true));
            let fx = remove_alices(&mut c);
            assert_eq!(named(&fx), Some(vec![ME.to_owned()]), "{id}");
            // Mine is the one left.
            assert_eq!(thumbs(&c.seen.thread, id), (1, true), "{id}");
            if refused {
                let fx = c.fail(&removal_of_alices(id), 500);
                let people = named(&fx).expect("the list changed");
                assert!(people.contains(&ALICE.to_owned()) && people.contains(&ME.to_owned()));
            } else {
                c.respond(&removal_of_alices(id), json!({}));
            }
            let after = (if refused { 2 } else { 1 }, true);
            assert_eq!(thumbs(&c.seen.thread, id), after, "{id}");
            if id == "m2" {
                assert_eq!(thumbs(&c.seen.rows, id), after);
            }
        }
    }
}

#[test]
fn a_second_removal_of_the_same_reaction_sends_nothing() {
    for id in ["r9", "m2"] {
        let mut c = Client::moderator();
        c.open_thread("m1", vec![reply(A, "r9", ALICE, 9, "m1")]);
        thumbs_from_both(&mut c, id);
        let sent = |c: &Client| {
            let removal = removal_of_alices(id);
            c.asked.iter().filter(|(_, r)| *r == removal).count()
        };
        remove_alices(&mut c);
        remove_alices(&mut c);
        assert_eq!(sent(&c), 1, "{id}: in flight");
        c.respond(&removal_of_alices(id), json!({}));
        remove_alices(&mut c);
        assert_eq!(sent(&c), 1, "{id}: answered");
        // Someone who reacted again can be removed again.
        c.dispatch(
            "REACTION_ADD",
            json!({ "message_id": id, "channel_id": A, "user_id": ALICE, "emoji": "+1" }),
        );
        remove_alices(&mut c);
        assert_eq!(sent(&c), 2, "{id}: reacted again");
    }
}

/// My +1 on `id`, everywhere the client keeps the message.
fn my_chip(client: &Client, id: &str) -> bool {
    let mut copies = Vec::new();
    let open = client.state.messages().filter(|log| log.channel_id == A);
    if let Some(message) = open.and_then(|log| log.get(id)) {
        copies.push(!message.reactions.is_empty());
    }
    if let Some(message) = client.state.warm().get(A).and_then(|e| e.log.get(id)) {
        copies.push(!message.reactions.is_empty());
    }
    if let Some(row) = thread_row(client, id) {
        copies.push(row.reactions.contains("+1"));
    }
    assert!(!copies.is_empty(), "no copy of {id}");
    assert!(copies.iter().all(|on| *on == copies[0]), "{id}: {copies:?}");
    copies[0]
}

fn my_reaction_event(client: &mut Client, id: &str, add: bool) {
    let event = if add {
        "REACTION_ADD"
    } else {
        "REACTION_REMOVE"
    };
    client.dispatch(
        event,
        json!({ "message_id": id, "channel_id": A, "user_id": ME, "emoji": "+1" }),
    );
}

/// The reactions `fx` sends: the request, and whether it adds.
fn reactions_sent(fx: &[Effect]) -> Vec<(RequestId, bool)> {
    let sent = fx.iter().filter_map(|e| match e {
        Effect::Http {
            id,
            request: ApiRequest::React { add, .. },
            ..
        } => Some((*id, *add)),
        _ => None,
    });
    sent.collect()
}

fn answer_reaction(client: &mut Client, id: RequestId, taken: bool) -> Vec<Effect> {
    let result = if taken {
        Ok(ApiResponse::Done)
    } else {
        Err(ApiError::Network("offline".into()))
    };
    client.input(Input::Http { id, result })
}

/// One chip, its server, and what is on the way between them.
#[derive(Clone)]
struct ChipWorld {
    client: Client,
    id: &'static str,
    /// Everything but the toggles happens with another channel open.
    kept: bool,
    server: bool,
    /// Not handled yet. `None`: the client gave it up already.
    sent: Vec<(Option<RequestId>, bool)>,
    answers: Vec<(RequestId, bool)>,
    events: Vec<bool>,
    toggles: usize,
    timeouts: usize,
    story: Vec<String>,
}

impl ChipWorld {
    fn then(&self, step: String, act: impl FnOnce(&mut Self)) -> Self {
        let mut next = self.clone();
        next.story.push(step);
        act(&mut next);
        next
    }

    fn toggle(&mut self) {
        self.toggles -= 1;
        if self.kept {
            self.client.command(Command::SelectChannel(A.into()));
        }
        let wish = !my_chip(&self.client, self.id);
        let fx = self.client.command(thumbs_up(self.id));
        self.send(&fx);
        assert_eq!(my_chip(&self.client, self.id), wish, "{:?}", self.story);
        if self.kept {
            self.client.command(Command::SelectChannel(B.into()));
        }
    }

    fn send(&mut self, fx: &[Effect]) {
        let sent = reactions_sent(fx).into_iter();
        self.sent.extend(sent.map(|(id, add)| (Some(id), add)));
    }

    /// The server says nothing when it removes what is not there.
    fn take(&mut self, at: usize) {
        let (id, add) = self.sent.remove(at);
        if add || self.server {
            self.events.push(add);
        }
        self.server = add;
        self.answers.extend(id.map(|id| (id, true)));
    }

    /// Every way on from here. With nothing left on the way, the chip is
    /// what the server has. Returns how often that happened.
    fn explore(&self) -> usize {
        let mut nexts = Vec::new();
        if self.toggles > 0 {
            nexts.push(self.then("toggle".into(), Self::toggle));
        }
        for (at, (id, add)) in self.sent.iter().enumerate() {
            nexts.push(self.then(format!("taken {add}"), |w| w.take(at)));
            let Some(id) = *id else { continue };
            nexts.push(self.then(format!("refused {add}"), |w| {
                w.sent.remove(at);
                w.answers.push((id, false));
            }));
            if self.timeouts > 0 {
                nexts.push(self.then(format!("times out {add}"), |w| {
                    w.timeouts -= 1;
                    w.sent[at].0 = None;
                    w.answers.push((id, false));
                }));
            }
        }
        for (at, (id, taken)) in self.answers.iter().enumerate() {
            nexts.push(self.then(format!("answer {taken}"), |w| {
                w.answers.remove(at);
                let fx = answer_reaction(&mut w.client, *id, *taken);
                w.send(&fx);
            }));
        }
        if let Some(add) = self.events.first() {
            nexts.push(self.then(format!("event {add}"), |w| {
                w.events.remove(0);
                my_reaction_event(&mut w.client, w.id, *add);
            }));
        }
        let mut ends = 0;
        if self.sent.is_empty() && self.answers.is_empty() && self.events.is_empty() {
            let shown = my_chip(&self.client, self.id);
            assert_eq!(
                shown, self.server,
                "{} kept {}: {:?}",
                self.id, self.kept, self.story
            );
            ends = 1;
        }
        ends + nexts.iter().map(Self::explore).sum::<usize>()
    }
}

/// m3 is only in the list, r9 only in the thread.
fn chip_worlds(toggles: usize, timeouts: usize) -> Vec<ChipWorld> {
    let mut worlds = Vec::new();
    for (id, kept) in [("m3", false), ("m3", true), ("r9", false)] {
        for on in [false, true] {
            let mut client = thread_only_reply();
            if on {
                my_reaction_event(&mut client, id, true);
            }
            if kept {
                client.command(Command::SelectChannel(B.into()));
            }
            worlds.push(ChipWorld {
                client,
                id,
                kept,
                server: on,
                sent: Vec::new(),
                answers: Vec::new(),
                events: Vec::new(),
                toggles,
                timeouts,
                story: vec![format!("starts {on}")],
            });
        }
    }
    worlds
}

#[test]
fn a_chip_ends_as_the_server_has_it_whatever_the_order() {
    for world in chip_worlds(3, 0) {
        assert!(world.explore() > 100);
    }
}

#[test]
fn a_chip_ends_as_the_server_has_it_after_a_timeout() {
    for world in chip_worlds(2, 1) {
        assert!(world.explore() > 100);
    }
}

#[test]
fn only_the_newest_toggle_goes_out_after_the_answer() {
    // How often it is toggled, whether the server takes the first, what follows.
    let cases = [
        (1, true, None),
        (1, false, None),
        (2, true, Some(false)),
        (2, false, None),
        (3, true, None),
        (3, false, Some(true)),
    ];
    for (toggles, taken, follows) in cases {
        let mut c = Client::online(three(), 0);
        let first = reactions_sent(&c.command(thumbs_up("m3")));
        assert_eq!(first.len(), 1);
        for _ in 1..toggles {
            assert_eq!(reactions_sent(&c.command(thumbs_up("m3"))), []);
        }
        let fx = answer_reaction(&mut c, first[0].0, taken);
        let sent = reactions_sent(&fx);
        let sent = sent.iter().map(|(_, add)| *add);
        assert!(sent.eq(follows), "{toggles} toggles, taken {taken}");
        let shown = follows.unwrap_or(taken);
        assert_eq!(my_chip(&c, "m3"), shown, "{toggles} toggles, taken {taken}");
    }
}

/// An event of the first toggle, or from another device, is not shown while
/// the newest wish waits.
#[test]
fn an_event_does_not_change_a_chip_with_a_toggle_in_flight() {
    let mut c = Client::online(three(), 0);
    c.command(thumbs_up("m3"));
    c.command(thumbs_up("m3"));
    my_reaction_event(&mut c, "m3", true);
    assert!(!my_chip(&c, "m3"));
}

#[test]
fn a_removal_on_another_device_during_a_toggle_counts() {
    for taken in [true, false] {
        // Added here, then taken off there.
        let mut c = Client::online(three(), 0);
        let on = reactions_sent(&c.command(thumbs_up("m3")));
        my_reaction_event(&mut c, "m3", true);
        my_reaction_event(&mut c, "m3", false);
        answer_reaction(&mut c, on[0].0, taken);
        assert!(!my_chip(&c, "m3"), "added, taken {taken}");
        // Taken off here and there.
        my_reaction_event(&mut c, "m3", true);
        let off = reactions_sent(&c.command(thumbs_up("m3")));
        my_reaction_event(&mut c, "m3", false);
        answer_reaction(&mut c, off[0].0, taken);
        assert!(!my_chip(&c, "m3"), "removed, taken {taken}");
    }
}

/// The page can be from before or after the server took the toggle.
#[test]
fn a_page_during_a_toggle_leaves_the_chip_right() {
    for case in 0..8 {
        let [on, in_page, taken] = [1, 2, 4].map(|bit| case & bit != 0);
        if !taken && in_page != on {
            continue;
        }
        let mut c = Client::online(three(), 0);
        if on {
            my_reaction_event(&mut c, "m3", true);
        }
        reconnect(&mut c);
        let sent = reactions_sent(&c.command(thumbs_up("m3")));
        let mut rows = three();
        if in_page {
            rows[2]["reactions"] = json!([{ "emoji": "+1", "count": 1, "users": [ME] }]);
        }
        c.respond(&messages_of(A), page(rows, true));
        answer_reaction(&mut c, sent[0].0, taken);
        let server = if taken { !on } else { on };
        assert_eq!(
            my_chip(&c, "m3"),
            server,
            "on {on} page {in_page} taken {taken}"
        );
    }
}

/// A page read before the toggle takes the chip away until something about
/// the chip is heard: its event, or the answer that sends the next wish.
#[test]
fn a_chip_a_page_took_away_comes_back_before_the_last_answer() {
    let mut c = Client::online(three(), 0);
    reconnect(&mut c);
    c.command(thumbs_up("m3"));
    c.respond(&messages_of(A), page(three(), true));
    my_reaction_event(&mut c, "m3", true);
    assert!(my_chip(&c, "m3"));

    let mut c = Client::online(three(), 0);
    reconnect(&mut c);
    let first = reactions_sent(&c.command(thumbs_up("m3")));
    c.command(thumbs_up("m3"));
    let mut rows = three();
    rows[2]["reactions"] = json!([{ "emoji": "+1", "count": 1, "users": [ME] }]);
    c.respond(&messages_of(A), page(rows, true));
    let fx = answer_reaction(&mut c, first[0].0, true);
    let next = reactions_sent(&fx);
    assert!(!my_chip(&c, "m3"));
    // Not confirmed yet: the disk does not get it.
    let written = |e: &Effect| {
        matches!(
            e,
            Effect::CacheWrite {
                write: CacheWrite::Messages { .. },
                ..
            }
        )
    };
    assert!(!fx.iter().any(written));
    answer_reaction(&mut c, next[0].0, true);
    assert!(!my_chip(&c, "m3"));
}

#[test]
fn someone_who_reacts_again_during_their_removal_stays() {
    for id in ["r9", "m2"] {
        let mut c = Client::moderator();
        c.open_thread(
            "m1",
            vec![reply(A, "m2", ME, 1, "m1"), reply(A, "r9", ALICE, 9, "m1")],
        );
        thumbs_from_both(&mut c, id);
        remove_alices(&mut c);
        for event in ["REACTION_REMOVE", "REACTION_ADD"] {
            c.dispatch(
                event,
                json!({ "message_id": id, "channel_id": A, "user_id": ALICE, "emoji": "+1" }),
            );
            assert_eq!(thumbs(&c.seen.thread, id), (1, true), "{id} {event}");
        }
        c.respond(&removal_of_alices(id), json!({}));
        assert_eq!(thumbs(&c.seen.thread, id), (2, true), "{id}");
    }
}

#[test]
fn two_chips_on_a_message_do_not_wait_for_each_other() {
    let mut c = Client::online(three(), 0);
    let fire = Command::ToggleReaction {
        message_id: "m3".into(),
        emoji: "🔥".into(),
    };
    let first = reactions_sent(&c.command(thumbs_up("m3")));
    let second = reactions_sent(&c.command(fire));
    assert_eq!((first.len(), second.len()), (1, 1));
    answer_reaction(&mut c, first[0].0, false);
    let log = c.state.messages().unwrap();
    let reactions = &log.get("m3").unwrap().reactions;
    let chips: Vec<&str> = reactions.iter().map(|r| r.emoji.as_str()).collect();
    assert_eq!(chips, ["🔥"]);
}

#[test]
fn a_waiting_toggle_goes_with_its_message_but_not_with_its_channel() {
    for (id, deleted) in [("m3", true), ("r9", true), ("m3", false), ("r9", false)] {
        let mut c = thread_only_reply();
        let first = reactions_sent(&c.command(thumbs_up(id)));
        c.command(thumbs_up(id));
        if deleted {
            c.dispatch("MESSAGE_DELETE", json!({ "channel_id": A, "id": id }));
        } else {
            c.command(Command::SelectChannel(B.into()));
        }
        let fx = answer_reaction(&mut c, first[0].0, true);
        let sent = reactions_sent(&fx).len();
        assert_eq!(sent, usize::from(!deleted), "{id} deleted {deleted}");
    }
}

#[test]
fn a_waiting_toggle_goes_with_the_session() {
    for unauthorized in [true, false] {
        let mut c = Client::online(three(), 0);
        let first = reactions_sent(&c.command(thumbs_up("m3")));
        c.command(thumbs_up("m3"));
        let fx = if unauthorized {
            let id = first[0].0;
            let result = Err(ApiError::Unauthorized);
            c.input(Input::Http { id, result })
        } else {
            c.command(Command::SignOut);
            answer_reaction(&mut c, first[0].0, true)
        };
        assert_eq!(reactions_sent(&fx), [], "401 {unauthorized}");
        assert!(c.state.session().is_none());
    }
}

// The member list's Threads tab

fn thread_list(channel: &str) -> ApiRequest {
    threads(ThreadRequest::ChannelThreads {
        channel_id: channel.into(),
    })
}

/// 2026-11-04T13:00:00Z.
const ONE_PM: i64 = 1_793_797_200_000;

fn list_threads() -> Command {
    Command::Thread(ThreadCommand::List { now_ms: ONE_PM })
}

fn summary(id: &str, replies: i64, last_minute: u32) -> Value {
    json!({
        "id": id, "content": format!("starter {id}"),
        "author": { "id": ALICE, "username": "alice", "display_name": "Alice A", "avatar_url": "/a.png" },
        "reply_count": replies,
        "last_reply_at": format!("2026-11-04 12:{last_minute:02}:00"),
        "created_at": "2026-11-04 12:00:00",
    })
}

#[test]
fn the_threads_tab_should_ask_for_the_channels_threads() {
    let request = ThreadRequest::ChannelThreads {
        channel_id: A.into(),
    };
    assert_eq!(
        (request.method(), request.path()),
        (Method::Get, "/api/channels/chan_a/threads".into())
    );
}

#[test]
fn showing_the_threads_tab_should_load_the_open_channels_threads() {
    let mut client = Client::online(three(), 0);
    client.command(list_threads());
    assert!(client.asked_for(&thread_list(A)));
}

#[test]
fn the_threads_tab_should_show_each_starter_with_its_replies() {
    let mut client = Client::online(three(), 0);
    client.command(list_threads());
    client.respond(
        &thread_list(A),
        json!({ "threads": [summary("m1", 3, 30)] }),
    );
    let row = &client.seen.panels.threads[0];
    assert_eq!(
        (
            row.author.as_str(),
            row.initials.as_str(),
            row.avatar.as_str(),
            row.replies,
            row.last_reply.as_str()
        ),
        (
            "Alice A",
            "AA",
            "https://api.fixture.invalid/a.png",
            3,
            "30m ago"
        )
    );
}

#[test]
fn the_threads_tab_should_be_loading_while_it_asks() {
    let mut client = Client::online(three(), 0);
    client.command(list_threads());
    assert!(client.seen.panels.threads_loading);
}

#[test]
fn a_failed_threads_tab_should_say_why() {
    let mut client = Client::online(three(), 0);
    client.command(list_threads());
    client.fail(&thread_list(A), 500);
    assert_eq!(
        client.seen.panels.threads_error,
        "Unable to load threads. Try again in a moment."
    );
}

#[test]
fn an_answer_for_another_channel_should_not_fill_the_threads_tab() {
    let mut client = Client::online(three(), 0);
    client.command(list_threads());
    client.command(Command::OpenChannel {
        server_id: Some(SERVER.into()),
        channel_id: B.into(),
    });
    client.command(list_threads());
    client.respond(
        &thread_list(A),
        json!({ "threads": [summary("m1", 3, 30)] }),
    );
    assert!(client.seen.panels.threads.is_empty());
}

// Where each channel was left (useChatArea.ts scroll restore)

fn restores(fx: &[Effect]) -> Vec<&str> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(ViewUpdate::ScrollRestore(id)) => Some(id.as_str()),
            _ => None,
        })
        .collect()
}

fn scroll_writes(fx: &[Effect]) -> Vec<(&str, &str)> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::CacheWrite {
                write:
                    CacheWrite::Scroll {
                        channel_id,
                        message_id,
                    },
                ..
            } => Some((channel_id.as_str(), message_id.as_str())),
            _ => None,
        })
        .collect()
}

#[test]
fn a_channel_should_reopen_at_the_message_it_was_left_on() {
    let mut client = Client::online(three(), 0);
    client.command(Command::SetAtBottom(false));
    let fx = client.command(Command::ScrollAt("m2".into()));
    assert_eq!(scroll_writes(&fx), vec![(A, "m2")]);
    client.command(Command::SelectChannel(B.into()));
    // Warm: it lands there at once; the refetch does not move it.
    let fx = client.command(Command::SelectChannel(A.into()));
    assert_eq!(restores(&fx), vec!["m2"]);
    let fx = client.respond(&messages_of(A), page(three(), true));
    assert!(restores(&fx).is_empty(), "{:?}", restores(&fx));
}

#[test]
fn a_channel_left_at_its_end_should_reopen_at_the_end_without_a_divider() {
    let mut client = Client::online(three(), 0);
    // `online` reports the end: the position is the bottom.
    client.command(Command::SelectChannel(B.into()));
    // Alice wrote while A was closed: the read mark is behind.
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 3));
    assert!(client.state.is_unread(A));
    // Warm (and kept current by the message): at its end at once.
    let fx = client.command(Command::SelectChannel(A.into()));
    assert_eq!(restores(&fx), vec![""]);
    assert!(client.state.divider().is_none());
    let mut newer = three();
    newer.push(msg(A, "m4", ALICE, 3));
    client.respond(&messages_of(A), page(newer, true));
    assert!(client.state.divider().is_none());
}

/// Leaves A for B with A's warm copy no longer holding `m1` (deleted
/// meanwhile), so A opens cold: what a saved position outside the newest
/// page does.
fn leave_a_cold(client: &mut Client) {
    client.command(Command::SelectChannel(B.into()));
    client.dispatch("MESSAGE_DELETE", json!({ "id": "m1", "channel_id": A }));
}

#[test]
fn a_saved_message_outside_the_newest_page_should_load_its_window_unhighlighted() {
    let mut client = Client::online(three(), 0);
    client.command(Command::SetAtBottom(false));
    client.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    // The newest page no longer holds m1.
    client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    assert!(client.asked_for(&around(A, "m1")));
    let window = json!({ "messages": three(), "hasMoreBefore": false, "hasMoreAfter": true });
    let fx = client.respond(&around(A, "m1"), window);
    assert_eq!(restores(&fx), vec!["m1"]);
    assert!(client.seen.jumps.is_empty());
}

#[test]
fn the_newest_page_should_not_paint_while_a_saved_window_loads() {
    let mut client = Client::online(three(), 0);
    client.command(Command::SetAtBottom(false));
    client.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    let fx = client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    assert!(
        client.seen.rows.is_empty(),
        "{:?}",
        Client::ids(&client.seen.rows)
    );
    assert!(fx
        .iter()
        .any(|e| matches!(e, Effect::View(ViewUpdate::PageLoading(true)))));
    // A live message meanwhile belongs to a page not on screen yet.
    client.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 3));
    assert!(client.seen.rows.is_empty());
    let window = json!({ "messages": three(), "hasMoreBefore": false, "hasMoreAfter": true });
    client.respond(&around(A, "m1"), window);
    assert_eq!(Client::ids(&client.seen.rows), ["m1", "m2", "m3"]);
}

#[test]
fn a_failed_saved_window_should_load_the_newest_page_again() {
    let mut client = Client::online(three(), 0);
    client.command(Command::SetAtBottom(false));
    client.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    client.fail(&around(A, "m1"), 404);
    let fx = client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    assert_eq!(Client::ids(&client.seen.rows), ["m3"]);
    assert!(
        restores(&fx).iter().all(|id| id.is_empty()),
        "{:?}",
        restores(&fx)
    );
}

#[test]
fn scrolling_a_jumps_window_should_keep_the_jumped_position() {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "m9"));
    let window = json!({ "messages": three(), "hasMoreBefore": false, "hasMoreAfter": true });
    client.respond(&around(A, "m9"), window);
    client.command(Command::SetAtBottom(false));
    let fx = client.command(Command::ScrollAt("m1".into()));
    assert!(scroll_writes(&fx).is_empty(), "{fx:#?}");
}

#[test]
fn the_newest_page_shown_while_a_saved_window_loads_should_not_overwrite_the_position() {
    let mut client = Client::online(three(), 0);
    client.command(Command::SetAtBottom(false));
    client.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    // The list lands on the newest page and says it is at its end.
    let fx = client.command(Command::SetAtBottom(true));
    assert!(scroll_writes(&fx).is_empty(), "{fx:#?}");
    let window = json!({ "messages": three(), "hasMoreBefore": false, "hasMoreAfter": true });
    let fx = client.respond(&around(A, "m1"), window);
    assert_eq!(restores(&fx), vec!["m1"]);
}

fn cold_jump_failure(status: u16, fail_latest: bool) {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "m1"));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    assert!(client.asked_for(&around(A, "m1")));
    assert!(client.seen.rows.is_empty());
    client.asked.retain(|(_, req)| req == &around(A, "m1"));
    let failed = client.fail(&around(A, "m1"), status);
    assert_eq!(scroll_writes(&failed), [(A, "")]);
    let latest = messages_of(A);
    assert_eq!(client.asked.iter().filter(|(_, r)| *r == latest).count(), 1);
    client.asked.retain(|(_, req)| req == &latest);
    if fail_latest {
        client.fail(&latest, 503);
    } else {
        let fx = client.respond(&latest, page(vec![msg(A, "m3", ALICE, 2)], true));
        assert_eq!(Client::ids(&client.seen.rows), ["m3"]);
        assert!(restores(&fx).iter().all(|id| id.is_empty()));
    }
    assert_eq!(
        client
            .asked
            .iter()
            .filter(|(_, r)| *r == latest || *r == around(A, "m1"))
            .count(),
        1
    );
}

#[test]
fn cold_jump_gone_loads_latest_once() {
    cold_jump_failure(404, false);
}

#[test]
fn cold_jump_unavailable_loads_latest_once() {
    cold_jump_failure(503, false);
}

#[test]
fn cold_jump_fallback_does_not_retry_a_failed_page() {
    cold_jump_failure(503, true);
}

#[test]
fn cold_jump_success_still_highlights_the_saved_jump() {
    let mut client = Client::online(three(), 0);
    client.command(jump(A, "m1"));
    leave_a_cold(&mut client);
    client.command(Command::SelectChannel(A.into()));
    client.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    client.seen.jumps.clear();
    client.respond(&around(A, "m1"), page(three(), false));
    assert_eq!(client.seen.jumps, ["m1"]);
}

#[test]
fn ordinary_failed_jump_after_deletion_does_not_load_latest() {
    let mut client = detached();
    client.asked.clear();
    client.command(jump(A, "absent"));
    for i in 1..=9 {
        client.dispatch(
            "MESSAGE_DELETE",
            json!({"channel_id":A,"id":format!("old{i}")}),
        );
    }
    assert!(client.seen.rows.is_empty());
    client.fail(&around(A, "absent"), 503);
    assert!(!client.asked_for(&messages_of(A)));
}

// Mirror gui::apply: the model signals an append before the next view update.
fn own_append(fx: &[Effect], mut detached: bool, mut count: usize) -> Vec<(bool, bool)> {
    let mut signals = Vec::new();
    for effect in fx {
        match effect {
            Effect::View(ViewUpdate::Newer { more, .. }) => detached = *more,
            Effect::View(ViewUpdate::Messages(diff)) => match diff.as_ref() {
                ViewDiff::Insert { at, rows } => {
                    if *at == count {
                        assert!(rows.iter().any(|r| r.mine));
                        signals.push((detached, MessageRow::follow_own_append(rows, detached)));
                    }
                    count += rows.len();
                }
                ViewDiff::Remove { count: n, .. } => count -= n,
                ViewDiff::Reset(rows) => count = rows.len(),
                ViewDiff::Update { .. } => {}
            },
            _ => {}
        }
    }
    signals
}

fn page_with_own_row(more: bool) {
    let mut c = detached();
    c.command(Command::LoadNewer);
    let count = c.seen.rows.len();
    let fx = c.respond(
        &after_old9(),
        json!({"messages":[msg(A,"old10",ALICE,10), msg(A,"old11",ME,11)],"hasMoreAfter":more}),
    );
    assert_eq!(own_append(&fx, true, count), [(true, false)]);
    assert_eq!(c.seen.newer, (false, more));
}

#[test]
fn own_append_mid_history_does_not_follow() {
    page_with_own_row(true);
}
#[test]
fn own_append_final_history_still_sees_a_detached_model() {
    page_with_own_row(false);
}

fn own_send() -> Command {
    Command::Send {
        content: "sent here".into(),
        reply_to_id: None,
        nonce: "local".into(),
        sent_at: "2026-11-04T12:40:00.000Z".into(),
    }
}

#[test]
fn own_append_attached_local_and_other_device_follow() {
    let mut c = Client::online(three(), 0);
    c.command(Command::SetAtBottom(false));
    let fx = c.dispatch("MESSAGE_CREATE", msg(A, "other-device", ME, 20));
    assert_eq!(own_append(&fx, false, 3), [(false, true)]);
    let fx = c.command(own_send());
    assert_eq!(own_append(&fx, false, 4), [(false, true)]);
    assert!(c.row("pending-local").pending);
}

#[test]
fn own_append_from_history_returns_to_present_with_pending_send() {
    let mut c = detached();
    let sent = c.command(own_send());
    assert!(own_append(&sent, true, 9).is_empty());
    assert!(scroll_writes(&sent).contains(&(A, "BOTTOM")));
    let fx = c.respond(&messages_of(A), page(three(), true));
    assert_eq!(c.seen.newer, (false, false));
    assert!(fx.iter().any(|e|matches!(e,Effect::View(ViewUpdate::Messages(d)) if matches!(d.as_ref(),ViewDiff::Reset(rows) if rows.last().is_some_and(|r|r.mine && r.pending)))));
    assert_eq!(restores(&fx), [""]);
}

// A fresh gateway session can miss events. Revalidate the rows in view.
fn span(start: u32, end: u32) -> Vec<Value> {
    (start..=end)
        .map(|i| msg(A, &format!("old{i}"), ALICE, i))
        .collect()
}

fn slice(start: u32, end: u32) -> Value {
    json!({"messages":span(start,end),"hasMoreBefore":start>0,"hasMoreAfter":end<16})
}

fn before(i: u32) -> ApiRequest {
    ApiRequest::Messages {
        channel_id: A.into(),
        before: Some(format!("2026-11-04T12:{i:02}:00.000Z|old{i}")),
    }
}

fn after(i: u32) -> ApiRequest {
    threads(ThreadRequest::After {
        channel_id: A.into(),
        after: format!("2026-11-04T12:{i:02}:00.000Z|old{i}"),
    })
}

fn reconnect(client: &mut Client) -> Vec<Effect> {
    let session = client.state.session().unwrap().id;
    client.input(Input::Gateway {
        session,
        event: GatewayEvent::Closed,
    });
    client.asked.clear();
    let fx = client.input(Input::Gateway {
        session,
        event: GatewayEvent::Ready,
    });
    client.respond(
        &ApiRequest::ReadStates,
        json!({"read_states":[],"last_messages":[]}),
    );
    fx
}

fn reading(id: &str) -> Client {
    let mut c = Client::online(span(11, 12), 0);
    c.command(Command::SetFocused(true));
    c.command(jump(A, "old5"));
    c.respond(&around(A, "old5"), window(true));
    let fx = c.command(Command::ScrollAt(id.into()));
    assert!(scroll_writes(&fx).is_empty());
    c
}

fn visible(c: &Client, start: u32, end: u32) {
    let ids: Vec<_> = (start..=end).map(|i| format!("old{i}")).collect();
    assert_eq!(Client::ids(&c.seen.rows), ids);
    assert_eq!(
        c.state
            .messages()
            .unwrap()
            .iter()
            .map(|m| &m.id)
            .collect::<Vec<_>>(),
        ids.iter().collect::<Vec<_>>()
    );
}

fn no_jump(fx: &[Effect]) {
    assert!(!fx.iter().any(|e| matches!(e, Effect::View(ViewUpdate::Messages(diff)) if matches!(**diff,ViewDiff::Reset(_)))));
    assert!(!fx.iter().any(|e| matches!(
        e,
        Effect::View(
            ViewUpdate::JumpTo(_) | ViewUpdate::ScrollRestore(_) | ViewUpdate::PageLoading(true)
        )
    )));
    assert!(scroll_writes(fx).is_empty());
}

fn page_to_edges(c: &mut Client, start: u32, end: u32) {
    assert_eq!(c.seen.newer, (false, true));
    c.command(Command::LoadOlder);
    c.respond(&before(start), page(span(0, start - 1), false));
    visible(c, 0, end);
    c.command(Command::LoadNewer);
    c.respond(&after(end), slice(end + 1, 13));
    visible(c, 0, 13);
    c.command(Command::LoadNewer);
    c.respond(&after(13), slice(14, 16));
    visible(c, 0, 16);
    assert_eq!(c.seen.newer, (false, false));
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn refresh_reader_pages_from_the_answer_and_includes_the_live_row_once() {
    let mut c = reading("old3");
    no_jump(&reconnect(&mut c));
    assert!(!c.asked_for(&messages_of(A)));
    assert!(c.asked_for(&around(A, "old3")));
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    visible(&c, 1, 9);
    let mut view = c.seen.rows.clone();
    let fx = c.respond(&around(A, "old3"), slice(2, 11));
    no_jump(&fx);
    for e in fx {
        if let Effect::View(ViewUpdate::Messages(diff)) = e {
            assert!(diff.apply(&mut view));
            assert!(view.iter().any(|r| r.id == "old3"));
        }
    }
    visible(&c, 2, 11);
    page_to_edges(&mut c, 2, 11);
}

#[test]
fn refresh_reader_applies_edits_deletes_and_both_flags() {
    let mut c = reading("old3");
    reconnect(&mut c);
    let mut rows = span(0, 16);
    rows[2]["content"] = json!("edited");
    rows.remove(4);
    no_jump(&c.respond(&around(A, "old3"), page(rows, false)));
    let log = c.state.messages().unwrap();
    assert!(log.get("old4").is_none());
    assert!(!c.seen.rows.iter().any(|r| r.id == "old4"));
    assert_eq!(log.get("old2").unwrap().content, "edited");
    assert!(!log.has_more_before && !log.has_more_after);
    assert_eq!(c.seen.newer, (false, false));
    assert_eq!(c.mark_reads(), 0);
}

fn keep_after(answer: Option<Value>, move_to: Option<&str>) {
    let mut c = reading("old3");
    reconnect(&mut c);
    if let Some(row) = move_to {
        c.command(Command::ScrollAt(row.into()));
    }
    let req = around(A, "old3");
    let fx = match answer {
        Some(page) => c.respond(&req, page),
        None => c.fail(&req, 503),
    };
    no_jump(&fx);
    visible(&c, 1, 9);
    page_to_edges(&mut c, 1, 9);
}

#[test]
fn refresh_reader_missing_keeps_both_edges() {
    keep_after(Some(slice(4, 12)), None);
}
#[test]
fn refresh_reader_failed_keeps_both_edges() {
    keep_after(None, None);
}
#[test]
fn refresh_reader_empty_keeps_both_edges() {
    keep_after(Some(page(vec![], false)), None);
}
#[test]
fn refresh_reader_moved_outside_reply() {
    keep_after(Some(slice(0, 6)), Some("old8"));
}

#[test]
fn refresh_reader_moved_inside_reply() {
    let mut c = reading("old3");
    reconnect(&mut c);
    c.command(Command::ScrollAt("old8".into()));
    no_jump(&c.respond(&around(A, "old3"), slice(6, 11)));
    visible(&c, 6, 11);
}

#[test]
fn refresh_reader_two_readys_and_old_pages() {
    let mut c = reading("old3");
    c.command(Command::LoadOlder);
    c.command(Command::LoadNewer);
    let old = c.last(|r| *r == before(1)).unwrap();
    let new = c.last(|r| *r == after_old9()).unwrap();
    let fx = reconnect(&mut c);
    assert!(fx.contains(&Effect::View(ViewUpdate::History {
        loading: true,
        more: true
    })));
    assert_eq!(c.seen.newer, (true, true));
    let first = c.last(|r| *r == around(A, "old3")).unwrap();
    reconnect(&mut c);
    for ((id, req), body) in [
        (old, page(span(0, 0), false)),
        (new, slice(10, 16)),
        (first, slice(0, 5)),
    ] {
        c.input(Input::Http {
            id,
            result: req.decode(body),
        });
        visible(&c, 1, 9);
    }
    c.command(Command::LoadOlder);
    c.command(Command::LoadNewer);
    assert!(!c.asked_for(&before(1)) && !c.asked_for(&after_old9()));
    no_jump(&c.respond(&around(A, "old3"), slice(2, 10)));
    visible(&c, 2, 10);
}

#[test]
fn refresh_reader_does_not_win_over_a_jump_or_channel_switch() {
    for command in [
        jump(A, "old4"),
        jump(A, "old15"),
        Command::JumpToPresent,
        Command::SelectChannel(B.into()),
    ] {
        let mut c = reading("old3");
        reconnect(&mut c);
        let (id, req) = c.last(|r| *r == around(A, "old3")).unwrap();
        c.command(command);
        let rows = c.seen.rows.clone();
        let fx = c.input(Input::Http {
            id,
            result: req.decode(slice(0, 16)),
        });
        no_jump(&fx);
        assert_eq!(Client::ids(&c.seen.rows), Client::ids(&rows));
    }
}

#[test]
fn refresh_reader_keeps_pending_send_and_uses_saved_jump() {
    let mut c = Client::online(three(), 0);
    c.command(Command::Send {
        content: "hi".into(),
        reply_to_id: None,
        nonce: "n2".into(),
        sent_at: "2026-11-04T12:40:00.000Z".into(),
    });
    let pending = c.seen.rows.last().unwrap().id.clone();
    assert!(pending.starts_with("pending-"));
    c.command(jump(A, "old5"));
    c.respond(&around(A, "old5"), window(true));
    reconnect(&mut c);
    no_jump(&c.respond(&around(A, "old5"), slice(2, 10)));
    assert_eq!(c.seen.rows.iter().filter(|r| r.id == pending).count(), 1);
    assert!(c.state.messages().unwrap().get(&pending).is_some());
}

fn at_history_end() -> Client {
    let mut c = reading("old3");
    c.command(Command::LoadOlder);
    c.respond(&before(1), page(span(0, 0), false));
    c.command(Command::LoadNewer);
    c.respond(
        &after_old9(),
        json!({"messages":span(10,52),"hasMoreAfter":true}),
    );
    c.command(Command::ScrollAt("old0".into()));
    c.command(Command::SetAtBottom(true));
    c
}

#[test]
fn refresh_reader_leaves_the_end_before_ready() {
    let mut c = at_history_end();
    c.command(Command::SetAtBottom(false));
    reconnect(&mut c);
    assert!(c.asked_for(&around(A, "old52")));
    assert!(!c.asked_for(&around(A, "old5")));
}

#[test]
fn refresh_reader_leaves_the_end_before_the_answer() {
    let mut c = long_window();
    c.command(Command::SetAtBottom(false));
    no_jump(&c.respond(&around(A, "old52"), page(span(40, 55), true)));
    visible(&c, 40, 55);
    assert_eq!(c.mark_reads(), 0);
}

fn long_window() -> Client {
    let mut c = at_history_end();
    reconnect(&mut c);
    assert!(!c.asked_for(&around(A, "old0")));
    c
}

#[test]
fn refresh_reader_at_detached_end_uses_newest_sent() {
    let mut c = long_window();
    no_jump(&c.respond(
        &around(A, "old52"),
        json!({"messages":span(40,55),"hasMoreBefore":true,"hasMoreAfter":true}),
    ));
    visible(&c, 40, 55);
    reconnect(&mut c);
    assert!(c.asked_for(&around(A, "old52")));
}

#[test]
fn refresh_reader_with_rows_below_no_longer_follows_the_end() {
    let mut c = long_window();
    no_jump(&c.respond(&around(A, "old52"), page(span(40, 55), true)));
    visible(&c, 40, 55);
    c.command(Command::SetFocused(false));
    c.command(Command::SetFocused(true));
    assert_eq!(c.mark_reads(), 0);
    c.command(Command::SetAtBottom(true));
    assert!(c.mark_reads() > 0);
}

fn just_ready(c: &mut Client) -> Vec<Effect> {
    let session = c.state.session().unwrap().id;
    c.asked.clear();
    c.input(Input::Gateway {
        session,
        event: GatewayEvent::Ready,
    })
}

fn finish_reads(c: &mut Client) {
    let fx=c.respond(&ApiRequest::ReadStates, json!({"read_states":[],"last_messages":[{"channel_id":A,"last_message_at":"2026-11-04T12:16:00.000Z"}]}));
    assert!(
        !fx.contains(&Effect::View(ViewUpdate::Reland)),
        "the list already landed"
    );
}

#[test]
fn refresh_reader_read_states_after_window_do_not_reland() {
    let mut c = reading("old3");
    just_ready(&mut c);
    c.respond(&around(A, "old3"), slice(1, 16));
    finish_reads(&mut c);
    assert!(c.state.divider().is_some());
    assert_eq!(c.mark_reads(), 0);
}

fn detached_tail() -> Client {
    let mut c = reading("old3");
    c.command(Command::LoadNewer);
    c.respond(
        &after_old9(),
        json!({"messages":span(10,16),"hasMoreAfter":true}),
    );
    c.command(Command::SetAtBottom(true));
    just_ready(&mut c);
    assert!(c.asked_for(&around(A, "old16")));
    c
}

fn refresh_tail(focused: bool, reads_first: bool, more: bool) -> Client {
    let mut c = detached_tail();
    c.command(Command::SetFocused(focused));
    if reads_first {
        finish_reads(&mut c);
        assert!(c.state.divider().is_some());
        assert_eq!(c.mark_reads(), 0);
    }
    c.respond(
        &around(A, "old16"),
        json!({"messages":span(4,16),"hasMoreAfter":more}),
    );
    visible(&c, 4, 16);
    if !reads_first {
        assert_eq!(c.mark_reads(), 0);
        finish_reads(&mut c);
    }
    c
}

#[test]
fn refresh_reader_marks_the_attached_end_once_in_either_order() {
    for reads_first in [true, false] {
        let mut c = refresh_tail(true, reads_first, false);
        assert_eq!(c.mark_reads(), 1);
        assert_eq!(c.state.read_at(A), Some("2026-11-04T12:16:00.000Z"));
        c.command(Command::SetFocused(false));
        c.command(Command::SetFocused(true));
        assert_eq!(c.mark_reads(), 1);
    }
}

#[test]
fn refresh_reader_keeps_the_divider_while_unfocused_in_either_order() {
    for reads_first in [true, false] {
        let c = refresh_tail(false, reads_first, false);
        assert_eq!(c.mark_reads(), 0);
        assert!(c.state.divider().unwrap().banner);
        assert!(c.row("old13").divider);
    }
}

#[test]
fn refresh_reader_does_not_mark_a_detached_end_in_either_order() {
    for reads_first in [true, false] {
        let c = refresh_tail(true, reads_first, true);
        assert_eq!(c.mark_reads(), 0);
    }
}

#[test]
fn refresh_reader_does_not_mark_the_end_after_an_unsuccessful_refresh() {
    for answer in [Some(slice(4, 15)), Some(json!({"messages":[]})), None] {
        let mut c = detached_tail();
        finish_reads(&mut c);
        let request = around(A, "old16");
        if let Some(body) = answer {
            c.respond(&request, body);
        } else {
            c.fail(&request, 503);
        }
        visible(&c, 1, 16);
        assert_eq!(c.mark_reads(), 0);
    }
}

#[test]
fn refresh_reader_moves_pending_row_without_removing_reader() {
    let mut c = Client::online(three(), 0);
    for (nonce, minute) in [("n1", 28), ("n2", 29)] {
        c.command(Command::Send {
            content: "out".into(),
            reply_to_id: None,
            nonce: nonce.into(),
            sent_at: format!("2026-11-04T12:{minute}:00.000Z"),
        });
    }
    c.command(jump(A, "old5"));
    c.respond(&around(A, "old5"), window(true));
    c.command(Command::ScrollAt("old4".into()));
    let mut sent = msg(A, "sent2", ME, 30);
    sent["nonce"] = json!("n2");
    c.dispatch("MESSAGE_CREATE", sent.clone());
    assert!(Client::ids(&c.seen.rows).ends_with(&["pending-n1", "sent2"]));
    reconnect(&mut c);
    let mut view = c.seen.rows.clone();
    let mut rows = span(1, 9);
    rows.push(sent);
    let fx = c.respond(&around(A, "old4"), page(rows, true));
    no_jump(&fx);
    for e in fx {
        if let Effect::View(ViewUpdate::Messages(diff)) = e {
            assert!(diff.apply(&mut view));
            assert!(view.iter().any(|r| r.id == "old4"));
        }
    }
    assert!(Client::ids(&view).ends_with(&["sent2", "pending-n1"]));
}

fn loading(fx: &[Effect], value: bool) {
    assert!(fx
        .iter()
        .any(|e| matches!(e,Effect::View(ViewUpdate::History {loading,..}) if *loading==value)));
    assert!(fx
        .iter()
        .any(|e| matches!(e,Effect::View(ViewUpdate::Newer {loading,..}) if *loading==value)));
}

#[test]
fn refresh_reader_loading_flags_cover_both_edges_until_every_exit() {
    for action in [
        "ok", "missing", "empty", "error", "jump", "present", "switch",
    ] {
        let mut c = reading("old3");
        loading(&reconnect(&mut c), true);
        let target = around(A, "old3");
        let fx = match action {
            "ok" => c.respond(&target, slice(1, 8)),
            "missing" => c.respond(&target, slice(5, 8)),
            "empty" => c.respond(&target, page(vec![], false)),
            "error" => c.fail(&target, 503),
            "jump" => c.command(jump(A, "old5")),
            "present" => c.command(Command::JumpToPresent),
            _ => c.command(Command::SelectChannel(B.into())),
        };
        loading(&fx, false);
    }
}

#[test]
fn refresh_reader_restarts_an_outstanding_jump_and_ignores_its_old_reply() {
    let mut c = reading("old3");
    c.command(jump(A, "old14"));
    let req = around(A, "old14");
    let (id, _) = c.last(|r| *r == req).unwrap();
    reconnect(&mut c);
    assert!(c.asked_for(&req));
    c.input(Input::Http {
        id,
        result: req.decode(page(span(12, 14), true)),
    });
    visible(&c, 1, 9);
    c.respond(&req, slice(10, 15));
    visible(&c, 10, 15);
    assert_eq!(c.seen.newer, (false, true));
}

#[test]
fn refresh_reader_restarts_a_cold_restore_without_highlighting() {
    let mut c = Client::online(three(), 0);
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut c);
    c.command(Command::SelectChannel(A.into()));
    c.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    let req = around(A, "m1");
    let (id, _) = c.last(|r| *r == req).unwrap();
    reconnect(&mut c);
    assert!(c.asked_for(&req));
    c.input(Input::Http {
        id,
        result: req.decode(page(three(), true)),
    });
    assert!(c.seen.rows.is_empty());
    let fx = c.respond(&req, page(three(), true));
    assert_eq!(restores(&fx), ["m1"]);
    assert!(c.seen.jumps.is_empty());
}

#[test]
fn refresh_reader_restarts_jump_to_present() {
    let mut c = reading("old3");
    c.command(Command::JumpToPresent);
    let req = messages_of(A);
    let (id, _) = c.last(|r| *r == req).unwrap();
    reconnect(&mut c);
    assert!(c.asked_for(&req));
    c.input(Input::Http {
        id,
        result: req.decode(page(span(10, 13), true)),
    });
    visible(&c, 1, 9);
    c.respond(&req, page(span(11, 16), true));
    visible(&c, 11, 16);
    assert_eq!(c.seen.newer, (false, false));
}

#[test]
fn refresh_reader_replayed_jump_drops_prior_paging() {
    let mut c = reading("old3");
    c.command(Command::LoadOlder);
    let (id, req) = c.last(|r| *r == before(1)).unwrap();
    c.command(jump(A, "old14"));
    reconnect(&mut c);
    c.input(Input::Http {
        id,
        result: req.decode(page(span(0, 0), false)),
    });
    visible(&c, 1, 9);
}

#[test]
fn refresh_reader_restarts_the_newest_page_after_failed_restore() {
    let mut c = Client::online(three(), 0);
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut c);
    c.command(Command::SelectChannel(A.into()));
    c.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
    c.fail(&around(A, "m1"), 404);
    let req = messages_of(A);
    let (id, _) = c.last(|r| *r == req).unwrap();
    let fx = reconnect(&mut c);
    assert!(c.asked_for(&req));
    assert!(!fx.contains(&Effect::View(ViewUpdate::PageLoading(false))));
    c.input(Input::Http {
        id,
        result: req.decode(page(three(), true)),
    });
    assert!(c.seen.rows.is_empty());
    c.respond(&req, page(span(11, 16), true));
    visible(&c, 11, 16);
}

#[test]
fn refresh_reader_replayed_jump_ignores_a_stale_present_page() {
    let mut c = reading("old3");
    c.command(Command::JumpToPresent);
    let req = messages_of(A);
    let (id, _) = c.last(|r| *r == req).unwrap();
    c.command(jump(A, "old14"));
    reconnect(&mut c);
    assert!(c.asked_for(&around(A, "old14")));
    no_jump(&c.input(Input::Http {
        id,
        result: req.decode(page(span(10, 14), true)),
    }));
    visible(&c, 1, 9);
    c.respond(&around(A, "old14"), slice(10, 15));
    visible(&c, 10, 15);
}

#[test]
fn refresh_reader_loaded_jump_supersedes_an_older_jump() {
    let mut c = reading("old3");
    c.command(jump(A, "old14"));
    c.command(jump(A, "old4"));
    reconnect(&mut c);
    assert!(!c.asked_for(&around(A, "old14")));
    assert!(c.asked_for(&around(A, "old4")));
}

#[test]
fn refresh_reader_late_read_states_after_an_error_keep_the_position() {
    let mut c = detached_tail();
    c.fail(&around(A, "old16"), 503);
    finish_reads(&mut c);
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn refresh_reader_repeated_end_report_before_late_read_states() {
    let mut c = detached_tail();
    c.respond(&around(A, "old16"), slice(4, 16));
    c.command(Command::SetAtBottom(true));
    finish_reads(&mut c);
    assert_eq!(c.mark_reads(), 1);
}

#[test]
fn refresh_reader_first_unread_only_appears_in_the_new_window() {
    let mut c = reading("old3");
    c.command(Command::SetFocused(false));
    just_ready(&mut c);
    finish_reads(&mut c);
    assert!(c.state.divider().is_none());
    c.respond(&around(A, "old3"), slice(1, 16));
    assert!(c.row("old13").divider);
    assert!(c.state.divider().unwrap().banner);
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn refresh_reader_keeps_equal_time_sends_in_their_visible_order() {
    let mut c = Client::online(three(), 0);
    for i in 0..8 {
        c.command(Command::Send {
            content: format!("out{i}"),
            reply_to_id: None,
            nonce: format!("n{i}"),
            sent_at: "2026-11-04T12:28:00.000Z".into(),
        });
    }
    let sent = c.seen.rows.clone();
    c.command(jump(A, "old5"));
    c.respond(&around(A, "old5"), window(true));
    c.command(Command::ScrollAt("old3".into()));
    let before = c.seen.rows.clone();
    assert_eq!(Client::ids(&before)[9..], Client::ids(&sent)[3..]);
    reconnect(&mut c);
    c.respond(&around(A, "old3"), window(true));
    assert_eq!(Client::ids(&c.seen.rows), Client::ids(&before));
}

#[test]
fn refresh_reader_failed_replayed_jump_during_cold_open_loads_latest() {
    let mut c = Client::online(three(), 0);
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("m1".into()));
    leave_a_cold(&mut c);
    c.command(Command::SelectChannel(A.into()));
    assert!(c.seen.rows.is_empty());
    let req = messages_of(A);
    let (id, _) = c.last(|r| *r == req).unwrap();
    c.command(jump(A, "absent"));
    reconnect(&mut c);
    c.input(Input::Http {
        id,
        result: req.decode(page(three(), true)),
    });
    assert!(c.seen.rows.is_empty());
    c.fail(&around(A, "absent"), 503);
    assert!(c.asked_for(&req));
    c.respond(&req, page(three(), false));
    assert_eq!(Client::ids(&c.seen.rows), ["m1", "m2", "m3"]);
}

fn above_end() -> Client {
    let mut c = Client::online(span(0, 9), 0);
    c.command(Command::SetFocused(true));
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("old3".into()));
    c
}

fn latest_refresh(c: &mut Client) {
    let fx = reconnect(c);
    no_jump(&fx);
    assert!(c.asked_for(&messages_of(A)));
    assert!(!c.asked_for(&around(A, "old3")));
    assert_eq!(c.seen.newer, (false, false));
}

fn socket(c: &mut Client, event: GatewayEvent) {
    let session = c.state.session().unwrap().id;
    c.input(Input::Gateway { session, event });
}

fn gap_after_9(c: &mut Client, fx: &[Effect]) {
    no_jump(fx);
    assert!(!fx.iter().any(|e| matches!(
        e,
        Effect::View(ViewUpdate::Reland)
            | Effect::CacheWrite {
                write: CacheWrite::Messages { .. },
                ..
            }
    )));
    visible(c, 0, 9);
    assert_eq!(c.seen.newer, (false, true));
    c.command(Command::LoadNewer);
    assert!(c.asked_for(&after(9)));
    c.respond(&after(9), slice(10, 13));
    c.command(Command::LoadNewer);
    c.respond(&after(13), slice(14, 16));
    visible(c, 0, 16);
    assert_eq!(c.seen.newer, (false, false));
}

#[test]
fn latest_short_drop_keeps_two_hundred_rows_attached() {
    let rows: Vec<_> = (0..200)
        .map(|i| {
            let mut m = msg(A, &format!("old{i}"), ALICE, 0);
            m["created_at"] = json!(format!("2026-11-04T12:{:02}:{:02}.000Z", i / 60, i % 60));
            m
        })
        .collect();
    let mut c = Client::online(rows.clone(), 0);
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("old100".into()));
    let fx = reconnect(&mut c);
    assert!(c.asked_for(&messages_of(A)));
    assert!(!c.asked_for(&around(A, "old100")));
    let reply = c.respond(&messages_of(A), page(rows[150..].to_vec(), true));
    for batch in [fx, reply] {
        no_jump(&batch);
        assert!(!batch
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Newer { more: true, .. }))));
    }
    visible(&c, 0, 199);
}

#[test]
fn latest_more_than_a_page_missed_or_failed_keeps_the_reader() {
    for fails in [false, true] {
        let mut c = above_end();
        latest_refresh(&mut c);
        let fx = if fails {
            c.fail(&messages_of(A), 503)
        } else {
            c.respond(&messages_of(A), page(span(11, 59), true))
        };
        gap_after_9(&mut c, &fx);
        assert!(c.state.status().is_empty());
    }
}

fn live_overlap(reader: &str) {
    let mut c = Client::online(span(0, 9), 0);
    if reader != "end" {
        c.command(Command::SetAtBottom(false));
    }
    if reader == "old3" {
        c.command(Command::ScrollAt(reader.into()));
    }
    latest_refresh(&mut c);
    let mut live = msg(A, "old60", ALICE, 0);
    live["created_at"] = json!("2026-11-04T13:00:00.000Z");
    c.dispatch("MESSAGE_CREATE", live.clone());
    assert_eq!(c.seen.rows.last().unwrap().id, "old60");
    if reader == "old60" {
        c.command(Command::ScrollAt(reader.into()));
    }
    let mut rows = span(11, 59);
    rows.push(live);
    let fx = c.respond(&messages_of(A), page(rows, true));
    if reader == "old3" {
        gap_after_9(&mut c, &fx);
    } else {
        visible(&c, 11, 60);
        assert_eq!(c.seen.newer, (false, false));
    }
}

#[test]
fn latest_live_overlap_while_reading_preserves_a_gap() {
    live_overlap("old3");
}

#[test]
fn latest_live_overlap_at_the_end_replaces_old_rows() {
    live_overlap("end");
}

#[test]
fn latest_live_overlap_beyond_the_gap_or_before_landing_uses_latest() {
    live_overlap("old60");
    live_overlap("unreported");
}

fn confirm_offline(c: &mut Client) -> Vec<Effect> {
    confirm_after(c, false)
}

fn confirm_after(c: &mut Client, intervening: bool) -> Vec<Effect> {
    c.command(Command::Send {
        content: "out".into(),
        reply_to_id: None,
        nonce: "n".into(),
        sent_at: "2026-11-04T12:16:00.000Z".into(),
    });
    if intervening {
        c.dispatch("MESSAGE_CREATE", msg(A, "old10", ALICE, 10));
    }
    socket(c, GatewayEvent::Closed);
    let (id, req) = c
        .last(|r| matches!(r, ApiRequest::SendMessage { .. }))
        .unwrap();
    let mut sent = msg(A, "old16", ME, 16);
    sent["nonce"] = json!("n");
    c.input(Input::Http {
        id,
        result: req.decode(sent),
    })
}

#[test]
fn latest_offline_http_confirmation_cannot_advance_the_gap() {
    let mut c = above_end();
    confirm_offline(&mut c);
    assert_eq!(c.seen.rows.last().unwrap().id, "old16");
    socket(&mut c, GatewayEvent::Ready);
    let fx = c.fail(&messages_of(A), 503);
    gap_after_9(&mut c, &fx);
}

#[test]
fn latest_two_drops_keep_the_original_cursor_after_failure_at_the_end() {
    let mut c = Client::online(span(0, 9), 0);
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    c.fail(&messages_of(A), 503);
    assert_eq!(c.seen.newer, (false, false));
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("old3".into()));
    latest_refresh(&mut c);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    gap_after_9(&mut c, &fx);
}

#[test]
fn latest_resume_replays_the_gap_before_the_next_drop() {
    let mut c = above_end();
    socket(&mut c, GatewayEvent::Closed);
    for m in span(10, 15) {
        c.dispatch("MESSAGE_CREATE", m);
    }
    socket(&mut c, GatewayEvent::Resumed);
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(14, 17), true));
    visible(&c, 0, 17);
    assert_eq!(c.seen.newer, (false, false));
}

#[test]
fn latest_warm_channel_opened_offline_keeps_the_old_cursor() {
    let mut c = above_end();
    c.command(Command::SelectChannel(B.into()));
    c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
    socket(&mut c, GatewayEvent::Closed);
    c.command(Command::SelectChannel(A.into()));
    visible(&c, 0, 9);
    c.command(Command::ScrollAt("old3".into()));
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    socket(&mut c, GatewayEvent::Ready);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    gap_after_9(&mut c, &fx);
}

#[test]
fn latest_gap_keeps_the_pending_send_and_drops_the_later_confirmation() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.command(Command::Send {
        content: "out".into(),
        reply_to_id: None,
        nonce: "n".into(),
        sent_at: "2026-11-04T12:50:00.000Z".into(),
    });
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    let fx = c.fail(&messages_of(A), 503);
    no_jump(&fx);
    assert_eq!(c.seen.rows.len(), 11);
    assert_eq!(c.seen.rows.last().unwrap().id, "pending-n");
    assert_eq!(c.seen.newer, (false, true));
}

#[test]
fn latest_offline_http_confirmation_does_not_reach_disk_past_a_gap() {
    let mut c = above_end();
    let fx = confirm_offline(&mut c);
    assert!(!fx.iter().any(|e| matches!(
        e,
        Effect::CacheWrite {
            write: CacheWrite::Messages { .. },
            ..
        }
    )));
}

#[test]
fn latest_closed_gap_resets_the_cursor_for_the_next_drop() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(8, 15), true));
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(14, 18), true));
    visible(&c, 0, 18);
    assert_eq!(c.seen.newer, (false, false));
}

#[test]
fn latest_failed_refresh_survives_a_later_resume() {
    let mut c = Client::online(span(0, 9), 0);
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    c.fail(&messages_of(A), 503);
    socket(&mut c, GatewayEvent::Closed);
    socket(&mut c, GatewayEvent::Resumed);
    c.command(Command::SetAtBottom(false));
    c.command(Command::ScrollAt("old3".into()));
    latest_refresh(&mut c);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    gap_after_9(&mut c, &fx);
}

#[test]
fn latest_page_with_a_confirmed_send_still_uses_the_old_edge() {
    let mut c = above_end();
    confirm_offline(&mut c);
    socket(&mut c, GatewayEvent::Ready);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    gap_after_9(&mut c, &fx);
}

#[test]
fn latest_forward_page_advances_even_when_only_our_confirmation_arrived() {
    let mut c = above_end();
    c.command(Command::Send {
        content: "out".into(),
        reply_to_id: None,
        nonce: "n".into(),
        sent_at: "2026-11-04T12:16:00.000Z".into(),
    });
    latest_refresh(&mut c);
    c.fail(&messages_of(A), 503);
    let mut sent = msg(A, "old16", ME, 16);
    sent["nonce"] = json!("n");
    c.dispatch("MESSAGE_CREATE", sent.clone());
    c.command(Command::LoadNewer);
    c.respond(&after(9), slice(10, 15));
    c.command(Command::LoadNewer);
    c.respond(&after(15), json!({"messages":[sent],"hasMoreAfter":true}));
    c.command(Command::LoadNewer);
    c.respond(&after(16), page(span(17, 18), false));
    visible(&c, 0, 18);
    assert!(c.state.status().is_empty());
}

#[test]
fn latest_forward_page_stops_at_an_empty_or_repeated_cursor() {
    for rows in [vec![], span(9, 9)] {
        let mut c = above_end();
        latest_refresh(&mut c);
        c.fail(&messages_of(A), 503);
        c.command(Command::LoadNewer);
        c.respond(&after(9), json!({"messages":rows,"hasMoreAfter":true}));
        assert_eq!(c.seen.newer, (false, false));
        c.asked.clear();
        c.command(Command::LoadNewer);
        assert!(!c.asked_for(&after(9)));
    }
}

fn wrote_rows(fx: &[Effect]) -> bool {
    fx.iter().any(|e| {
        matches!(
            e,
            Effect::CacheWrite {
                write: CacheWrite::Messages { .. },
                ..
            }
        )
    })
}

#[test]
fn latest_first_ready_allows_healthy_arrivals_and_a_short_reconnect() {
    let mut c = above_end();
    for row in span(10, 15) {
        assert!(wrote_rows(&c.dispatch("MESSAGE_CREATE", row)));
    }
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(14, 17), true));
    visible(&c, 0, 17);
}

#[test]
fn latest_confirmation_in_an_earlier_slot_cannot_reach_disk() {
    let mut c = above_end();
    let fx = confirm_after(&mut c, true);
    assert!(Client::ids(&c.seen.rows).ends_with(&["old16", "old10"]));
    assert!(!wrote_rows(&fx));
}

#[test]
fn latest_removing_a_reply_from_the_window_is_not_a_deletion() {
    let mut c = above_end();
    latest_refresh(&mut c);
    let msg = reply(A, "old10", ALICE, 10, "old3");
    c.dispatch("MESSAGE_CREATE", msg.clone());
    assert_eq!(c.row("old3").reply_count, 1);
    c.fail(&messages_of(A), 503);
    visible(&c, 0, 9);
    assert_eq!(c.row("old3").reply_count, 1);
    c.command(Command::LoadNewer);
    c.respond(&after(9), page(vec![msg], false));
    assert_eq!(c.row("old3").reply_count, 1);
}

#[test]
fn latest_offline_attachment_captures_the_edge_before_confirmation() {
    let mut c = reading("old3");
    c.command(Command::LoadNewer);
    socket(&mut c, GatewayEvent::Closed);
    c.respond(&after(9), page(span(10, 13), false));
    confirm_offline(&mut c);
    socket(&mut c, GatewayEvent::Ready);
    c.respond(&messages_of(A), page(span(15, 16), true));
    visible(&c, 1, 13);
    c.command(Command::LoadNewer);
    assert!(c.asked_for(&after(13)));
}

#[test]
fn latest_fast_warm_switch_does_not_inherit_the_previous_pages_cursor() {
    let mut c = Client::online(three(), 0);
    let at = |id: &str| Input::UserAt {
        command: Command::SelectChannel(id.into()),
        now_ms: 123456,
    };
    c.input(at(A));
    c.respond(&messages_of(A), page(span(0, 9), false));
    c.input(at(B));
    c.asked.clear();
    c.input(at(A));
    visible(&c, 0, 9);
    assert!(!c.asked_for(&messages_of(A)));
    assert!(wrote_rows(
        &c.dispatch("MESSAGE_CREATE", msg(A, "old10", ALICE, 10))
    ));
}

fn jump_back_to_a() -> Client {
    let mut c = above_end();
    c.command(Command::SelectChannel(B.into()));
    c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
    c.asked.clear();
    c.command(jump(A, "old5"));
    assert!(c.seen.rows.is_empty(), "a jump skips the warm window");
    c
}

#[test]
fn latest_jump_back_to_a_warm_channel_continues_after_a_disjoint_page() {
    let mut c = jump_back_to_a();
    c.respond(&messages_of(A), page(span(11, 59), true));
    assert!(c.asked_for(&around(A, "old5")));
}

#[test]
fn latest_failed_jump_does_not_fire_on_a_later_refresh() {
    let mut c = jump_back_to_a();
    c.fail(&messages_of(A), 503);
    reconnect(&mut c);
    let fx = c.respond(&messages_of(A), page(span(0, 9), false));
    assert!(!fx.contains(&Effect::View(ViewUpdate::JumpTo("old5".into()))));
    assert!(!c.asked_for(&around(A, "old5")));
}

#[test]
fn latest_empty_channel_removes_deleted_rows() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(vec![], false));
    assert!(c.seen.rows.is_empty());
    assert_eq!(c.seen.newer, (false, false));
}

#[test]
fn latest_complete_page_replaces_deleted_history() {
    for first in [11, 8] {
        let mut c = above_end();
        latest_refresh(&mut c);
        c.respond(&messages_of(A), page(span(first, 14), false));
        visible(&c, first, 14);
        assert_eq!(c.seen.newer, (false, false));
    }
}

#[test]
fn latest_refused_channel_does_not_page_forward() {
    for status in [403, 404] {
        let mut c = above_end();
        latest_refresh(&mut c);
        c.fail(&messages_of(A), status);
        assert!(!c.state.status().is_empty());
        c.command(Command::LoadNewer);
        assert!(!c.asked_for(&after(9)), "{status}");
        assert_eq!(c.seen.newer, (false, false));
    }
}

#[test]
fn latest_transient_or_unreadable_failure_preserves_the_reader() {
    for error in [
        ApiError::Network("offline".into()),
        ApiError::Decode("bad body".into()),
        ApiError::Http {
            status: 429,
            message: String::new(),
        },
    ] {
        let mut c = above_end();
        latest_refresh(&mut c);
        let (id, _) = c.last(|r| *r == messages_of(A)).unwrap();
        let fx = c.input(Input::Http {
            id,
            result: Err(error),
        });
        gap_after_9(&mut c, &fx);
    }
}

#[test]
fn latest_unread_gap_marks_the_first_unread_and_waits_for_the_end() {
    for early in [true, false] {
        let mut c = above_end();
        socket(&mut c, GatewayEvent::Closed);
        just_ready(&mut c);
        let states = || {
            json!({
                "read_states": [],
                "last_messages": [{"channel_id":A, "last_message_at":"2026-11-04T12:16:00.000Z"}]
            })
        };
        let mut fx = Vec::new();
        if early {
            fx.extend(c.respond(&ApiRequest::ReadStates, states()));
        }
        fx.extend(c.respond(&messages_of(A), page(span(11, 16), true)));
        c.command(Command::LoadNewer);
        fx.extend(c.respond(&after(9), slice(10, 13)));
        if !early {
            fx.extend(c.respond(&ApiRequest::ReadStates, states()));
        }
        assert!(c.row("old10").divider);
        assert!(fx
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Unread(u)) if u.divider_id == "old10")));
        assert!(fx
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Badge(b)) if b.dot)));
        assert!(!fx.contains(&Effect::View(ViewUpdate::Reland)));
        c.command(Command::SetAtBottom(true));
        assert_eq!(c.mark_reads(), 0, "the loaded edge is not the end");
        c.command(Command::SetAtBottom(false));
        c.command(Command::LoadNewer);
        c.respond(&after(13), slice(14, 16));
        assert_eq!(c.mark_reads(), 0);
        let seen = c.command(Command::SetAtBottom(true));
        assert_eq!(c.mark_reads(), 1);
        assert!(seen
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Badge(b)) if !b.dot)));
    }
}

#[test]
fn latest_disjoint_page_reports_unread_even_without_last_message_metadata() {
    let mut c = above_end();
    latest_refresh(&mut c);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    assert!(fx
        .iter()
        .any(|e| matches!(e, Effect::View(ViewUpdate::Badge(b)) if b.dot)));
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn latest_unread_divider_on_a_live_row_moves_to_the_first_missing_row() {
    let mut c = above_end();
    c.command(Command::SetFocused(false));
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    assert!(c.row("old16").divider);
    c.respond(&messages_of(A), page(span(11, 16), true));
    c.command(Command::LoadNewer);
    c.respond(&after(9), slice(10, 13));
    assert!(c.row("old10").divider);
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn latest_paging_before_a_jump_lands_does_not_reland_on_a_divider() {
    let mut c = detached();
    c.command(Command::LoadNewer);
    let fx = c.respond(&after_old9(), slice(10, 13));
    assert!(!fx.contains(&Effect::View(ViewUpdate::Reland)));
}

#[test]
fn latest_live_arrival_after_detaching_does_not_take_the_divider() {
    let mut c = above_end();
    c.command(Command::SetFocused(false));
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(11, 16), true));
    c.dispatch("MESSAGE_CREATE", msg(A, "old16", ALICE, 16));
    c.command(Command::LoadNewer);
    c.respond(&after(9), slice(10, 13));
    assert!(c.row("old10").divider);
}

#[test]
fn latest_forward_pages_count_each_unread_row_once() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(11, 16), true));
    c.command(Command::LoadNewer);
    c.respond(&after(9), slice(10, 13));
    assert_eq!(c.state.divider().unwrap().count, 4);
    c.command(Command::LoadNewer);
    let fx = c.respond(&after(13), slice(13, 16));
    assert!(fx.iter().any(|e| matches!(e, Effect::View(ViewUpdate::Unread(u)) if u.divider_id == "old10" && u.count == 7)));
}

#[test]
fn latest_complete_page_clears_a_deleted_divider() {
    let mut c = above_end();
    c.command(Command::SetFocused(false));
    c.dispatch("MESSAGE_CREATE", msg(A, "old10", ALICE, 10));
    assert!(c.row("old10").divider);
    latest_refresh(&mut c);
    let fx = c.respond(&messages_of(A), page(vec![], false));
    assert!(c.state.divider().is_none());
    assert!(fx.iter().any(
        |e| matches!(e, Effect::View(ViewUpdate::Unread(u)) if u.divider_id.is_empty() && !u.banner)
    ));
}

#[test]
fn latest_appending_after_the_loaded_edge_needs_a_new_end_report() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.respond(&messages_of(A), page(span(11, 16), true));
    c.command(Command::SetAtBottom(true));
    c.command(Command::LoadNewer);
    c.respond(&after(9), slice(10, 16));
    assert_eq!(c.mark_reads(), 0);
    c.command(Command::SetAtBottom(true));
    assert_eq!(c.mark_reads(), 1);
}

#[test]
fn live_page_cold_cached_and_warm_tail_survives_without_another_sound() {
    for mode in ["cold", "cached", "warm"] {
        let mut c = Client::online(three(), 0);
        c.command(Command::SelectChannel(B.into()));
        if mode == "cached" {
            c.input(Input::WindowLoaded {
                channel_id: B.into(),
                messages: vec![serde_json::from_value(msg(B, "b1", ALICE, 1)).unwrap()],
            });
        } else if mode == "warm" {
            c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
            c.command(Command::SelectChannel(A.into()));
            c.command(Command::SelectChannel(B.into()));
        }
        c.dispatch("MESSAGE_CREATE", msg(B, "b3", ALICE, 3));
        let fx = c.respond(
            &messages_of(B),
            page(vec![msg(B, "b1", ALICE, 1), msg(B, "b2", ALICE, 2)], false),
        );
        assert_eq!(Client::ids(&c.seen.rows), ["b1", "b2", "b3"], "{mode}");
        assert!(!fx
            .iter()
            .any(|e| matches!(e, Effect::View(ViewUpdate::Sound(_)))));
    }
}

#[test]
fn live_page_prefetch_remembers_only_its_channels_tail() {
    let mut c = Client::online(three(), 0);
    c.command(Command::PrefetchChannel(B.into()));
    c.dispatch("MESSAGE_CREATE", msg(B, "b2", ALICE, 2));
    c.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 4));
    c.dispatch(
        "MESSAGE_UPDATE",
        json!({"channel_id":B,"id":"b2","content":"edited","content_revision":3}),
    );
    c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
    c.command(Command::SelectChannel(B.into()));
    assert_eq!(Client::ids(&c.seen.rows), ["b1", "b2"]);
    assert_eq!(
        c.state.messages().unwrap().get("b2").unwrap().content,
        "edited"
    );
}

#[test]
fn live_page_restore_keeps_the_arrival_only_when_attaching() {
    for more in [true, false] {
        let mut c = Client::online(three(), 0);
        c.command(Command::SetAtBottom(false));
        c.command(Command::ScrollAt("m1".into()));
        leave_a_cold(&mut c);
        c.command(Command::SelectChannel(A.into()));
        c.respond(&messages_of(A), page(vec![msg(A, "m3", ALICE, 2)], true));
        c.dispatch("MESSAGE_CREATE", msg(A, "m4", ALICE, 3));
        c.respond(
            &around(A, "m1"),
            json!({"messages":three(),"hasMoreAfter":more}),
        );
        assert_eq!(c.seen.rows.len(), if more { 3 } else { 4 });
    }
}

#[test]
fn live_page_forward_still_gapped_then_last() {
    let mut c = detached();
    c.command(Command::LoadNewer);
    c.dispatch("MESSAGE_CREATE", msg(A, "old17", ALICE, 17));
    c.respond(&after(9), slice(10, 13));
    visible(&c, 1, 13);
    c.command(Command::LoadNewer);
    c.dispatch("MESSAGE_CREATE", msg(A, "old18", ALICE, 18));
    c.respond(&after(13), page(span(14, 17), false));
    visible(&c, 1, 18);
}

#[test]
fn live_page_fresh_session_around_keeps_the_new_tail() {
    let mut c = reading("old3");
    reconnect(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old17", ALICE, 17));
    c.respond(&around(A, "old3"), slice(1, 16));
    visible(&c, 1, 17);
}

#[test]
fn live_page_changed_and_untouched_rows_take_the_right_version() {
    let mut c = above_end();
    latest_refresh(&mut c);
    let mut rows = span(0, 9);
    rows[0]["content"] = json!("edited offline");
    rows[2]["content_revision"] = json!(5);
    rows[2]["content"] = json!("newer page edit");
    for i in [1, 2] {
        c.dispatch("MESSAGE_UPDATE",json!({"id":format!("old{i}"),"channel_id":A,"content":"live edit","content_revision":3}));
    }
    c.dispatch(
        "MESSAGE_UPDATE",
        json!({"id":"old3","channel_id":A,"embeds":[{"url":"https://example.org"}]}),
    );
    c.dispatch("MESSAGE_PIN", msg(A, "old4", ALICE, 4));
    c.dispatch("MESSAGE_DELETE", json!({"id":"old5","channel_id":A}));
    c.dispatch(
        "REACTION_ADD",
        json!({"channel_id":A,"message_id":"old6","user_id":ALICE,"emoji":"+1"}),
    );
    c.respond(&messages_of(A), page(rows, false));
    let log = c.state.messages().unwrap();
    assert_eq!(log.get("old0").unwrap().content, "edited offline");
    assert_eq!(log.get("old1").unwrap().content, "live edit");
    assert_eq!(log.get("old2").unwrap().content, "newer page edit");
    assert_eq!(log.get("old3").unwrap().embeds.len(), 1);
    assert!(log.get("old4").unwrap().is_pinned);
    assert!(log.get("old5").is_none());
    assert_eq!(log.get("old6").unwrap().reactions[0].count, 1);
}

#[test]
fn live_page_does_not_duplicate_a_reply_or_reaction() {
    for echoed in [false, true] {
        let mut c = above_end();
        latest_refresh(&mut c);
        let mut rows = span(0, 9);
        let reply = reply(A, "old10", ALICE, 10, "old3");
        c.dispatch("MESSAGE_CREATE", reply.clone());
        c.dispatch(
            "REACTION_ADD",
            json!({"channel_id":A,"message_id":"old3","user_id":ALICE,"emoji":"+1"}),
        );
        if echoed {
            rows[3]["reply_count"] = json!(1);
            rows[3]["reactions"] = json!([{"emoji":"+1","count":1,"users":[ALICE]}]);
            rows.push(reply);
        }
        c.respond(&messages_of(A), page(rows, false));
        visible(&c, 0, 10);
        let parent = c.state.messages().unwrap().get("old3").unwrap();
        assert_eq!(parent.reply_count, 1);
        assert_eq!(parent.reactions[0].count, 1);
    }
}

#[test]
fn live_page_own_confirmation_and_echo_replace_the_pending_send_once() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.command(own_send());
    let mut sent = msg(A, "mine", ME, 40);
    sent["nonce"] = json!("local");
    let (id, req) = c
        .last(|r| matches!(r, ApiRequest::SendMessage { .. }))
        .unwrap();
    c.input(Input::Http {
        id,
        result: req.decode(sent.clone()),
    });
    c.dispatch("MESSAGE_CREATE", sent);
    c.respond(&messages_of(A), page(span(0, 9), false));
    assert_eq!(c.seen.rows.len(), 11);
    assert_eq!(c.seen.rows.last().unwrap().id, "mine");
}

#[test]
fn live_page_replaced_request_cannot_supply_its_old_tail() {
    let mut c = above_end();
    latest_refresh(&mut c);
    let (id, req) = c.last(|r| *r == messages_of(A)).unwrap();
    c.dispatch("MESSAGE_CREATE", msg(A, "old10", ALICE, 10));
    reconnect(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old11", ALICE, 11));
    c.input(Input::Http {
        id,
        result: req.decode(page(span(0, 10), false)),
    });
    c.respond(&messages_of(A), page(span(0, 9), false));
    assert_eq!(c.seen.rows.len(), 11);
    assert_eq!(c.seen.rows.last().unwrap().id, "old11");
}

#[test]
fn live_page_a_create_cannot_join_history_even_at_the_old_edge_time() {
    for at_end in [false, true] {
        let mut c = above_end();
        if at_end {
            c.command(Command::SetAtBottom(true));
        }
        latest_refresh(&mut c);
        let same_time = msg(A, "earlier-id", ALICE, 9);
        c.dispatch("MESSAGE_CREATE", same_time.clone());
        let mut rows = span(11, 16);
        rows.insert(0, same_time);
        c.respond(&messages_of(A), page(rows, true));
        if at_end {
            assert_eq!(c.seen.rows.len(), 7);
        } else {
            assert!(c.state.messages().unwrap().get("earlier-id").is_some());
            c.command(Command::LoadNewer);
            c.respond(&after(9), slice(10, 16));
            assert!(c.state.messages().unwrap().get("earlier-id").is_some());
            assert_eq!(c.seen.newer, (false, false));
        }
    }
}

#[test]
fn live_page_delete_wins_over_a_delayed_duplicate_create() {
    let mut c = detached();
    c.command(Command::LoadNewer);
    c.dispatch("MESSAGE_DELETE", json!({"channel_id":A,"id":"old15"}));
    c.dispatch("MESSAGE_CREATE", msg(A, "old15", ALICE, 15));
    c.respond(&after(9), slice(10, 16));
    assert!(c.state.messages().unwrap().get("old15").is_none());
}

#[test]
fn live_page_updates_without_creates_cannot_add_missing_rows() {
    let mut c = above_end();
    latest_refresh(&mut c);
    let mut full = msg(A, "old4", ALICE, 4);
    full["content"] = json!("full edit");
    c.dispatch("MESSAGE_UPDATE", full);
    c.dispatch("MESSAGE_UPDATE", msg(A, "other", ALICE, 18));
    c.respond(&messages_of(A), page(span(0, 9), false));
    visible(&c, 0, 9);
    assert_eq!(
        c.state.messages().unwrap().get("old4").unwrap().content,
        "full edit"
    );
}

#[test]
fn live_page_prefetch_and_open_each_own_their_tail() {
    let mut c = Client::online(three(), 0);
    c.command(Command::PrefetchChannel(B.into()));
    let (id, req) = c.last(|r| *r == messages_of(B)).unwrap();
    c.dispatch("MESSAGE_CREATE", msg(B, "b2", ALICE, 2));
    c.command(Command::SelectChannel(B.into()));
    c.dispatch("MESSAGE_CREATE", msg(B, "b3", ALICE, 3));
    c.input(Input::Http {
        id,
        result: req.decode(page(vec![], false)),
    });
    c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
    assert_eq!(Client::ids(&c.seen.rows), ["b1", "b3"]);
}

#[test]
fn live_page_own_http_confirmation_survives_before_the_echo() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.command(own_send());
    let mut sent = msg(A, "mine", ME, 40);
    sent["nonce"] = json!("local");
    let (id, req) = c
        .last(|r| matches!(r, ApiRequest::SendMessage { .. }))
        .unwrap();
    c.input(Input::Http {
        id,
        result: req.decode(sent),
    });
    c.respond(&messages_of(A), page(span(0, 9), false));
    assert_eq!(c.seen.rows.len(), 11);
    assert_eq!(c.seen.rows.last().unwrap().id, "mine");
}

#[test]
fn live_page_unloaded_parent_counts_the_new_reply_once() {
    let mut c = Client::online(three(), 0);
    c.command(Command::SelectChannel(B.into()));
    c.dispatch("MESSAGE_CREATE", reply(B, "b2", ALICE, 2, "b1"));
    c.respond(&messages_of(B), page(vec![msg(B, "b1", ALICE, 1)], false));
    assert_eq!(c.row("b1").reply_count, 1);
}

#[test]
fn live_page_loaded_reply_deleted_during_request_stays_deleted() {
    let mut rows = three();
    rows[0]["reply_count"] = json!(1);
    let mut c = Client::online(rows.clone(), 0);
    reconnect(&mut c);
    c.dispatch("MESSAGE_DELETE", json!({"id":"m2","channel_id":A}));
    c.respond(&messages_of(A), page(rows, false));
    assert_eq!(c.row("m1").reply_count, 0);
    assert_eq!(Client::ids(&c.seen.rows), ["m1", "m3"]);
}

#[test]
fn live_page_offline_latest_uses_the_server_edge_even_after_confirmation() {
    let mut c = above_end();
    latest_refresh(&mut c);
    confirm_offline(&mut c);
    c.respond(&messages_of(A), page(span(0, 9), false));
    socket(&mut c, GatewayEvent::Ready);
    let fx = c.respond(&messages_of(A), page(span(11, 16), true));
    gap_after_9(&mut c, &fx);
}

#[test]
fn live_page_echo_of_the_edge_cannot_remove_it() {
    let mut c = above_end();
    c.dispatch("MESSAGE_CREATE", msg(A, "old10", ME, 10));
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old10", ME, 10));
    c.respond(&messages_of(A), page(span(12, 16), true));
    c.command(Command::LoadNewer);
    c.respond(&after(10), slice(11, 16));
    visible(&c, 0, 16);
}

#[test]
fn live_page_refresh_cannot_mark_a_new_tail_read() {
    let mut c = detached_tail();
    finish_reads(&mut c);
    c.dispatch("MESSAGE_CREATE", msg(A, "old17", ALICE, 17));
    c.respond(&around(A, "old16"), slice(4, 16));
    visible(&c, 4, 17);
    assert_eq!(c.mark_reads(), 0);
}

#[test]
fn live_page_superseded_prefetch_never_replaces_a_later_open() {
    let mut c = Client::online(three(), 0);
    c.command(Command::PrefetchChannel(B.into()));
    let (id, req) = c.last(|r| *r == messages_of(B)).unwrap();
    c.dispatch("MESSAGE_CREATE", msg(B, "b1", ALICE, 1));
    c.command(Command::SelectChannel(B.into()));
    c.respond(&messages_of(B), page(vec![msg(B, "b2", ALICE, 2)], false));
    c.command(Command::SelectChannel(A.into()));
    c.input(Input::Http {
        id,
        result: req.decode(page(vec![], false)),
    });
    c.command(Command::SelectChannel(B.into()));
    assert_eq!(Client::ids(&c.seen.rows), ["b2"]);
}

#[test]
fn live_page_missing_replies_and_echo_count_once() {
    for echoed in [false, true] {
        let mut c = above_end();
        latest_refresh(&mut c);
        let mut rows = span(0, 9);
        let m = reply(A, "old10", ME, 10, "old3");
        c.dispatch("MESSAGE_CREATE", m.clone());
        c.dispatch("MESSAGE_CREATE", m.clone());
        rows[3]["reply_count"] = json!(if echoed { 6 } else { 5 });
        if echoed {
            rows.push(m);
        }
        c.respond(&messages_of(A), page(rows, false));
        assert_eq!(c.row("old3").reply_count, 6);
    }
}

#[test]
fn live_page_deleted_unloaded_reply_corrects_only_a_page_that_counted_it() {
    for counted in [false, true] {
        let mut c = Client::online(three(), 0);
        c.command(Command::SelectChannel(B.into()));
        let mut parent = msg(B, "b1", ALICE, 1);
        parent["reply_count"] = json!(if counted { 6 } else { 5 });
        let mut rows = vec![parent];
        if counted {
            rows.push(reply(B, "b2", ME, 2, "b1"));
        }
        c.dispatch("MESSAGE_DELETE", json!({"channel_id":B,"id":"b2"}));
        c.respond(&messages_of(B), page(rows, false));
        assert_eq!(c.row("b1").reply_count, 5);
    }
}

#[test]
fn live_page_created_then_deleted_reply_is_net_zero() {
    let mut c = above_end();
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_CREATE", reply(A, "old10", ME, 10, "old3"));
    c.dispatch("MESSAGE_DELETE", json!({"channel_id":A,"id":"old10"}));
    let mut rows = span(0, 9);
    rows[3]["reply_count"] = json!(5);
    c.respond(&messages_of(A), page(rows, false));
    assert_eq!(c.row("old3").reply_count, 5);
}

#[test]
fn live_page_newer_keeps_the_local_reaction_removal() {
    let mut c = detached();
    c.command(Command::LoadNewer);
    c.dispatch(
        "REACTION_ADD",
        json!({"message_id":"old3","channel_id":A,"user_id":ME,"emoji":"+1"}),
    );
    c.command(thumbs_up("old3"));
    assert!(c
        .state
        .messages()
        .unwrap()
        .get("old3")
        .unwrap()
        .reactions
        .is_empty());
    c.respond(&after(9), slice(10, 16));
    assert!(c
        .state
        .messages()
        .unwrap()
        .get("old3")
        .unwrap()
        .reactions
        .is_empty());
}

#[test]
fn live_page_author_does_not_turn_an_edit_into_a_replacement() {
    let mut rows = span(5, 9);
    rows[0]["is_pinned"] = json!(true);
    rows[0]["reply_count"] = json!(4);
    rows[0]["reactions"] = json!([{"emoji":"+1","count":1,"users":[ME]}]);
    let mut c = Client::online(rows, 0);
    latest_refresh(&mut c);
    let mut edit = msg(A, "old5", ALICE, 5);
    edit["content"] = json!("edited");
    c.dispatch("MESSAGE_UPDATE", edit);
    for after in [false, true] {
        if after {
            c.respond(&messages_of(A), page(span(7, 10), true));
        }
        let row = c.state.messages().unwrap().get("old5").unwrap();
        assert_eq!(row.content, "edited");
        assert!(row.is_pinned);
        assert_eq!(row.reply_count, 4);
        assert_eq!(row.reactions.len(), 1);
    }
}

#[test]
fn live_page_unseen_author_update_cannot_enter_older_history() {
    let mut c = Client::online(span(5, 9), 0);
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_UPDATE", msg(A, "old1", ALICE, 1));
    c.respond(&messages_of(A), page(span(7, 10), true));
    visible(&c, 5, 10);
}

#[test]
fn live_page_embeds_only_do_not_certify_old_text() {
    let mut c = above_end();
    c.dispatch(
        "MESSAGE_UPDATE",
        json!({"id":"old3","channel_id":A,"content_revision":5,"embeds":[]}),
    );
    let m = c.state.messages().unwrap().get("old3").unwrap();
    assert_eq!(m.content_revision.unwrap_or(0), 0);
    c.dispatch(
        "MESSAGE_UPDATE",
        json!({"id":"old3","channel_id":A,"content_revision":4,"content":"four"}),
    );
    assert_eq!(
        c.state.messages().unwrap().get("old3").unwrap().content,
        "four"
    );
}

#[test]
fn live_page_embeds_only_keep_the_loaded_text_at_that_revision() {
    let mut rows = span(0, 9);
    rows[3]["content_revision"] = json!(5);
    rows[3]["content"] = json!("five");
    let mut c = Client::online(rows, 0);
    latest_refresh(&mut c);
    c.dispatch("MESSAGE_UPDATE",json!({"id":"old3","channel_id":A,"content_revision":5,"embeds":[{"url":"https://example.org"}]}));
    let mut stale = span(0, 9);
    stale[3]["content_revision"] = json!(3);
    c.respond(&messages_of(A), page(stale, false));
    let row = c.state.messages().unwrap().get("old3").unwrap();
    assert_eq!(row.content, "five");
    assert_eq!(row.content_revision, Some(5));
    assert_eq!(row.embeds.len(), 1);
}

#[test]
fn live_page_detached_duplicate_reply_never_adds_two_to_the_page() {
    let mut c = reading("old3");
    reconnect(&mut c);
    let row = reply(A, "old17", ME, 17, "old3");
    c.dispatch("MESSAGE_CREATE", row.clone());
    c.dispatch("MESSAGE_CREATE", row);
    c.respond(&around(A, "old3"), slice(1, 9));
    assert_eq!(c.row("old3").reply_count, 1);
    visible(&c, 1, 9);
}

#[test]
fn live_page_newer_applies_patch_reaction_and_pin_to_incoming_rows() {
    let mut c = detached();
    c.command(Command::LoadNewer);
    c.dispatch(
        "MESSAGE_UPDATE",
        json!({"id":"old12","channel_id":A,"content":"changed"}),
    );
    c.dispatch("MESSAGE_PIN", msg(A, "old12", ALICE, 12));
    c.dispatch(
        "REACTION_ADD",
        json!({"message_id":"old12","channel_id":A,"user_id":ME,"emoji":"+1"}),
    );
    c.respond(&after(9), slice(10, 16));
    let row = c.state.messages().unwrap().get("old12").unwrap();
    assert_eq!(row.content, "changed");
    assert!(row.is_pinned);
    assert_eq!(row.reactions.len(), 1);
}

#[test]
fn live_page_offline_around_and_prefetch_keep_the_server_cursor() {
    for prefetch in [false, true] {
        let mut c = Client::online(three(), 0);
        c.command(own_send());
        let (id, req) = c
            .last(|r| matches!(r, ApiRequest::SendMessage { .. }))
            .unwrap();
        if prefetch {
            c.command(Command::SelectChannel(B.into()));
            c.asked.clear();
            c.command(Command::PrefetchChannel(A.into()));
            assert!(c.asked_for(&messages_of(A)));
        } else {
            c.command(jump(A, "old3"));
        }
        socket(&mut c, GatewayEvent::Closed);
        let mut sent = msg(A, "old16", ME, 16);
        sent["nonce"] = json!("local");
        c.input(Input::Http {
            id,
            result: req.decode(sent),
        });
        if prefetch {
            c.respond(&messages_of(A), page(span(1, 9), true));
            c.command(Command::SelectChannel(A.into()));
        } else {
            c.respond(&around(A, "old3"), page(span(1, 9), true));
        }
        assert_eq!(c.seen.rows.last().unwrap().id, "old16");
        c.command(Command::SetAtBottom(false));
        c.command(Command::ScrollAt("old3".into()));
        socket(&mut c, GatewayEvent::Ready);
        c.respond(&messages_of(A), page(span(11, 16), true));
        c.command(Command::LoadNewer);
        assert!(c.asked_for(&after(9)));
    }
}

#[test]
fn removing_a_live_preview_clears_all_open_copies_immediately() {
    let mut ours = msg(A, "mine", ME, 0);
    ours["content"] = json!("https://a.example/");
    ours["content_revision"] = json!(0);
    ours["is_pinned"] = json!(true);
    let mut c = Client::online(vec![ours.clone()], 0);
    c.open_thread("mine", vec![]);
    c.command(Command::Pins(PinsCommand::Open));
    c.respond(&pins_of(A), json!([ours]));
    let preview = |revision| {
        json!({
            "id":"mine", "channel_id":A, "content_revision":revision,
            "embeds":[{"type":"link","url":"https://a.example/","rawTitle":"Preview"}]
        })
    };
    let check = |c: &Client, shown: bool| {
        let message = c.state.messages().unwrap().get("mine").unwrap();
        assert_eq!(message.embeds.len(), usize::from(shown));
        assert_eq!(message.content_revision, Some(0));
        for rows in [&c.seen.rows, &c.seen.thread, &c.seen.pins] {
            let row = rows.iter().find(|r| r.id == "mine").unwrap();
            assert_eq!(row.embeds.contains("a.example"), shown, "{}", row.embeds);
        }
    };
    c.dispatch("MESSAGE_UPDATE", preview(1));
    check(&c, true);
    c.command(Command::RemoveEmbeds("mine".into()));
    check(&c, false);
    c.dispatch("MESSAGE_UPDATE", preview(0));
    check(&c, false);
    c.dispatch("MESSAGE_UPDATE", preview(2));
    check(&c, true);
}
