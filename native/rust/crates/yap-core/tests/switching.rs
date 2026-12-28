//! Instant channel and server switches: the warm cache, stale-while-
//! revalidate, disk windows, prefetches, the channel each server opens on,
//! and the page merge that must not leave a gap.

use std::path::PathBuf;

use serde_json::{json, Value};
use yap_core::store::view::MessageRow;
use yap_core::store::{
    reduce, ApiRequest, ApiResponse, CacheWrite, Command, Dispatch, Effect, GatewayEvent,
    HttpReason, Input, PinsCommand, RequestId, Snapshot, State, ViewDiff, ViewUpdate, WARM_BYTES,
    WARM_ENTRIES, WARM_WINDOW,
};
use yap_core::{ApiError, Token};

const BASE: &str = "https://api.fixture.invalid";
const SERVER: &str = "srv_fixture";
const SERVER_TWO: &str = "srv_fixture_two";
const TEXT: &str = "chan_fixture_text";
const SECOND: &str = "chan_fixture_text_two";
const TWO_TEXT: &str = "chan_two_general";
const TWO_SECOND: &str = "chan_two_random";
const ME: &str = "user_fixture_me";
const DM: &str = "dm_fixture_alice";
/// A wall clock for `Input::UserAt` (epoch ms).
const NOW: i64 = 1_793_000_000_000;

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/protocol/fixtures")
        .join(name);
    let text =
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn message_json(channel: &str, id: &str, at: &str) -> Value {
    let mut data = fixture("dispatch-message-create.json")["d"]["data"].clone();
    data["channel_id"] = json!(channel);
    data["id"] = json!(id);
    data["created_at"] = json!(at);
    data["nonce"] = Value::Null;
    data["content"] = json!(format!("message {id}"));
    data
}

/// `n` messages of a channel, a minute apart from 10:00, oldest first.
fn history(channel: &str, prefix: &str, from: u32, n: u32) -> Vec<Value> {
    (from..from + n)
        .map(|i| {
            let at = format!("2026-11-04T{:02}:{:02}:00.000Z", 10 + i / 60, i % 60);
            message_json(channel, &format!("{prefix}{i:03}"), &at)
        })
        .collect()
}

fn page(messages: Vec<Value>, more: bool) -> Value {
    json!({ "messages": messages, "hasMoreBefore": more })
}

fn messages_of(channel: &str) -> ApiRequest {
    ApiRequest::Messages {
        channel_id: channel.into(),
        before: None,
    }
}

fn channels_of(server: &str) -> ApiRequest {
    ApiRequest::Channels {
        server_id: server.into(),
    }
}

fn tree_one() -> Value {
    let mut body = fixture("channels-response.json");
    let channels = body["channels"].as_array_mut().expect("channels");
    channels.push(json!({
        "id": SECOND, "server_id": SERVER, "name": "random",
        "channel_type": "text", "category_id": "cat_fixture_text", "position": 1,
    }));
    body
}

fn tree_two() -> Value {
    json!({
        "categories": [],
        "channels": [
            { "id": TWO_TEXT, "server_id": SERVER_TWO, "name": "general",
              "channel_type": "text", "position": 0 },
            { "id": TWO_SECOND, "server_id": SERVER_TWO, "name": "random",
              "channel_type": "text", "position": 1 },
        ],
    })
}

/// A tree of `n` text channels `c000`.. in the fixture server.
fn tree_many(n: usize) -> Value {
    let channels: Vec<Value> = (0..n)
        .map(|i| {
            json!({ "id": format!("c{i:03}"), "server_id": SERVER, "name": format!("c{i}"),
                    "channel_type": "text", "position": i })
        })
        .collect();
    json!({ "categories": [], "channels": channels })
}

fn requests(fx: &[Effect]) -> Vec<(RequestId, ApiRequest, HttpReason)> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::Http {
                id,
                request,
                reason,
                ..
            } => Some((*id, request.clone(), *reason)),
            _ => None,
        })
        .collect()
}

fn request_for(fx: &[Effect], wanted: &ApiRequest) -> RequestId {
    requests(fx)
        .into_iter()
        .find(|(_, r, _)| r == wanted)
        .map(|(id, _, _)| id)
        .unwrap_or_else(|| panic!("no {wanted:?} in {fx:#?}"))
}

fn count(fx: &[Effect], wanted: &ApiRequest) -> usize {
    requests(fx).iter().filter(|(_, r, _)| r == wanted).count()
}

fn views(fx: &[Effect]) -> Vec<&ViewUpdate> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(update) => Some(update),
            _ => None,
        })
        .collect()
}

fn message_diffs(fx: &[Effect]) -> Vec<&ViewDiff<MessageRow>> {
    views(fx)
        .into_iter()
        .filter_map(|v| match v {
            ViewUpdate::Messages(diff) => Some(&**diff),
            _ => None,
        })
        .collect()
}

/// The rows of the last message reset in `fx`.
fn reset_rows(fx: &[Effect]) -> Option<Vec<String>> {
    message_diffs(fx).into_iter().rev().find_map(|d| match d {
        ViewDiff::Reset(rows) => Some(rows.iter().map(|r| r.id.clone()).collect()),
        _ => None,
    })
}

fn loading(fx: &[Effect]) -> Vec<bool> {
    views(fx)
        .into_iter()
        .filter_map(|v| match v {
            ViewUpdate::PageLoading(on) => Some(*on),
            _ => None,
        })
        .collect()
}

fn ids(state: &State) -> Vec<String> {
    state
        .messages()
        .map(|log| log.iter().map(|m| m.id.clone()).collect())
        .unwrap_or_default()
}

struct Client {
    state: State,
    /// Every effect so far (a request asked for during the boot).
    asked: Vec<Effect>,
}

impl Client {
    fn input(&mut self, input: Input) -> Vec<Effect> {
        let fx = reduce(&mut self.state, input);
        self.asked.extend(fx.iter().cloned());
        fx
    }

    fn command(&mut self, command: Command) -> Vec<Effect> {
        self.input(Input::User(command))
    }

    /// A command at a wall clock time.
    fn at(&mut self, now_ms: i64, command: Command) -> Vec<Effect> {
        self.input(Input::UserAt { command, now_ms })
    }

    fn respond(&mut self, id: RequestId, request: &ApiRequest, body: Value) -> Vec<Effect> {
        let result = request.decode(body);
        self.input(Input::Http { id, result })
    }

    /// Answers the page `fx` asked for `channel` with `body`.
    fn page(&mut self, fx: &[Effect], channel: &str, body: Value) -> Vec<Effect> {
        let request = messages_of(channel);
        self.respond(request_for(fx, &request), &request, body)
    }

    fn gateway(&mut self, event: GatewayEvent) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        self.input(Input::Gateway { session, event })
    }

    fn dispatch(&mut self, event: &str, data: Value) -> Vec<Effect> {
        let dispatch = Dispatch::decode(event, data).expect("decodes");
        self.gateway(GatewayEvent::Dispatch(dispatch))
    }

    /// Signed in on the fixture server's `TEXT` (two messages), with the
    /// second server's tree loaded too, and the gateway up.
    fn boot_with(tree: Value) -> Self {
        let mut client = Self {
            state: State::new(BASE),
            asked: Vec::new(),
        };
        let fx = client.command(Command::UseToken("tok_fixture".into()));
        let me = request_for(&fx, &ApiRequest::Me);
        let servers = request_for(&fx, &ApiRequest::Servers);
        let after_me = client.respond(me, &ApiRequest::Me, fixture("user-me.json"));
        let dms = json!([{ "id": DM, "channel_type": "dm", "name": "x", "created_at": null,
            "recipient": { "id": "user_fixture_alice", "username": "alice",
                           "display_name": "Alice", "avatar_url": null, "status": "online" } }]);
        client.respond(
            request_for(&after_me, &ApiRequest::Dms),
            &ApiRequest::Dms,
            dms,
        );
        let fx = client.respond(servers, &ApiRequest::Servers, fixture("servers-list.json"));
        let two = channels_of(SERVER_TWO);
        client.respond(request_for(&fx, &two), &two, tree_two());
        let members = ApiRequest::Members {
            server_id: SERVER.into(),
        };
        client.respond(request_for(&fx, &members), &members, json!([]));
        let one = channels_of(SERVER);
        let fx = client.respond(request_for(&fx, &one), &one, tree);
        let first = client
            .state
            .active_channel()
            .expect("a channel opened")
            .to_owned();
        client.page(&fx, &first, page(history(&first, "a", 0, 2), false));
        client.gateway(GatewayEvent::Ready);
        client
    }

    fn boot() -> Self {
        Self::boot_with(tree_one())
    }

    /// Opens `channel` and answers its page with `messages`.
    fn visit(&mut self, channel: &str, messages: Vec<Value>) -> Vec<Effect> {
        let fx = self.command(Command::SelectChannel(channel.into()));
        let mut all = fx.clone();
        if count(&fx, &messages_of(channel)) > 0 {
            all.extend(self.page(&fx, channel, page(messages, false)));
        }
        all
    }
}

// Warm channels

#[test]
fn a_channel_visited_before_should_show_at_once_and_revalidate_quietly() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    let fx = client.command(Command::SelectChannel(TEXT.into()));
    // Its rows in the same batch: no skeleton, no empty list first.
    assert_eq!(reset_rows(&fx), Some(vec!["a000".into(), "a001".into()]));
    assert!(!loading(&fx).contains(&true), "{:?}", loading(&fx));
    assert_eq!(count(&fx, &messages_of(TEXT)), 1);
    let (_, _, reason) = requests(&fx)
        .into_iter()
        .find(|(_, r, _)| *r == messages_of(TEXT))
        .expect("revalidate");
    assert_eq!(reason, HttpReason::Revalidate);
    // The same page again changes nothing on screen.
    let fx = client.page(&fx, TEXT, page(history(TEXT, "a", 0, 2), false));
    assert!(message_diffs(&fx).is_empty(), "{fx:#?}");
    // A newer message in the refetch is one insert.
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    let fx = client.command(Command::SelectChannel(TEXT.into()));
    let fx = client.page(&fx, TEXT, page(history(TEXT, "a", 0, 3), false));
    assert!(
        matches!(message_diffs(&fx)[..], [ViewDiff::Insert { at: 2, .. }]),
        "{fx:#?}"
    );
}

#[test]
fn a_fresh_warm_channel_should_open_without_any_request() {
    let mut client = Client::boot();
    let fx = client.at(NOW, Command::SelectChannel(SECOND.into()));
    client.page(&fx, SECOND, page(history(SECOND, "b", 0, 3), false));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    // Confirmed 2 s ago in this gateway session: shown, not asked again.
    let fx = client.at(NOW + 2_000, Command::SelectChannel(SECOND.into()));
    assert_eq!(count(&fx, &messages_of(SECOND)), 0, "{fx:#?}");
    assert_eq!(loading(&fx), vec![false]);
    assert_eq!(reset_rows(&fx).map(|r| r.len()), Some(3));
    // After the fresh window it is asked again.
    client.at(NOW + 3_000, Command::SelectChannel(TEXT.into()));
    let fx = client.at(NOW + 40_000, Command::SelectChannel(SECOND.into()));
    assert_eq!(count(&fx, &messages_of(SECOND)), 1);
}

#[test]
fn a_fresh_gateway_session_should_make_every_warm_channel_revalidate() {
    let mut client = Client::boot();
    assert_eq!(client.state.gateway_generation(), 1);
    let fx = client.at(NOW, Command::SelectChannel(SECOND.into()));
    client.page(&fx, SECOND, page(history(SECOND, "b", 0, 3), false));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    client.gateway(GatewayEvent::Closed);
    let fx = client.gateway(GatewayEvent::Ready);
    assert_eq!(client.state.gateway_generation(), 2);
    // The shown server's members and the DM list come again too.
    assert_eq!(
        count(
            &fx,
            &ApiRequest::Members {
                server_id: SERVER.into()
            }
        ),
        1
    );
    assert_eq!(count(&fx, &ApiRequest::Dms), 1);
    // The open channel refetches without its skeleton.
    assert!(!loading(&fx).contains(&true));
    let fx = client.at(NOW + 2_000, Command::SelectChannel(SECOND.into()));
    assert_eq!(count(&fx, &messages_of(SECOND)), 1);
    // A resume keeps the session: nothing is lost, nothing bumps.
    client.gateway(GatewayEvent::Closed);
    client.gateway(GatewayEvent::Resumed);
    assert_eq!(client.state.gateway_generation(), 2);
}

#[test]
fn the_open_channel_chosen_again_should_load_afresh() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectChannel(TEXT.into()));
    assert_eq!(reset_rows(&fx), Some(Vec::new()));
    assert!(loading(&fx).contains(&true));
}

#[test]
fn events_should_keep_a_warm_channel_current() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    client.command(Command::SelectChannel(TEXT.into()));
    let warm = |c: &Client| -> Vec<String> {
        let entry = c.state.warm().get(SECOND).expect("warm");
        entry.log.iter().map(|m| m.id.clone()).collect()
    };
    // A new message goes in at its newest end.
    client.dispatch(
        "MESSAGE_CREATE",
        message_json(SECOND, "b100", "2026-11-04T12:00:00.000Z"),
    );
    assert_eq!(warm(&client), ["b000", "b001", "b002", "b100"]);
    // An edit, a reaction and a delete.
    client.dispatch(
        "MESSAGE_UPDATE",
        json!({ "id": "b001", "channel_id": SECOND, "content": "edited", "content_revision": 1 }),
    );
    client.dispatch(
        "REACTION_ADD",
        json!({ "message_id": "b002", "channel_id": SECOND, "user_id": "user_fixture_alice", "emoji": "👍" }),
    );
    let fx = client.dispatch(
        "MESSAGE_DELETE",
        json!({ "id": "b000", "channel_id": SECOND }),
    );
    assert_eq!(warm(&client), ["b001", "b002", "b100"]);
    // Nothing of it reaches the open list, and the disk copy follows.
    assert!(message_diffs(&fx).is_empty());
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::CacheWrite { write: CacheWrite::Messages { channel_id, .. }, .. } if channel_id == SECOND
    )));
    let entry = client.state.warm().get(SECOND).expect("warm");
    assert_eq!(entry.log.get("b001").expect("b001").content, "edited");
    assert_eq!(entry.log.get("b002").expect("b002").reactions.len(), 1);
    // Returning shows all of it at once.
    let fx = client.command(Command::SelectChannel(SECOND.into()));
    assert_eq!(
        reset_rows(&fx),
        Some(vec!["b001".into(), "b002".into(), "b100".into()])
    );
}

#[test]
fn an_older_message_for_a_warm_channel_should_not_go_in_at_its_end() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 10, 3));
    client.command(Command::SelectChannel(TEXT.into()));
    // A full update of a message older than the warm window.
    let mut old = message_json(SECOND, "b001", "2026-11-04T10:01:00.000Z");
    old["author"] = json!({ "id": "user_fixture_alice", "username": "alice" });
    client.dispatch("MESSAGE_UPDATE", old);
    let entry = client.state.warm().get(SECOND).expect("warm");
    assert!(entry.log.get("b001").is_none());
}

#[test]
fn a_deleted_channel_should_leave_the_warm_cache() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    client.command(Command::SelectChannel(TEXT.into()));
    assert!(client.state.warm().contains(SECOND));
    client.dispatch(
        "CHANNEL_DELETE",
        json!({ "id": SECOND, "server_id": SERVER }),
    );
    assert!(!client.state.warm().contains(SECOND));
}

#[test]
fn a_channel_missing_from_a_refetched_tree_should_leave_the_warm_cache() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    client.command(Command::SelectChannel(TEXT.into()));
    // Access lost: the tree comes back without it.
    let fx = client.command(Command::SelectServer(SERVER.into()));
    let one = channels_of(SERVER);
    client.respond(
        request_for(&fx, &one),
        &one,
        fixture("channels-response.json"),
    );
    assert!(!client.state.warm().contains(SECOND));
}

#[test]
fn sign_out_should_empty_the_warm_cache() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    client.command(Command::SelectChannel(TEXT.into()));
    client.command(Command::SignOut);
    assert!(client.state.warm().is_empty());
    assert_eq!(client.state.last_channel(SERVER), None);
}

// The divider

/// `c000` read at its end (where it reopens), out of the warm cache, and
/// written to since: the late message's JSON.
fn left_at_its_end_and_written_to(client: &mut Client, many: usize) -> Value {
    let reads = ApiRequest::ReadStates;
    let asked = request_for(&client.asked, &reads);
    client.respond(
        asked,
        &reads,
        json!({ "read_states": [], "last_messages": [] }),
    );
    client.command(Command::SetAtBottom(true));
    for i in 1..many {
        let id = format!("c{i:03}");
        client.visit(&id, history(&id, "m", 0, 2));
    }
    assert!(!client.state.warm().contains("c000"));
    let late = message_json("c000", "a002", "2026-11-04T11:00:00.000Z");
    client.dispatch("MESSAGE_CREATE", late.clone());
    assert!(client.state.is_unread("c000"));
    late
}

#[test]
fn a_cold_channel_left_at_its_end_and_picked_out_of_view_should_keep_its_divider() {
    let many = WARM_ENTRIES + 2;
    let mut client = Client::boot_with(tree_many(many));
    let late = left_at_its_end_and_written_to(&mut client, many);
    // A phone: picked in the drawer, out of view; the chat slides in
    // before the page answers.
    client.command(Command::SetFocused(false));
    let fx = client.command(Command::SelectChannel("c000".into()));
    client.command(Command::SetFocused(true));
    let mut rows = history("c000", "a", 0, 2);
    rows.push(late);
    client.page(&fx, "c000", page(rows, false));
    let divider = client.state.divider().map(|d| d.message_id.as_str());
    assert_eq!(divider, Some("a002"));
}

#[test]
fn a_disk_window_shown_after_focus_should_keep_the_divider_of_a_pick_out_of_view() {
    let many = WARM_ENTRIES + 2;
    let mut client = Client::boot_with(tree_many(many));
    let late = left_at_its_end_and_written_to(&mut client, many);
    client.command(Command::SetFocused(false));
    client.command(Command::SelectChannel("c000".into()));
    client.command(Command::SetFocused(true));
    let mut rows = history("c000", "a", 0, 2);
    rows.push(late);
    let messages = rows
        .into_iter()
        .map(|m| serde_json::from_value(m).expect("message"))
        .collect();
    client.input(Input::WindowLoaded {
        channel_id: "c000".into(),
        messages,
    });
    let divider = client.state.divider().map(|d| d.message_id.as_str());
    assert_eq!(divider, Some("a002"));
}

#[test]
fn a_cold_channel_left_at_its_end_and_picked_in_view_should_open_without_a_divider() {
    let many = WARM_ENTRIES + 2;
    let mut client = Client::boot_with(tree_many(many));
    let late = left_at_its_end_and_written_to(&mut client, many);
    // The desktop: picked in a focused window.
    let fx = client.command(Command::SelectChannel("c000".into()));
    let mut rows = history("c000", "a", 0, 2);
    rows.push(late);
    client.page(&fx, "c000", page(rows, false));
    assert!(client.state.divider().is_none());
}

// Caps

#[test]
fn the_warm_cache_should_keep_at_most_its_entries() {
    let mut client = Client::boot_with(tree_many(WARM_ENTRIES + 6));
    for i in 0..WARM_ENTRIES + 6 {
        let id = format!("c{i:03}");
        client.visit(&id, history(&id, "m", 0, 2));
    }
    let warm = client.state.warm();
    assert_eq!(warm.len(), WARM_ENTRIES);
    // The least recently used went first; the open one is never in it.
    let last = format!("c{:03}", WARM_ENTRIES + 5);
    assert!(!warm.contains(&last));
    assert!(warm.contains(&format!("c{:03}", WARM_ENTRIES + 4)));
    assert!(!warm.contains("c000"));
}

#[test]
fn the_warm_cache_should_stay_within_its_bytes() {
    let mut client = Client::boot_with(tree_many(20));
    let big = "x".repeat(4_000);
    for i in 0..20 {
        let id = format!("c{i:03}");
        let mut rows = history(&id, "m", 0, 100);
        for row in &mut rows {
            row["content"] = json!(big);
        }
        client.visit(&id, rows);
    }
    let warm = client.state.warm();
    assert!(warm.bytes() <= WARM_BYTES, "{} bytes", warm.bytes());
    assert!(warm.len() < 19, "{} entries", warm.len());
    assert!(warm.len() >= 10, "{} entries", warm.len());
}

#[test]
fn a_long_log_should_be_trimmed_to_its_newest_window_when_left() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectChannel(SECOND.into()));
    client.page(&fx, SECOND, page(history(SECOND, "b", 0, 150), true));
    client.command(Command::SelectChannel(TEXT.into()));
    let entry = client.state.warm().get(SECOND).expect("warm");
    assert_eq!(entry.log.len(), WARM_WINDOW);
    assert!(entry.log.has_more_before);
    assert_eq!(entry.log.first().map(|m| m.id.as_str()), Some("b050"));
}

// The page merge

/// The last session, with `cached` as the open channel's window.
fn snapshot(cached: Vec<Value>) -> Snapshot {
    Snapshot {
        me: serde_json::from_value(fixture("user-me.json")).expect("me"),
        servers: serde_json::from_value(fixture("servers-list.json")).expect("servers"),
        channels: vec![(
            SERVER.into(),
            serde_json::from_value(tree_one()).expect("channels"),
        )],
        active_server: Some(SERVER.into()),
        active_channel: Some(TEXT.into()),
        messages: cached
            .into_iter()
            .map(|m| serde_json::from_value(m).expect("message"))
            .collect(),
        written_at_ms: 0,
        voice: None,
        scroll_positions: Vec::new(),
        last_channels: vec![(SERVER_TWO.into(), TWO_SECOND.into())],
        collapsed_categories: Vec::new(),
    }
}

fn launch(snapshot: Snapshot) -> (Client, Vec<Effect>) {
    let mut client = Client {
        state: State::new(BASE),
        asked: Vec::new(),
    };
    client.command(Command::Start);
    client.input(Input::TokenLoaded(Some(Token::new("tok_fixture"))));
    let fx = client.input(Input::SnapshotLoaded(Some(Box::new(snapshot))));
    (client, fx)
}

#[test]
fn a_page_newer_than_the_cached_rows_should_drop_them_instead_of_leaving_a_gap() {
    // Cached: 0..5. Since then 60 arrived; the page is the newest 50.
    let (mut client, fx) = launch(snapshot(history(TEXT, "m", 0, 5)));
    assert_eq!(ids(&client.state).len(), 5);
    client.page(&fx, TEXT, page(history(TEXT, "m", 15, 50), true));
    let shown = ids(&client.state);
    assert_eq!(shown.len(), 50);
    assert_eq!(shown.first().map(String::as_str), Some("m015"));
    assert!(client.state.messages().expect("log").has_more_before);
}

#[test]
fn a_page_that_overlaps_the_cached_rows_should_keep_the_older_ones() {
    let (mut client, fx) = launch(snapshot(history(TEXT, "m", 0, 10)));
    client.page(&fx, TEXT, page(history(TEXT, "m", 8, 50), true));
    let shown = ids(&client.state);
    assert_eq!(shown.len(), 58);
    assert_eq!(shown.first().map(String::as_str), Some("m000"));
}

#[test]
fn a_snapshot_should_bring_back_the_collapsed_categories() {
    let mut last = snapshot(history(TEXT, "m", 0, 2));
    last.collapsed_categories = vec!["cat_fixture_voice".into()];
    let (client, fx) = launch(last);
    let rows = views(&fx)
        .into_iter()
        .rev()
        .find_map(|v| match v {
            ViewUpdate::Channels(ViewDiff::Reset(rows)) if !rows.is_empty() => Some(rows.clone()),
            _ => None,
        })
        .expect("the cached tree");
    let folded: Vec<(&str, bool)> = rows.iter().map(|r| (r.id.as_str(), r.folded)).collect();
    assert_eq!(
        folded,
        [
            ("cat_fixture_text", false),
            ("chan_fixture_text", false),
            (SECOND, false),
            ("cat_fixture_voice", true),
            ("chan_fixture_voice", true),
        ]
    );
    assert!(client
        .state
        .collapsed_categories()
        .contains("cat_fixture_voice"));
}

#[test]
fn a_snapshot_should_bring_back_the_channel_each_server_opens_on() {
    let (client, _) = launch(snapshot(history(TEXT, "m", 0, 2)));
    assert_eq!(client.state.last_channel(SERVER_TWO), Some(TWO_SECOND));
}

// Servers

#[test]
fn a_loaded_server_should_show_its_tree_and_channel_before_its_channels_answer() {
    let mut client = Client::boot();
    let fx = client.at(NOW, Command::SelectServer(SERVER_TWO.into()));
    let tree_at = views(&fx)
        .iter()
        .position(|v| matches!(v, ViewUpdate::Channels(ViewDiff::Reset(rows)) if !rows.is_empty()))
        .expect("the tree in the same batch");
    let channel_at = views(&fx)
        .iter()
        .position(|v| matches!(v, ViewUpdate::ActiveChannel { id, .. } if id == TWO_TEXT))
        .expect("its channel in the same batch");
    assert!(tree_at < channel_at);
    assert_eq!(client.state.active_channel(), Some(TWO_TEXT));
    // The tree is revalidated in the background, the page fetched.
    let (_, _, reason) = requests(&fx)
        .into_iter()
        .find(|(_, r, _)| *r == channels_of(SERVER_TWO))
        .expect("tree refetch");
    assert_eq!(reason, HttpReason::Revalidate);
    assert_eq!(count(&fx, &messages_of(TWO_TEXT)), 1);
    // The tree's answer keeps the open channel and changes no row.
    let two = channels_of(SERVER_TWO);
    let answer = client.respond(request_for(&fx, &two), &two, tree_two());
    assert_eq!(client.state.active_channel(), Some(TWO_TEXT));
    assert!(message_diffs(&answer).is_empty(), "{answer:#?}");
}

#[test]
fn a_server_should_open_on_the_channel_last_opened_there() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectServer(SERVER_TWO.into()));
    client.page(&fx, TWO_TEXT, page(history(TWO_TEXT, "t", 0, 2), false));
    let fx = client.visit(TWO_SECOND, history(TWO_SECOND, "r", 0, 2));
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::CacheWrite {
            write: CacheWrite::LastChannel { server_id, channel_id },
            ..
        } if server_id == SERVER_TWO && channel_id == TWO_SECOND
    )));
    client.command(Command::SelectServer(SERVER.into()));
    assert_eq!(client.state.active_channel(), Some(TEXT));
    let fx = client.command(Command::SelectServer(SERVER_TWO.into()));
    assert_eq!(client.state.active_channel(), Some(TWO_SECOND));
    // Warm from before: at once.
    assert_eq!(reset_rows(&fx), Some(vec!["r000".into(), "r001".into()]));
    assert!(!loading(&fx).contains(&true));
}

#[test]
fn a_tree_that_answers_should_open_the_remembered_channel() {
    // No tree loaded for the second server: its answer picks the channel.
    let mut client = Client::boot();
    client.state = {
        let (launched, _) = launch(snapshot(history(TEXT, "m", 0, 2)));
        launched.state
    };
    let fx = client.command(Command::SelectServer(SERVER_TWO.into()));
    let two = channels_of(SERVER_TWO);
    client.respond(request_for(&fx, &two), &two, tree_two());
    assert_eq!(client.state.active_channel(), Some(TWO_SECOND));
}

// Prefetch

#[test]
fn a_prefetch_should_fill_the_warm_cache_without_touching_the_screen() {
    let mut client = Client::boot();
    let fx = client.command(Command::PrefetchChannel(SECOND.into()));
    let found = requests(&fx);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].2, HttpReason::Prefetch);
    let answer = client.page(&fx, SECOND, page(history(SECOND, "b", 0, 3), false));
    assert!(message_diffs(&answer).is_empty());
    assert_eq!(client.state.active_channel(), Some(TEXT));
    assert!(client.state.warm().contains(SECOND));
    let fx = client.command(Command::SelectChannel(SECOND.into()));
    assert_eq!(reset_rows(&fx).map(|r| r.len()), Some(3));
}

#[test]
fn prefetches_should_be_bounded_and_skip_the_open_and_fresh_channels() {
    let mut client = Client::boot_with(tree_many(6));
    let open = client.state.active_channel().expect("open").to_owned();
    assert!(requests(&client.command(Command::PrefetchChannel(open))).is_empty());
    let mut asked = 0;
    for i in 1..5 {
        asked += requests(&client.command(Command::PrefetchChannel(format!("c{i:03}")))).len();
    }
    assert_eq!(asked, 2);
    // The same channel twice is one request.
    let mut client = Client::boot();
    let first = requests(&client.at(NOW, Command::PrefetchChannel(SECOND.into())));
    assert_eq!(first.len(), 1);
    assert!(requests(&client.at(NOW, Command::PrefetchChannel(SECOND.into()))).is_empty());
    let request = messages_of(SECOND);
    client.respond(
        first[0].0,
        &request,
        page(history(SECOND, "b", 0, 3), false),
    );
    // Warm and fresh now: no second fetch.
    assert!(requests(&client.at(NOW + 1_000, Command::PrefetchChannel(SECOND.into()))).is_empty());
}

// The disk window

#[test]
fn a_channel_not_warm_should_show_its_disk_window_while_the_page_loads() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectChannel(SECOND.into()));
    assert!(fx.contains(&Effect::LoadWindow {
        user_id: ME.into(),
        channel_id: SECOND.into(),
    }));
    assert!(loading(&fx).contains(&true));
    let rows: Vec<_> = history(SECOND, "b", 0, 3)
        .into_iter()
        .map(|m| serde_json::from_value(m).expect("message"))
        .collect();
    let shown = client.input(Input::WindowLoaded {
        channel_id: SECOND.into(),
        messages: rows,
    });
    assert_eq!(loading(&shown), vec![false]);
    assert_eq!(reset_rows(&shown).map(|r| r.len()), Some(3));
    // The page revalidates it: only the new row goes in.
    let answer = client.page(&fx, SECOND, page(history(SECOND, "b", 0, 4), false));
    assert!(
        matches!(message_diffs(&answer)[..], [ViewDiff::Insert { at: 3, .. }]),
        "{answer:#?}"
    );
}

#[test]
fn a_disk_window_after_the_page_should_be_ignored() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectChannel(SECOND.into()));
    client.page(&fx, SECOND, page(history(SECOND, "b", 0, 4), false));
    let late = client.input(Input::WindowLoaded {
        channel_id: SECOND.into(),
        messages: vec![serde_json::from_value(message_json(
            SECOND,
            "b000",
            "2026-11-04T10:00:00.000Z",
        ))
        .expect("message")],
    });
    assert!(message_diffs(&late).is_empty());
    assert_eq!(ids(&client.state).len(), 4);
}

// Pins

#[test]
fn pins_seen_before_should_show_at_once_and_be_asked_for_again() {
    use yap_core::store::{ThreadRequest, ThreadResponse};
    let pins_of = |c: &str| {
        ApiRequest::Threads(ThreadRequest::Pins {
            channel_id: c.into(),
        })
    };
    let mut client = Client::boot();
    let fx = client.command(Command::Pins(PinsCommand::Open));
    let pinned = json!([message_json(TEXT, "a000", "2026-11-04T10:00:00.000Z")]);
    let req = pins_of(TEXT);
    let result = req.decode(pinned);
    assert!(matches!(
        result,
        Ok(ApiResponse::Threads(ThreadResponse::Pins(_)))
    ));
    client.input(Input::Http {
        id: request_for(&fx, &req),
        result,
    });
    client.visit(SECOND, history(SECOND, "b", 0, 1));
    client.command(Command::Pins(PinsCommand::Open));
    client.command(Command::SelectChannel(TEXT.into()));
    let fx = client.command(Command::Pins(PinsCommand::Open));
    assert_eq!(count(&fx, &pins_of(TEXT)), 1);
    let panels = views(&fx)
        .into_iter()
        .rev()
        .find_map(|v| match v {
            ViewUpdate::Panels(view) => Some(view.clone()),
            _ => None,
        })
        .expect("panels");
    assert!(!panels.pins_loading);
    assert_eq!(panels.pins_count, 1);
}

// Home and DMs

#[test]
fn the_home_key_should_open_the_last_dm() {
    let mut client = Client::boot();
    // No DM opened yet: Home as before (Friends).
    client.command(Command::SelectHomeLast);
    assert!(client.state.home());
    assert_eq!(client.state.active_channel(), None);
    let fx = client.visit(DM, history(DM, "d", 0, 2));
    assert!(fx.iter().any(|e| matches!(
        e,
        Effect::CacheWrite {
            write: CacheWrite::LastChannel { server_id, channel_id },
            ..
        } if server_id == "@me" && channel_id == DM
    )));
    client.command(Command::SelectServer(SERVER.into()));
    assert!(!client.state.home());
    let fx = client.command(Command::SelectHomeLast);
    assert!(client.state.home());
    assert_eq!(client.state.active_channel(), Some(DM));
    assert_eq!(reset_rows(&fx).map(|r| r.len()), Some(2));
    // Home itself (the Friends row) still closes the DM.
    client.command(Command::SelectHome);
    assert_eq!(client.state.active_channel(), None);
}

#[test]
fn a_warm_dm_should_always_be_asked_again() {
    let mut client = Client::boot();
    let fx = client.at(NOW, Command::SelectChannel(DM.into()));
    client.page(&fx, DM, page(history(DM, "d", 0, 2), false));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    // A DM's edits and deletes reach only its subscribers.
    let fx = client.at(NOW + 2_000, Command::SelectChannel(DM.into()));
    assert_eq!(reset_rows(&fx).map(|r| r.len()), Some(2));
    assert_eq!(count(&fx, &messages_of(DM)), 1);
}

// Keyboard navigation

fn navigate(client: &mut Client, forward: bool, unread: bool) -> Option<String> {
    client.command(Command::NavigateChannel { forward, unread });
    client.state.active_channel().map(str::to_owned)
}

#[test]
fn alt_up_and_down_should_walk_the_text_channels_in_sidebar_order() {
    let mut client = Client::boot();
    assert_eq!(client.state.active_channel(), Some(TEXT));
    // The voice channel between them is passed over; the walk wraps.
    assert_eq!(navigate(&mut client, true, false).as_deref(), Some(SECOND));
    assert_eq!(navigate(&mut client, true, false).as_deref(), Some(TEXT));
    assert_eq!(navigate(&mut client, false, false).as_deref(), Some(SECOND));
}

#[test]
fn the_unread_keys_should_stop_only_on_unread_channels() {
    let mut client = Client::boot_with(tree_many(4));
    assert_eq!(client.state.active_channel(), Some("c000"));
    // Nothing unread: nothing moves.
    assert_eq!(navigate(&mut client, true, true).as_deref(), Some("c000"));
    client.dispatch(
        "MESSAGE_CREATE",
        message_json("c002", "x1", "2026-11-04T12:00:00.000Z"),
    );
    assert_eq!(navigate(&mut client, true, true).as_deref(), Some("c002"));
    client.dispatch(
        "MESSAGE_CREATE",
        message_json("c001", "x2", "2026-11-04T12:01:00.000Z"),
    );
    assert_eq!(navigate(&mut client, false, true).as_deref(), Some("c001"));
}

#[test]
fn ctrl_alt_up_and_down_should_walk_home_and_the_servers() {
    let mut client = Client::boot();
    client.command(Command::NavigateServer { forward: true });
    assert_eq!(client.state.active_server(), Some(SERVER_TWO));
    assert_eq!(client.state.active_channel(), Some(TWO_TEXT));
    client.command(Command::NavigateServer { forward: true });
    assert!(client.state.home());
    client.command(Command::NavigateServer { forward: true });
    assert!(!client.state.home());
    assert_eq!(client.state.active_server(), Some(SERVER));
    client.command(Command::NavigateServer { forward: false });
    assert!(client.state.home());
}

#[test]
fn alt_down_at_home_should_walk_the_dms() {
    let mut client = Client::boot();
    client.command(Command::SelectHome);
    assert_eq!(navigate(&mut client, true, false).as_deref(), Some(DM));
}

#[test]
fn the_server_already_shown_chosen_again_should_keep_its_open_channel() {
    let mut client = Client::boot();
    let fx = client.command(Command::SelectServer(SERVER.into()));
    assert_eq!(reset_rows(&fx), None, "{fx:#?}");
    assert_eq!(count(&fx, &messages_of(TEXT)), 0);
    assert_eq!(count(&fx, &channels_of(SERVER)), 1);
    assert!(!loading(&fx).contains(&true));
    assert_eq!(client.state.active_channel(), Some(TEXT));
}

#[test]
fn a_lost_open_channel_should_not_come_back_as_warm() {
    let mut client = Client::boot();
    client.visit(SECOND, history(SECOND, "b", 0, 3));
    // SECOND is open; the refetched tree no longer lists it.
    let fx = client.command(Command::SelectServer(SERVER.into()));
    let one = channels_of(SERVER);
    client.respond(
        request_for(&fx, &one),
        &one,
        fixture("channels-response.json"),
    );
    assert_eq!(client.state.active_channel(), Some(TEXT));
    assert!(!client.state.warm().contains(SECOND));
}

#[test]
fn a_prefetch_asked_before_a_fresh_session_should_not_count_as_fresh() {
    let mut client = Client::boot();
    let fx = client.at(NOW, Command::PrefetchChannel(SECOND.into()));
    client.gateway(GatewayEvent::Closed);
    client.gateway(GatewayEvent::Ready);
    client.page(&fx, SECOND, page(history(SECOND, "b", 0, 3), false));
    let fx = client.at(NOW + 1_000, Command::SelectChannel(SECOND.into()));
    assert_eq!(reset_rows(&fx).map(|r| r.len()), Some(3));
    assert_eq!(count(&fx, &messages_of(SECOND)), 1);
}

// Edits in flight

/// SECOND with our message `mine`, open and confirmed at `NOW`.
fn own_message_open() -> Client {
    let mut client = Client::boot();
    let fx = client.at(NOW, Command::SelectChannel(SECOND.into()));
    client.page(&fx, SECOND, page(vec![mine("message mine", 0)], false));
    client
}

fn mine(content: &str, revision: i64) -> Value {
    let mut mine = message_json(SECOND, "mine", "2026-11-04T10:00:00.000Z");
    mine["author_id"] = json!(ME);
    mine["content"] = json!(content);
    mine["content_revision"] = json!(revision);
    mine
}

fn edit_of(content: &str) -> ApiRequest {
    ApiRequest::EditMessage {
        channel_id: SECOND.into(),
        message_id: "mine".into(),
        content: content.into(),
    }
}

fn edit_mine(client: &mut Client, content: &str) -> Vec<Effect> {
    client.command(Command::EditMessage {
        message_id: "mine".into(),
        content: content.into(),
    })
}

fn refuse(client: &mut Client, id: RequestId) -> Vec<Effect> {
    client.input(Input::Http {
        id,
        result: Err(ApiError::Network("offline".into())),
    })
}

/// The text of `mine` in the open list, or in its warm copy.
fn mine_text(client: &Client) -> String {
    let open = client.state.messages().filter(|l| l.channel_id == SECOND);
    let log = open.unwrap_or_else(|| &client.state.warm().get(SECOND).expect("warm").log);
    log.get("mine").expect("mine").content.clone()
}

#[test]
fn an_edit_refused_after_a_switch_should_not_stay_in_the_warm_copy() {
    let mut client = own_message_open();
    let id = request_for(&edit_mine(&mut client, "unsent"), &edit_of("unsent"));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    let fx = refuse(&mut client, id);
    // The disk copy too.
    let disk = fx.iter().rev().find_map(|e| match e {
        Effect::CacheWrite {
            write:
                CacheWrite::Messages {
                    channel_id,
                    messages,
                },
            ..
        } if channel_id == SECOND => Some(messages[0].content.clone()),
        _ => None,
    });
    assert_eq!(disk.as_deref(), Some("message mine"));
    assert!(message_diffs(&fx).is_empty());
    // Shown again without a refetch.
    let back = client.at(NOW + 2_000, Command::SelectChannel(SECOND.into()));
    assert_eq!(count(&back, &messages_of(SECOND)), 0);
    assert_eq!(mine_text(&client), "message mine");
}

/// Another message writes the warm channel during the flight, and so does the
/// first answer.
#[test]
fn an_unsaved_edit_of_a_warm_channel_does_not_reach_the_disk() {
    let disk = |fx: &[Effect]| {
        fx.iter().rev().find_map(|e| match e {
            Effect::CacheWrite {
                write: CacheWrite::Messages { messages, .. },
                ..
            } => messages.iter().find(|m| m.id == "mine").cloned(),
            _ => None,
        })
    };
    let mut client = own_message_open();
    let id = request_for(&edit_mine(&mut client, "one"), &edit_of("one"));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    let late = message_json(SECOND, "late", "2026-11-04T11:00:00.000Z");
    let fx = client.dispatch("MESSAGE_CREATE", late);
    assert_eq!(disk(&fx).expect("written").content, "message mine");
    client.at(NOW + 2_000, Command::SelectChannel(SECOND.into()));
    edit_mine(&mut client, "two");
    client.at(NOW + 3_000, Command::SelectChannel(TEXT.into()));
    let fx = client.respond(id, &edit_of("one"), mine("one", 1));
    assert_eq!(disk(&fx).expect("written").content, "one");
    assert_eq!(mine_text(&client), "two");
}

/// The disk waits for the reaction, and its answer comes after a switch.
#[test]
fn a_reaction_answered_after_a_switch_settles_the_warm_channel() {
    for accepted in [true, false] {
        let mut client = own_message_open();
        let reaction = toggle_mine(&mut client, true);
        let id = request_for(&edit_mine(&mut client, "one"), &edit_of("one"));
        client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
        client.respond(id, &edit_of("one"), mine("one", 1));
        let result = if accepted {
            Ok(ApiResponse::Done)
        } else {
            Err(ApiError::Network("offline".into()))
        };
        let fx = client.input(Input::Http {
            id: reaction,
            result,
        });
        let chips = mine_chips(&client);
        assert_eq!(chips, usize::from(accepted));
        let disk = fx.iter().find_map(|e| match e {
            Effect::CacheWrite {
                write: CacheWrite::Messages { messages, .. },
                ..
            } => messages.iter().find(|m| m.id == "mine"),
            _ => None,
        });
        let disk = disk.expect("written");
        assert_eq!(disk.content, "one");
        assert_eq!(disk.reactions.len(), chips);
    }
}

fn toggle_mine(client: &mut Client, add: bool) -> RequestId {
    let fx = client.command(Command::ToggleReaction {
        message_id: "mine".into(),
        emoji: "+1".into(),
    });
    let reaction = ApiRequest::React {
        channel_id: SECOND.into(),
        message_id: "mine".into(),
        emoji: "+1".into(),
        add,
    };
    request_for(&fx, &reaction)
}

fn mine_chips(client: &Client) -> usize {
    let open = client.state.messages().filter(|l| l.channel_id == SECOND);
    let log = open.unwrap_or_else(|| &client.state.warm().get(SECOND).expect("warm").log);
    log.get("mine").expect("mine").reactions.len()
}

#[test]
fn two_refused_toggles_leave_no_chip() {
    for switch in [true, false] {
        let mut client = own_message_open();
        let on = toggle_mine(&mut client, true);
        let off = toggle_mine(&mut client, false);
        if switch {
            client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
        }
        refuse(&mut client, on);
        assert_eq!(mine_chips(&client), 0);
        refuse(&mut client, off);
        assert_eq!(mine_chips(&client), 0);
    }
}

/// Three quick toggles, answered in every order.
#[test]
fn the_chip_ends_as_the_last_toggle_the_server_took() {
    let orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    // Every start state, and every set of toggles the server takes.
    for case in 0..orders.len() * 16 {
        let (order, start, taken) = (orders[case / 16], case & 8 != 0, case & 7);
        let mut client = own_message_open();
        if start {
            let on =
                json!({ "channel_id": SECOND, "message_id": "mine", "user_id": ME, "emoji": "+1" });
            client.dispatch("REACTION_ADD", on);
        }
        let adds = [!start, start, !start];
        let ids = adds.map(|add| toggle_mine(&mut client, add));
        let mut server = start;
        for (i, add) in adds.into_iter().enumerate() {
            if taken & (1 << i) != 0 {
                server = add;
            }
        }
        for i in order {
            if taken & (1 << i) != 0 {
                client.input(Input::Http {
                    id: ids[i],
                    result: Ok(ApiResponse::Done),
                });
            } else {
                refuse(&mut client, ids[i]);
            }
        }
        let shown = mine_chips(&client) == 1;
        assert_eq!(shown, server, "start {start} {order:?} taken {taken:03b}");
    }
}

#[test]
fn a_refused_toggle_leaves_other_chips_alone() {
    for (message, emoji) in [("mine", "🔥"), ("other", "+1")] {
        let mut client = own_message_open();
        let other = message_json(SECOND, "other", "2026-11-04T10:01:00.000Z");
        client.dispatch("MESSAGE_CREATE", other);
        let first = toggle_mine(&mut client, true);
        client.command(Command::ToggleReaction {
            message_id: message.into(),
            emoji: emoji.into(),
        });
        refuse(&mut client, first);
        let log = client.state.messages().unwrap();
        let chips = |id: &str| -> Vec<&str> {
            let reactions = &log.get(id).unwrap().reactions;
            reactions.iter().map(|r| r.emoji.as_str()).collect()
        };
        assert_eq!(chips(message), [emoji]);
        assert_eq!(chips("mine").len() + chips("other").len(), 1);
    }
}

#[test]
fn a_refusal_that_changes_no_chip_still_writes_what_waited() {
    let mut client = own_message_open();
    let on = toggle_mine(&mut client, true);
    let off = toggle_mine(&mut client, false);
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    let late = message_json(SECOND, "late", "2026-11-04T11:00:00.000Z");
    client.dispatch("MESSAGE_CREATE", late);
    client.input(Input::Http {
        id: off,
        result: Ok(ApiResponse::Done),
    });
    let fx = refuse(&mut client, on);
    assert!(fx.iter().any(|e| matches!(e, Effect::CacheWrite {
        write: CacheWrite::Messages { messages, .. }, ..
    } if messages.iter().any(|m| m.id == "late"))));
}

#[test]
fn a_late_echo_does_not_bring_the_old_text_back_in_a_warm_channel() {
    let mut client = own_message_open();
    let id = request_for(&edit_mine(&mut client, "one"), &edit_of("one"));
    client.respond(id, &edit_of("one"), mine("one", 1));
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    client.dispatch("MESSAGE_CREATE", mine("message mine", 0));
    assert_eq!(mine_text(&client), "one");
}

#[test]
fn leaving_the_channel_keeps_the_waiting_edit() {
    let mut client = own_message_open();
    let id = request_for(&edit_mine(&mut client, "one"), &edit_of("one"));
    edit_mine(&mut client, "two");
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    let fx = client.respond(id, &edit_of("one"), mine("one", 1));
    assert_eq!(count(&fx, &edit_of("two")), 1);
    assert_eq!(mine_text(&client), "two");
    let id = request_for(&fx, &edit_of("two"));
    client.respond(id, &edit_of("two"), mine("two", 2));
    assert_eq!(mine_text(&client), "two");
}

#[test]
fn a_page_during_an_edit_keeps_its_text_and_notes_the_saved_one() {
    for (content, revision) in [("message mine", 0), ("elsewhere", 2)] {
        let mut client = own_message_open();
        let id = request_for(&edit_mine(&mut client, "unsent"), &edit_of("unsent"));
        // A reconnect refetches the open channel.
        client.gateway(GatewayEvent::Closed);
        let fx = client.gateway(GatewayEvent::Ready);
        let fx = client.page(&fx, SECOND, page(vec![mine(content, revision)], false));
        assert_eq!(mine_text(&client), "unsent");
        for effect in &fx {
            if let Effect::CacheWrite {
                write: CacheWrite::Messages { messages, .. },
                ..
            } = effect
            {
                assert_eq!(messages[0].content, content);
            }
        }
        refuse(&mut client, id);
        assert_eq!(mine_text(&client), content);
    }
}

/// The page was read before the edit, and lands after the edit's answer.
#[test]
fn a_page_older_than_an_answered_edit_keeps_the_edit() {
    let mut client = own_message_open();
    client.gateway(GatewayEvent::Closed);
    let asked = client.gateway(GatewayEvent::Ready);
    let id = request_for(&edit_mine(&mut client, "one"), &edit_of("one"));
    client.respond(id, &edit_of("one"), mine("one", 1));
    client.page(&asked, SECOND, page(vec![mine("message mine", 0)], false));
    assert_eq!(mine_text(&client), "one");
}

#[test]
fn other_inputs_during_an_edit_leave_the_warm_cache_alone() {
    let mut client = own_message_open();
    edit_mine(&mut client, "one");
    client.at(NOW + 1_000, Command::SelectChannel(TEXT.into()));
    let fx = client.command(Command::SelectChannel(DM.into()));
    client.page(&fx, DM, page(history(DM, "d", 0, 1), false));
    // SECOND is the oldest entry, TEXT the newest.
    let before = client.state.warm().clone();
    let fx = client.input(Input::TypingExpired {
        user_id: "user_fixture_alice".into(),
        generation: 0,
    });
    assert!(fx.is_empty(), "{fx:#?}");
    assert_eq!(client.state.warm(), &before);
}
