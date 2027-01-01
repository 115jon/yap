//! Reducer tests for batch N4: DM calls (CALL_RING / CALL_RINGING /
//! CALL_RING_STOP and ops 36-39), voice moves, sticker reactions and the
//! voice details.

use std::path::PathBuf;

use serde_json::{json, Value};
use yap_core::shell::Sound;
use yap_core::store::calls::{CallsCommand, CallsView, RingStatus};
use yap_core::store::AdminCommand;
use yap_core::store::AdminRequest;
use yap_core::store::CallId;
use yap_core::store::{
    reduce, ApiRequest, Command, Dispatch, Effect, GatewayEvent, Input, RequestId, State,
    ViewUpdate, VoiceCommand, VoiceMoved, VoiceTarget, VoiceUpdate,
};

const BASE: &str = "https://api.fixture.invalid";
const SERVER: &str = "srv_fixture";
const TEXT: &str = "chan_fixture_text";
const DM: &str = "dm_fixture_alice";
const ALICE: &str = "user_fixture_alice";
const BOB_DM: &str = "dm_bob";
const BOB: &str = "user_fixture_bob";

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/protocol/fixtures")
        .join(name);
    serde_json::from_str(&std::fs::read_to_string(&path).expect("fixture")).expect("json")
}

fn user(id: &str, username: &str, display: Option<&str>) -> Value {
    json!({
        "id": id, "username": username, "display_name": display,
        "avatar_url": null, "status": "online", "custom_status": null,
    })
}

struct Client {
    state: State,
    asked: Vec<(RequestId, ApiRequest)>,
    view: CallsView,
}

impl Client {
    fn input(&mut self, input: Input) -> Vec<Effect> {
        let fx = reduce(&mut self.state, input);
        for effect in &fx {
            match effect {
                Effect::Http { id, request, .. } => self.asked.push((*id, request.clone())),
                Effect::View(ViewUpdate::Calls(view)) => self.view = (**view).clone(),
                _ => {}
            }
        }
        fx
    }

    fn command(&mut self, command: Command) -> Vec<Effect> {
        self.input(Input::User(command))
    }

    fn calls(&mut self, command: CallsCommand) -> Vec<Effect> {
        self.command(Command::Calls(command))
    }

    fn respond(&mut self, request: &ApiRequest, body: Value) -> Vec<Effect> {
        let id = self
            .asked
            .iter()
            .rev()
            .find(|(_, r)| r == request)
            .map(|(id, _)| *id)
            .expect("asked");
        let result = request.decode(body);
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

    fn voice(&mut self, call: CallId, update: VoiceUpdate) -> Vec<Effect> {
        self.input(Input::Voice { call, update })
    }

    fn me(&self) -> String {
        self.state.me().expect("me").id.clone()
    }

    /// Signed in, the fixture server shown, Alice's and Bob's DMs loaded,
    /// gateway up.
    fn online() -> Self {
        let mut client = Self {
            state: State::new(BASE),
            asked: Vec::new(),
            view: CallsView::default(),
        };
        client.command(Command::UseToken("tok_fixture".into()));
        client.respond(&ApiRequest::Me, fixture("user-me.json"));
        client.respond(&ApiRequest::Servers, fixture("servers-list.json"));
        client.respond(
            &ApiRequest::Channels {
                server_id: SERVER.into(),
            },
            fixture("channels-response.json"),
        );
        client.respond(
            &ApiRequest::Messages {
                channel_id: TEXT.into(),
                before: None,
            },
            fixture("messages-page.json"),
        );
        client.respond(
            &ApiRequest::Dms,
            json!([{ "id": DM, "channel_type": "dm", "name": "x", "created_at": null,
                     "recipient": user(ALICE, "alice", Some("Alice")) },
                   { "id": BOB_DM, "channel_type": "dm", "name": "y", "created_at": null,
                     "recipient": user(BOB, "bob", Some("Bob")) }]),
        );
        let session = client.state.session().expect("session").id;
        client.input(Input::Gateway {
            session,
            event: GatewayEvent::Ready,
        });
        client
    }
}

fn gateway_frames(fx: &[Effect]) -> Vec<Value> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::GatewaySend(frame) => {
                Some(serde_json::from_str(&frame.encode()).expect("json"))
            }
            _ => None,
        })
        .collect()
}

fn voice_start(fx: &[Effect]) -> Option<(CallId, VoiceTarget)> {
    fx.iter().find_map(|e| match e {
        Effect::VoiceStart { call, target, .. } => Some((*call, target.clone())),
        _ => None,
    })
}

fn sounds(fx: &[Effect]) -> Vec<Sound> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(ViewUpdate::Sound(s)) => Some(*s),
            _ => None,
        })
        .collect()
}

fn ring(client: &mut Client) -> Vec<Effect> {
    client.dispatch(
        "CALL_RING",
        json!({ "call_id": "call-1", "caller_id": ALICE, "caller_name": "alice",
                "caller_display_name": "Alice", "caller_avatar": null, "channel_id": DM }),
    )
}

/// Our DM header's call key: op 36 for Alice's DM.
fn start(client: &mut Client) -> Vec<Effect> {
    client.calls(CallsCommand::Start {
        channel_id: DM.into(),
        at_ms: 0,
    })
}

#[test]
fn a_ring_should_play_the_ring_toast_and_show_the_incoming_call() {
    let mut c = Client::online();
    let fx = ring(&mut c);
    assert!(sounds(&fx).contains(&Sound::Ring));
    assert!(fx.iter().any(
        |e| matches!(e, Effect::View(ViewUpdate::Toast(t)) if t.title == "Incoming call from Alice")
    ));
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
    assert_eq!(c.view.remote.name, "Alice");
}

#[test]
fn accept_should_send_op_37_and_the_accepted_stop_should_join_the_dm_room() {
    let mut c = Client::online();
    ring(&mut c);
    let fx = c.calls(CallsCommand::Accept { video: false });
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 37, "d": { "call_id": "call-1" } })
    );
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    assert!(sounds(&fx).contains(&Sound::CallConnect));
    let (_, target) = voice_start(&fx).expect("joins");
    let mut ids = [c.me(), ALICE.to_owned()];
    ids.sort();
    assert_eq!(
        target.room_slug,
        Some(format!("dm-call-{}-{}", ids[0], ids[1]))
    );
    assert_eq!(target.server_id, "");
    assert_eq!(target.channel_id, DM);
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn an_accepted_stop_answered_on_another_device_should_end_the_ring_quietly() {
    let mut c = Client::online();
    ring(&mut c);
    // Another device of ours answered: the server tells every session.
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    assert!(voice_start(&fx).is_none(), "no join, no microphone");
    assert!(gateway_frames(&fx).is_empty());
    assert!(sounds(&fx).is_empty(), "no connect or end tone");
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "answered_elsewhere");
    assert!(!c.view.joined);
    assert!(c.state.voice().is_none());
}

#[test]
fn joining_the_ringing_dm_from_its_lobby_should_answer_it_here() {
    let mut c = Client::online();
    ring(&mut c);
    let fx = c.calls(CallsCommand::Join {
        channel_id: DM.into(),
        video: false,
    });
    assert!(voice_start(&fx).is_some());
    // The server's acceptRingOnJoin: this device is the one that answered.
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    assert!(sounds(&fx).contains(&Sound::CallConnect));
    assert_eq!(c.view.status, RingStatus::Active);
    assert!(c.state.voice().is_some());
}

#[test]
fn a_call_started_on_another_device_should_not_ring_or_join_here() {
    let mut c = Client::online();
    // No op 36 from this device: another session of ours placed the call.
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(sounds(&fx).is_empty(), "no outgoing ring here");
    assert_eq!(c.view.status, RingStatus::Idle);
    for reason in ["accepted", "timeout", "declined"] {
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-2", "reason": reason }),
        );
        assert!(voice_start(&fx).is_none(), "{reason}: no join");
        assert!(sounds(&fx).is_empty(), "{reason}: no tone");
        assert_eq!(c.view.status, RingStatus::Idle);
        assert!(c.state.voice().is_none());
    }
}

#[test]
fn an_accepted_stop_should_join_the_caller_that_started_the_call() {
    let mut c = Client::online();
    start(&mut c);
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(sounds(&fx).contains(&Sound::OutgoingRing));
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "accepted" }),
    );
    assert!(sounds(&fx).contains(&Sound::CallConnect));
    assert!(voice_start(&fx).is_some());
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn a_refused_start_should_not_take_up_a_later_ring_from_another_device() {
    let mut c = Client::online();
    start(&mut c);
    // The server refuses our op 36 (the callee is busy).
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": null, "reason": "busy" }),
    );
    c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-3", "callee_id": ALICE, "channel_id": DM }),
    );
    assert_eq!(c.view.status, RingStatus::Idle);
}

impl Client {
    fn gateway(&mut self, event: GatewayEvent) -> Vec<Effect> {
        let session = self.state.session().expect("session").id;
        self.input(Input::Gateway { session, event })
    }
}

/// Another device of ours placed a call in Alice's DM: its CALL_RINGING
/// and accepted stop must neither ring nor join here.
fn assert_ignores_a_call_from_another_device(c: &mut Client, call_id: &str) {
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": call_id, "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(sounds(&fx).is_empty(), "no outgoing ring here");
    assert_eq!(c.view.status, RingStatus::Idle);
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": call_id, "reason": "accepted" }),
    );
    assert!(voice_start(&fx).is_none(), "no join, no microphone");
    assert!(c.state.voice().is_none());
}

#[test]
fn a_start_while_offline_should_say_so_and_not_take_up_a_later_ring() {
    let mut c = Client::online();
    c.gateway(GatewayEvent::Closed);
    let fx = start(&mut c);
    assert!(gateway_frames(&fx).is_empty(), "op 36 cannot go out");
    assert!(fx.contains(&Effect::View(ViewUpdate::Notice(
        "You're offline. Try again in a moment.".into()
    ))));
    // The old session comes back; another device of ours places a call.
    c.gateway(GatewayEvent::Resumed);
    assert_ignores_a_call_from_another_device(&mut c, "call-3");
}

#[test]
fn a_refused_start_while_a_ring_is_up_should_not_take_up_a_later_ring() {
    let mut c = Client::online();
    // Alice calls us as we call her: the server refuses our op 36, on this
    // socket only, while her ring is up here.
    start(&mut c);
    ring(&mut c);
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": null, "reason": "busy" }),
    );
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
    c.calls(CallsCommand::Decline);
    assert_ignores_a_call_from_another_device(&mut c, "call-3");
}

fn reconnecting() -> GatewayEvent {
    GatewayEvent::Reconnecting {
        attempt: 1,
        offline: false,
    }
}

#[test]
fn a_start_lost_with_its_socket_should_not_take_up_a_later_ring() {
    let drops = [
        // The Resume replays nothing: the server never got our op 36.
        vec![GatewayEvent::Closed, GatewayEvent::Resumed],
        vec![GatewayEvent::Closed, reconnecting(), GatewayEvent::Resumed],
        // The Resume failed: a fresh session.
        vec![GatewayEvent::Closed, reconnecting(), GatewayEvent::Ready],
        vec![GatewayEvent::Ready],
    ];
    for events in drops {
        let mut c = Client::online();
        // op 36 goes out, but the socket drops before its CALL_RINGING.
        start(&mut c);
        for event in events {
            c.gateway(event);
        }
        assert_ignores_a_call_from_another_device(&mut c, "call-3");
    }
}

#[test]
fn a_start_whose_ring_is_replayed_by_the_resume_should_ring_and_join() {
    for drop in [
        vec![GatewayEvent::Closed],
        vec![GatewayEvent::Closed, reconnecting()],
    ] {
        let mut c = Client::online();
        // The server took our op 36, but the socket dropped before its
        // CALL_RINGING reached us.
        start(&mut c);
        for event in drop {
            c.gateway(event);
        }
        // The Resume replays the missed CALL_RINGING before Resumed.
        let fx = c.dispatch(
            "CALL_RINGING",
            json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
        );
        assert!(sounds(&fx).contains(&Sound::OutgoingRing));
        assert_eq!(c.view.status, RingStatus::RingingOutgoing);
        c.gateway(GatewayEvent::Resumed);
        assert_eq!(c.view.status, RingStatus::RingingOutgoing);
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-2", "reason": "accepted" }),
        );
        assert!(voice_start(&fx).is_some(), "our own call joins here");
        assert_eq!(c.view.status, RingStatus::Active);
    }
}

#[test]
fn a_late_stop_for_a_declined_ring_should_not_drop_our_new_call() {
    let mut c = Client::online();
    ring(&mut c);
    c.calls(CallsCommand::Decline);
    // We call Alice back before the server's stop for her call arrives.
    start(&mut c);
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "declined" }),
    );
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(sounds(&fx).contains(&Sound::OutgoingRing));
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "accepted" }),
    );
    assert!(voice_start(&fx).is_some(), "our own call joins here");
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn decline_should_send_op_38_and_end_the_call() {
    let mut c = Client::online();
    ring(&mut c);
    let fx = c.calls(CallsCommand::Decline);
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 38, "d": { "call_id": "call-1" } })
    );
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "declined");
}

#[test]
fn start_should_ring_the_dm_recipient_with_op_36() {
    let mut c = Client::online();
    let fx = c.calls(CallsCommand::Start {
        channel_id: DM.into(),
        at_ms: 0,
    });
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 36, "d": { "target_user_id": ALICE, "channel_id": DM } })
    );
}

#[test]
fn a_declined_outgoing_ring_should_keep_the_caller_in_the_call_room() {
    let mut c = Client::online();
    start(&mut c);
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "callee_display_name": "Alice", "channel_id": DM }),
    );
    assert!(sounds(&fx).contains(&Sound::OutgoingRing));
    assert_eq!(c.view.status, RingStatus::RingingOutgoing);
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "declined" }),
    );
    assert!(voice_start(&fx).is_some(), "the caller stays, in the room");
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn cancel_should_send_op_39() {
    let mut c = Client::online();
    start(&mut c);
    c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    let fx = c.calls(CallsCommand::Cancel);
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 39, "d": { "call_id": "call-2" } })
    );
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "cancelled" }),
    );
    assert!(sounds(&fx).contains(&Sound::CallEnd));
    assert_eq!(c.view.status, RingStatus::Idle);
}

#[test]
fn a_ring_while_in_another_active_call_should_be_declined_at_once() {
    let mut c = Client::online();
    ring(&mut c);
    c.calls(CallsCommand::Accept { video: false });
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    let fx = c.dispatch(
        "CALL_RING",
        json!({ "call_id": "call-9", "caller_id": "someone", "channel_id": "dm-other" }),
    );
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 38, "d": { "call_id": "call-9" } })
    );
    assert!(sounds(&fx).is_empty());
    // The server's "declined" stop for the foreign call is not ours.
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-9", "reason": "declined" }),
    );
    assert!(sounds(&fx).is_empty());
    assert!(!fx
        .iter()
        .any(|e| matches!(e, Effect::View(ViewUpdate::StopSound(_)))));
    assert_eq!(c.view.status, RingStatus::Active);
    assert!(c.state.voice().is_some());
}

#[test]
fn the_stop_of_another_ring_should_not_end_a_rejoined_call() {
    for reason in [
        "declined",
        "timeout",
        "cancelled",
        "abandoned",
        "accepted",
        "disconnected",
        "blocked",
        "expired",
    ] {
        let mut c = Client::online();
        // Joined again from the lobby: this entry has no id.
        let fx = c.calls(CallsCommand::Join {
            channel_id: DM.into(),
            video: false,
        });
        assert!(voice_start(&fx).is_some());
        let fx = c.dispatch(
            "CALL_RING",
            json!({ "call_id": "call-9", "caller_id": ALICE, "channel_id": DM }),
        );
        assert_eq!(
            gateway_frames(&fx)[0],
            json!({ "op": 38, "d": { "call_id": "call-9" } })
        );
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-9", "reason": reason }),
        );
        assert!(sounds(&fx).is_empty(), "{reason}: no tone");
        assert_eq!(c.view.status, RingStatus::Active, "{reason}");
        assert!(c.state.voice().is_some(), "{reason}: still in the room");
    }
}

#[test]
fn a_rejoined_call_left_from_the_sidebar_should_let_the_next_ring_through() {
    let mut c = Client::online();
    c.calls(CallsCommand::Join {
        channel_id: DM.into(),
        video: false,
    });
    c.command(Command::LeaveVoice);
    assert!(c.state.voice().is_none());
    ring(&mut c);
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

/// Leaves the DM call `call` without the hang-up key.
type Way = fn(&mut Client, CallId) -> Vec<Effect>;

const WAYS: [(&str, Way); 4] = [
    ("the sidebar", |c, _| c.command(Command::LeaveVoice)),
    ("a voice channel", |c, _| {
        let voice = voice_channel(c);
        c.command(Command::JoinVoice(voice))
    }),
    ("a meeting room", |c, _| {
        c.command(Command::JoinRoom {
            slug: "fixture-room".into(),
            name: "Me".into(),
        })
    }),
    ("a move", |c, call| {
        c.voice(
            call,
            VoiceUpdate::Moved(VoiceMoved {
                server_id: SERVER.into(),
                channel_id: "chan_target".into(),
                channel_name: "Lounge".into(),
                mover_name: "Mod".into(),
                grant: None,
            }),
        )
    }),
];

#[test]
fn a_call_left_without_the_hang_up_key_should_let_the_next_ring_through() {
    for (way, leave) in WAYS {
        let mut c = Client::online();
        let call = in_dm_call(&mut c);
        let fx = leave(&mut c, call);
        assert_eq!(leaves(&fx, call), 1, "{way}");
        assert_eq!(c.view.status, RingStatus::Idle, "{way}");
        assert_eq!(c.view.end_reason, "left", "{way}");
        assert!(!sounds(&fx).contains(&Sound::CallEnd), "{way}");

        let fx = c.dispatch(
            "CALL_RING",
            json!({ "call_id": "call-2", "caller_id": ALICE, "channel_id": DM }),
        );
        assert!(gateway_frames(&fx).is_empty(), "{way}: not declined");
        assert!(sounds(&fx).contains(&Sound::Ring), "{way}");
        assert_eq!(c.view.status, RingStatus::RingingIncoming, "{way}");
    }
}

#[test]
fn a_call_left_without_the_hang_up_key_should_let_us_ring_again() {
    for (way, leave) in WAYS {
        let mut c = Client::online();
        let call = in_dm_call(&mut c);
        leave(&mut c, call);
        start(&mut c);
        c.dispatch(
            "CALL_RINGING",
            json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
        );
        assert_eq!(c.view.status, RingStatus::RingingOutgoing, "{way}");
    }
}

#[test]
fn leaving_a_voice_channel_should_not_end_a_ring() {
    let mut c = Client::online();
    let voice = voice_channel(&c);
    c.command(Command::JoinVoice(voice));
    ring(&mut c);
    c.command(Command::LeaveVoice);
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

/// Still in Alice's room, its call dropped here; now Bob rings.
fn bob_rings_in_alices_room(c: &mut Client) {
    in_dm_call(c);
    c.calls(CallsCommand::Decline);
    assert!(c.state.voice().is_some());
    c.dispatch(
        "CALL_RING",
        json!({ "call_id": "call-2", "caller_id": "user_fixture_bob", "channel_id": "dm_bob" }),
    );
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

#[test]
fn leaving_a_dm_room_should_not_end_a_ring() {
    let mut c = Client::online();
    bob_rings_in_alices_room(&mut c);
    c.command(Command::LeaveVoice);
    assert!(c.state.voice().is_none());
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

#[test]
fn accepting_another_dm_call_should_keep_the_new_one() {
    let mut c = Client::online();
    bob_rings_in_alices_room(&mut c);
    c.calls(CallsCommand::Accept { video: false });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "accepted" }),
    );
    let (_, target) = voice_start(&fx).expect("joins");
    assert_eq!(target.channel_id, "dm_bob");
    assert_eq!(c.view.status, RingStatus::Active);
}

/// Bob's DM: its call key, and its lobby's Join voice.
fn call_bob(c: &mut Client) -> Vec<Effect> {
    c.calls(CallsCommand::Start {
        channel_id: BOB_DM.into(),
        at_ms: 0,
    })
}

fn join_bob(c: &mut Client) -> Vec<Effect> {
    c.calls(CallsCommand::Join {
        channel_id: BOB_DM.into(),
        video: false,
    })
}

/// A key that starts or joins a call.
type Press = fn(&mut Client) -> Vec<Effect>;

/// Our ring to Alice (call-1) is out.
fn ringing_alice(c: &mut Client) {
    start(c);
    c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-1", "callee_id": ALICE, "channel_id": DM }),
    );
    assert_eq!(c.view.status, RingStatus::RingingOutgoing);
}

fn bobs_room(c: &Client) -> Option<String> {
    let mut ids = [c.me(), BOB.to_owned()];
    ids.sort();
    Some(format!("dm-call-{}-{}", ids[0], ids[1]))
}

fn op_36_to_bob() -> Value {
    json!({ "op": 36, "d": { "target_user_id": BOB, "channel_id": BOB_DM } })
}

const ANSWER_FIRST: &str = "Answer or decline the incoming call first.";

#[test]
fn calling_someone_else_should_leave_the_running_call() {
    for reason in ["accepted", "declined"] {
        let mut c = Client::online();
        let call = in_dm_call(&mut c);
        c.voice(call, VoiceUpdate::Connected);
        let fx = call_bob(&mut c);
        assert_eq!(leaves(&fx, call), 1, "{reason}");
        // The old room is left before the new ring goes out.
        assert_eq!(
            gateway_frames(&fx),
            [
                json!({ "op": 34, "d": { "channel_id": DM } }),
                op_36_to_bob()
            ],
            "{reason}"
        );
        assert!(sounds(&fx).is_empty(), "{reason}");
        assert_eq!(c.view.status, RingStatus::Idle, "{reason}");
        // The phone's call page reads a reason as the new call's refusal.
        assert_eq!(c.view.end_reason, "", "{reason}");

        c.dispatch(
            "CALL_RINGING",
            json!({ "call_id": "call-2", "callee_id": BOB, "channel_id": BOB_DM }),
        );
        assert_eq!(c.view.status, RingStatus::RingingOutgoing, "{reason}");
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-2", "reason": reason }),
        );
        let (_, target) = voice_start(&fx).expect("joins");
        assert_eq!(target.channel_id, BOB_DM, "{reason}");
        assert_eq!(c.view.channel_id, BOB_DM, "{reason}");
        assert_eq!(c.view.status, RingStatus::Active, "{reason}");
    }
}

#[test]
fn calling_someone_else_should_cancel_our_ring() {
    for stop_first in [true, false] {
        let mut c = Client::online();
        ringing_alice(&mut c);
        let fx = call_bob(&mut c);
        assert_eq!(
            gateway_frames(&fx),
            [
                json!({ "op": 39, "d": { "call_id": "call-1" } }),
                op_36_to_bob()
            ]
        );
        assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
        assert_eq!(c.view.status, RingStatus::Idle);

        // The end of the old ring comes before or after the new one rings.
        let stop = json!({ "call_id": "call-1", "reason": "cancelled" });
        if stop_first {
            c.dispatch("CALL_RING_STOP", stop.clone());
        }
        c.dispatch(
            "CALL_RINGING",
            json!({ "call_id": "call-2", "callee_id": BOB, "channel_id": BOB_DM }),
        );
        if !stop_first {
            c.dispatch("CALL_RING_STOP", stop);
        }
        assert_eq!(c.view.status, RingStatus::RingingOutgoing);
        assert_eq!(c.view.call_id, "call-2");
    }
}

#[test]
fn calling_someone_we_ring_already_should_do_nothing() {
    let mut c = Client::online();
    ringing_alice(&mut c);
    let fx = start(&mut c);
    assert!(gateway_frames(&fx).is_empty());
    assert_eq!(c.view.status, RingStatus::RingingOutgoing);
    assert_eq!(c.view.call_id, "call-1");
}

#[test]
fn calling_or_joining_while_someone_rings_should_ask_to_answer_first() {
    let ways: [(&str, Press); 3] = [
        ("call in their DM", start),
        ("call in another DM", call_bob),
        ("join in another DM", join_bob),
    ];
    for (way, press) in ways {
        let mut c = Client::online();
        in_voice(&mut c);
        ring(&mut c);
        let fx = press(&mut c);
        assert!(gateway_frames(&fx).is_empty(), "{way}");
        assert!(voice_start(&fx).is_none(), "{way}");
        assert!(
            fx.contains(&Effect::View(ViewUpdate::Notice(ANSWER_FIRST.into()))),
            "{way}"
        );
        assert_eq!(c.view.status, RingStatus::RingingIncoming, "{way}");
        assert_eq!(c.view.call_id, "call-1", "{way}");
        assert!(c.state.voice().is_some(), "{way}: the channel stays");
    }
}

/// A fresh session: the end of a ring may have been missed meanwhile.
fn fresh_session(c: &mut Client) {
    for event in [GatewayEvent::Closed, reconnecting(), GatewayEvent::Ready] {
        c.gateway(event);
    }
}

#[test]
fn a_ring_from_an_older_session_should_not_block_a_call() {
    for (way, press) in [("call", call_bob as Press), ("join", join_bob)] {
        let mut c = Client::online();
        ring(&mut c);
        fresh_session(&mut c);
        assert_eq!(c.view.status, RingStatus::RingingIncoming, "{way}");
        let fx = press(&mut c);
        assert!(
            fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))),
            "{way}"
        );
        assert_ne!(c.view.status, RingStatus::RingingIncoming, "{way}");
        if way == "call" {
            assert_eq!(gateway_frames(&fx), [op_36_to_bob()]);
        } else {
            assert_eq!(voice_start(&fx).expect("joins").1.channel_id, BOB_DM);
        }
    }
}

#[test]
fn a_ring_the_new_session_repeats_should_still_ask_to_answer_first() {
    let mut c = Client::online();
    ring(&mut c);
    fresh_session(&mut c);
    // The server rings again on Identify while the call still waits.
    ring(&mut c);
    let fx = call_bob(&mut c);
    assert!(gateway_frames(&fx).is_empty());
    assert!(fx.contains(&Effect::View(ViewUpdate::Notice(ANSWER_FIRST.into()))));
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

#[test]
fn our_ring_from_an_older_session_should_not_keep_us_from_calling_again() {
    let mut c = Client::online();
    ringing_alice(&mut c);
    fresh_session(&mut c);
    let fx = start(&mut c);
    assert_eq!(
        gateway_frames(&fx),
        [json!({ "op": 36, "d": { "target_user_id": ALICE, "channel_id": DM } })]
    );
}

#[test]
fn joining_another_dm_should_cancel_our_ring_and_join_that_room() {
    let mut c = Client::online();
    ringing_alice(&mut c);
    let fx = join_bob(&mut c);
    assert_eq!(
        gateway_frames(&fx),
        [json!({ "op": 39, "d": { "call_id": "call-1" } })]
    );
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
    let (_, target) = voice_start(&fx).expect("joins");
    assert_eq!(target.channel_id, BOB_DM);
    assert_eq!(target.room_slug, bobs_room(&c));
    assert_eq!(c.view.remote.name, "Bob");

    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "cancelled" }),
    );
    assert_eq!(c.view.status, RingStatus::Active);
    assert!(c.state.voice().is_some());
}

#[test]
fn joining_another_dm_should_leave_the_running_call_and_keep_the_new_one() {
    let mut c = Client::online();
    let call = in_dm_call(&mut c);
    let fx = join_bob(&mut c);
    assert_eq!(leaves(&fx, call), 1);
    let (_, target) = voice_start(&fx).expect("joins");
    assert_eq!(target.channel_id, BOB_DM);
    assert_eq!(target.room_slug, bobs_room(&c));
    assert_eq!(c.view.channel_id, BOB_DM);
    assert_eq!(c.view.status, RingStatus::Active);
    assert_eq!(c.view.end_reason, "");
}

#[test]
fn a_running_call_ended_by_the_server_should_keep_its_reason() {
    for reason in ["cancelled", "disconnected"] {
        let mut c = Client::online();
        let call = in_dm_call(&mut c);
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-1", "reason": reason }),
        );
        assert_eq!(leaves(&fx, call), 1, "{reason}");
        assert_eq!(c.view.status, RingStatus::Idle, "{reason}");
        assert_eq!(c.view.end_reason, reason);
    }
}

#[test]
fn the_stop_of_our_earlier_ring_should_only_end_its_tone_in_a_rejoined_call() {
    let mut c = Client::online();
    start(&mut c);
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-1", "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(sounds(&fx).contains(&Sound::OutgoingRing));
    // Someone else rings meanwhile and is declined; the tone of ours goes on.
    c.dispatch(
        "CALL_RING",
        json!({ "call_id": "call-2", "caller_id": "user_fixture_bob", "channel_id": "dm_bob" }),
    );
    c.calls(CallsCommand::Decline);
    c.calls(CallsCommand::Join {
        channel_id: DM.into(),
        video: false,
    });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "declined" }),
    );
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
    assert!(sounds(&fx).is_empty());
    assert_eq!(c.view.status, RingStatus::Active);
    assert!(c.state.voice().is_some());
}

#[test]
fn a_refused_start_should_leave_a_rejoined_call() {
    let mut c = Client::online();
    start(&mut c);
    c.calls(CallsCommand::Join {
        channel_id: DM.into(),
        video: false,
    });
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": null, "reason": "unavailable" }),
    );
    assert_eq!(c.view.status, RingStatus::Active);
    assert!(c.state.voice().is_some());
}

#[test]
fn an_accept_racing_a_cancelled_stop_should_end_the_call_and_ignore_the_expired_reply() {
    let mut c = Client::online();
    ring(&mut c);
    c.calls(CallsCommand::Accept { video: false });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "cancelled" }),
    );
    assert!(voice_start(&fx).is_none());
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "cancelled");
    // The server answers our late accept with "expired".
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "expired" }),
    );
    assert!(voice_start(&fx).is_none());
    assert!(!sounds(&fx).contains(&Sound::CallEnd));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert!(c.state.voice().is_none());
}

#[test]
fn quit_while_an_outgoing_ring_goes_should_cancel_it_and_silence_the_ring() {
    let mut c = Client::online();
    start(&mut c);
    c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    let fx = c.command(Command::Quit);
    assert_eq!(
        gateway_frames(&fx)[0],
        json!({ "op": 39, "d": { "call_id": "call-2" } })
    );
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
    assert_eq!(c.view.status, RingStatus::Idle);
}

#[test]
fn quit_while_an_incoming_ring_goes_should_only_silence_it() {
    let mut c = Client::online();
    ring(&mut c);
    let fx = c.command(Command::Quit);
    assert!(gateway_frames(&fx).is_empty());
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))));
    assert_eq!(c.view.status, RingStatus::Idle);
}

#[test]
fn signing_out_while_a_ring_goes_should_silence_it_and_reset_the_calls() {
    let mut c = Client::online();
    ring(&mut c);
    let fx = c.command(Command::SignOut);
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))));
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert!(c.view.end_reason.is_empty());
}

#[test]
fn a_stop_before_any_ring_should_still_say_why() {
    let mut c = Client::online();
    c.calls(CallsCommand::Start {
        channel_id: DM.into(),
        at_ms: 0,
    });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": null, "reason": "unavailable" }),
    );
    assert!(!sounds(&fx).contains(&Sound::CallEnd));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "unavailable");
}

#[test]
fn a_busy_stop_should_be_silent_and_leave_a_ring_it_does_not_name() {
    let mut c = Client::online();
    start(&mut c);
    c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-2", "callee_id": ALICE, "channel_id": DM }),
    );
    c.calls(CallsCommand::Cancel);
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": null, "reason": "busy" }),
    );
    assert!(!sounds(&fx).contains(&Sound::CallEnd));
    // A second press: the first one rings, so nothing is said.
    assert!(refused(&fx).is_empty());
    assert_eq!(c.view.end_reason, "");
    // It names no ring: ours ends with its own stop.
    assert_eq!(c.view.status, RingStatus::RingingOutgoing);
    c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-2", "reason": "cancelled" }),
    );
    assert_eq!(c.view.status, RingStatus::Idle);
}

fn alice_shows_as_offline(c: &mut Client) -> Vec<Effect> {
    c.dispatch(
        "PRESENCE_UPDATE",
        json!({ "user_id": ALICE, "status": "offline", "custom_status": null }),
    )
}

fn stops_a_tone(fx: &[Effect]) -> bool {
    fx.iter()
        .any(|e| matches!(e, Effect::View(ViewUpdate::StopSound(_))))
}

#[test]
fn a_ring_should_go_on_when_they_show_as_offline_and_end_with_its_stop() {
    for outgoing in [true, false] {
        let mut c = Client::online();
        if outgoing {
            ringing_alice(&mut c);
        } else {
            ring(&mut c);
        }
        let status = c.view.status;
        // Someone who switches to invisible looks the same.
        let fx = alice_shows_as_offline(&mut c);
        assert!(!stops_a_tone(&fx), "{outgoing}");
        assert!(sounds(&fx).is_empty(), "{outgoing}");
        assert_eq!(c.view.status, status, "{outgoing}");

        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-1", "reason": "disconnected" }),
        );
        for tone in [Sound::Ring, Sound::OutgoingRing] {
            assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(tone))));
        }
        assert_eq!(c.view.status, RingStatus::Idle, "{outgoing}");
    }
}

#[test]
fn a_ring_from_an_older_session_should_end_when_they_show_as_offline() {
    let mut c = Client::online();
    ring(&mut c);
    // Its stop may have been missed. One that goes on is sent again.
    fresh_session(&mut c);
    let fx = alice_shows_as_offline(&mut c);
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::Ring))));
    assert_eq!(c.view.status, RingStatus::Idle);

    ring(&mut c);
    fresh_session(&mut c);
    ring(&mut c);
    alice_shows_as_offline(&mut c);
    assert_eq!(c.view.status, RingStatus::RingingIncoming);
}

#[test]
fn a_refused_call_should_leave_an_incoming_ring_and_its_tone() {
    for reason in ["busy", "unavailable", "blocked", "not_accepting", "invalid"] {
        let mut c = Client::online();
        call_bob(&mut c);
        ring(&mut c);
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": null, "reason": reason }),
        );
        assert!(!stops_a_tone(&fx), "{reason}");
        assert!(sounds(&fx).is_empty(), "{reason}");
        assert_eq!(c.view.status, RingStatus::RingingIncoming, "{reason}");
        assert_eq!(c.view.call_id, "call-1", "{reason}");
        c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": "call-1", "reason": "cancelled" }),
        );
        assert_eq!(c.view.status, RingStatus::Idle, "{reason}");
    }
}

fn refused(fx: &[Effect]) -> Vec<&str> {
    fx.iter()
        .filter_map(|e| match e {
            Effect::View(ViewUpdate::CallRefused(text)) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_refused_call_should_say_why_once() {
    for (reason, text) in [
        (
            "busy",
            &["One of you is already in a call. Try again in a moment."][..],
        ),
        (
            "unavailable",
            &["They can't be reached right now. Try again later."],
        ),
        ("invalid", &[]),
        // These two have their own notice.
        ("blocked", &[]),
        ("not_accepting", &[]),
    ] {
        let mut c = Client::online();
        start(&mut c);
        let fx = c.dispatch(
            "CALL_RING_STOP",
            json!({ "call_id": null, "reason": reason }),
        );
        assert_eq!(refused(&fx), text, "{reason}");
    }
}

#[test]
fn a_second_refused_call_should_say_why_again() {
    for reasons in [["busy", "busy"], ["busy", "unavailable"]] {
        let mut c = Client::online();
        for reason in reasons {
            start(&mut c);
            assert_eq!(c.view.end_reason, "", "{reasons:?}");
            c.dispatch(
                "CALL_RING_STOP",
                json!({ "call_id": null, "reason": reason }),
            );
            assert_eq!(c.view.end_reason, reason, "{reasons:?}");
        }
    }
}

/// The call key of `channel_id`, pressed at `at_ms`.
fn press_at(c: &mut Client, channel_id: &str, at_ms: u64) -> Vec<Effect> {
    c.calls(CallsCommand::Start {
        channel_id: channel_id.into(),
        at_ms,
    })
}

#[test]
fn a_press_while_the_last_call_waits_for_its_answer_should_do_nothing() {
    for dm in [DM, BOB_DM] {
        for at_ms in [5_000, 14_999] {
            let mut c = Client::online();
            press_at(&mut c, DM, 5_000);
            let call = in_voice(&mut c);
            let fx = press_at(&mut c, dm, at_ms);
            assert!(gateway_frames(&fx).is_empty(), "{dm} {at_ms}");
            assert_eq!(leaves(&fx, call), 0, "{dm} {at_ms}");
            assert!(c.state.voice().is_some(), "{dm} {at_ms}: the channel stays");

            // The first call is still the one that rings here.
            c.dispatch(
                "CALL_RINGING",
                json!({ "call_id": "call-1", "callee_id": ALICE, "channel_id": DM }),
            );
            assert_eq!(c.view.status, RingStatus::RingingOutgoing, "{dm} {at_ms}");
            assert_eq!(c.view.channel_id, DM, "{dm} {at_ms}");
        }
    }
}

#[test]
fn a_press_while_the_last_call_waits_should_keep_the_dm_call_we_joined() {
    let mut c = Client::online();
    press_at(&mut c, DM, 0);
    join_bob(&mut c);
    let fx = press_at(&mut c, DM, 1);
    assert!(gateway_frames(&fx).is_empty());
    assert_eq!(c.view.status, RingStatus::Active);
    assert_eq!(c.view.channel_id, BOB_DM);
    assert!(c.state.voice().is_some());
}

#[test]
fn an_answer_that_never_comes_should_not_hold_the_call_key_for_long() {
    // Ten seconds on, or the clock went back.
    for at_ms in [15_000, 4_999, 0] {
        let mut c = Client::online();
        press_at(&mut c, DM, 5_000);
        let call = in_voice(&mut c);
        let fx = press_at(&mut c, BOB_DM, at_ms);
        assert!(gateway_frames(&fx).contains(&op_36_to_bob()), "{at_ms}");
        assert_eq!(leaves(&fx, call), 1, "{at_ms}");

        // The wait starts over with the new call.
        let fx = press_at(&mut c, DM, at_ms + 9_999);
        assert!(gateway_frames(&fx).is_empty(), "{at_ms}");
    }
}

#[test]
fn a_reconnect_should_free_the_call_key_at_once() {
    for back in [GatewayEvent::Resumed, GatewayEvent::Ready] {
        let mut c = Client::online();
        press_at(&mut c, DM, 0);
        c.gateway(GatewayEvent::Closed);
        c.gateway(back.clone());
        let fx = press_at(&mut c, BOB_DM, 1);
        assert_eq!(gateway_frames(&fx), [op_36_to_bob()], "{back:?}");
    }
}

#[test]
fn a_held_back_press_should_still_say_offline_or_answer_first() {
    let notice = |text: &str| Effect::View(ViewUpdate::Notice(text.into()));
    let mut c = Client::online();
    press_at(&mut c, DM, 0);
    c.dispatch(
        "CALL_RING",
        json!({ "call_id": "call-2", "caller_id": BOB, "channel_id": BOB_DM }),
    );
    let fx = press_at(&mut c, DM, 1);
    assert!(fx.contains(&notice(ANSWER_FIRST)));

    c.gateway(GatewayEvent::Closed);
    let fx = press_at(&mut c, DM, 2);
    assert!(fx.contains(&notice("You're offline. Try again in a moment.")));
}

/// The Error frame for a rate-limited op 36.
fn too_many_calls(c: &mut Client) -> Vec<Effect> {
    let frame = json!({ "code": 4290, "message": "Rate limited", "op": 36 });
    let event = GatewayEvent::of_error(&frame).expect("handled");
    c.gateway(event)
}

#[test]
fn a_rate_limited_call_should_say_so_and_free_the_call_key() {
    let mut c = Client::online();
    press_at(&mut c, DM, 0);
    let fx = too_many_calls(&mut c);
    assert_eq!(
        refused(&fx),
        ["Too many calls in a row. Try again in a minute."]
    );
    assert!(sounds(&fx).is_empty());
    // The phone's call page stops waiting on a reason.
    assert_eq!(c.view.end_reason, "rate_limited");
    assert_eq!(c.view.status, RingStatus::Idle);

    let fx = press_at(&mut c, BOB_DM, 1);
    assert_eq!(gateway_frames(&fx), [op_36_to_bob()]);
    assert_eq!(c.view.end_reason, "");
}

#[test]
fn a_rate_limit_with_no_call_waiting_should_say_nothing() {
    let mut c = Client::online();
    assert!(refused(&too_many_calls(&mut c)).is_empty());
    assert_eq!(c.view.end_reason, "");

    // Ours gave way to a call joined meanwhile.
    press_at(&mut c, DM, 0);
    join_bob(&mut c);
    assert!(refused(&too_many_calls(&mut c)).is_empty());
    assert_eq!(c.view.end_reason, "");
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn other_error_frames_should_leave_a_waiting_call_alone() {
    for frame in [
        json!({ "code": 4290, "message": "Rate limited", "op": 6 }),
        json!({ "code": 4290, "message": "Rate limited" }),
        json!({ "code": 4000, "message": "Unknown error", "op": 36 }),
        json!({ "message": "?", "op": 36 }),
        json!(null),
    ] {
        assert_eq!(GatewayEvent::of_error(&frame), None, "{frame}");
    }
}

#[test]
fn a_call_that_gave_way_to_an_answered_one_should_not_ring_or_say_why() {
    for confirmed in [true, false] {
        for rings in [true, false] {
            let mut c = Client::online();
            call_bob(&mut c);
            ring(&mut c);
            c.calls(CallsCommand::Accept { video: false });
            if confirmed {
                c.dispatch(
                    "CALL_RING_STOP",
                    json!({ "call_id": "call-1", "reason": "accepted" }),
                );
            }
            let status = c.view.status;
            if rings {
                let fx = c.dispatch(
                    "CALL_RINGING",
                    json!({ "call_id": "call-2", "callee_id": BOB, "channel_id": BOB_DM }),
                );
                assert_eq!(
                    gateway_frames(&fx),
                    [json!({ "op": 39, "d": { "call_id": "call-2" } })]
                );
                assert!(sounds(&fx).is_empty());
            } else {
                let fx = c.dispatch(
                    "CALL_RING_STOP",
                    json!({ "call_id": null, "reason": "unavailable" }),
                );
                assert!(refused(&fx).is_empty());
                assert!(!stops_a_tone(&fx));
            }
            assert_eq!(c.view.status, status, "{confirmed} {rings}");
            assert_eq!(c.view.call_id, "call-1", "{confirmed} {rings}");
            assert_eq!(c.view.end_reason, "", "{confirmed} {rings}");
        }
    }
}

#[test]
fn our_call_should_not_be_cancelled_when_we_join_its_room_before_it_rings() {
    let mut c = Client::online();
    start(&mut c);
    c.calls(CallsCommand::Join {
        channel_id: DM.into(),
        video: false,
    });
    let fx = c.dispatch(
        "CALL_RINGING",
        json!({ "call_id": "call-1", "callee_id": ALICE, "channel_id": DM }),
    );
    assert!(gateway_frames(&fx).is_empty());
    assert_eq!(c.view.status, RingStatus::Active);
}

#[test]
fn our_ring_should_end_with_its_session_but_outlast_a_resume() {
    let mut c = Client::online();
    ringing_alice(&mut c);
    c.gateway(GatewayEvent::Closed);
    c.gateway(GatewayEvent::Resumed);
    assert_eq!(c.view.status, RingStatus::RingingOutgoing);

    c.gateway(GatewayEvent::Closed);
    c.gateway(reconnecting());
    let fx = c.gateway(GatewayEvent::Ready);
    assert!(gateway_frames(&fx).contains(&json!({ "op": 39, "d": { "call_id": "call-1" } })));
    assert!(fx.contains(&Effect::View(ViewUpdate::StopSound(Sound::OutgoingRing))));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "disconnected");
}

#[test]
fn a_dm_call_should_play_no_voice_connect_sound_and_send_op_33_for_the_dm() {
    let mut c = Client::online();
    ring(&mut c);
    c.calls(CallsCommand::Accept { video: false });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    let (call, _) = voice_start(&fx).expect("joins");
    let fx = c.voice(call, VoiceUpdate::Connected);
    assert!(!sounds(&fx).contains(&Sound::Connect));
    assert_eq!(gateway_frames(&fx)[0]["op"], 33);
    assert_eq!(gateway_frames(&fx)[0]["d"]["channel_id"], DM);
}

#[test]
fn hang_up_should_leave_the_room_play_the_end_tone_and_end_the_call() {
    let mut c = Client::online();
    ring(&mut c);
    c.calls(CallsCommand::Accept { video: false });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    let (call, _) = voice_start(&fx).expect("joins");
    let fx = c.calls(CallsCommand::Leave);
    assert_eq!(sounds(&fx), [Sound::CallEnd]);
    assert!(fx.contains(&Effect::Voice {
        call,
        command: VoiceCommand::Leave
    }));
    assert_eq!(c.view.status, RingStatus::Idle);
    assert_eq!(c.view.end_reason, "left");
}

#[test]
fn a_move_should_leave_and_join_the_target_with_its_grant() {
    let mut c = Client::online();
    let voice = c
        .state
        .channels(SERVER)
        .expect("tree")
        .channels
        .iter()
        .find(|ch| ch.channel_type == yap_protocol::rest::ChannelType::Voice)
        .expect("a voice channel")
        .id
        .clone();
    let fx = c.command(Command::JoinVoice(voice.clone()));
    let (call, _) = voice_start(&fx).expect("joins");
    let fx = c.voice(
        call,
        VoiceUpdate::Moved(VoiceMoved {
            server_id: SERVER.into(),
            channel_id: "chan_target".into(),
            channel_name: "Lounge".into(),
            mover_name: "Mod".into(),
            grant: Some("grant-1".into()),
        }),
    );
    assert!(fx.contains(&Effect::View(ViewUpdate::Notice(
        "Mod moved you to Lounge".into()
    ))));
    assert!(fx.contains(&Effect::Voice {
        call,
        command: VoiceCommand::Leave
    }));
    let (next, target) = voice_start(&fx).expect("joins the target");
    assert_ne!(next, call);
    assert_eq!(target.channel_id, "chan_target");
    assert_eq!(target.move_grant.as_deref(), Some("grant-1"));
    let fx = c.voice(next, VoiceUpdate::Connected);
    assert_eq!(gateway_frames(&fx)[0]["d"]["move_grant"], "grant-1");
}

fn voice_channel(c: &Client) -> String {
    c.state
        .channels(SERVER)
        .expect("tree")
        .channels
        .iter()
        .find(|ch| ch.channel_type == yap_protocol::rest::ChannelType::Voice)
        .expect("a voice channel")
        .id
        .clone()
}

#[test]
fn a_reset_call_should_join_the_same_channel_again() {
    // The room lost our session (a reset object): the call cannot carry
    // on, so the same channel is joined afresh, with no leave in between.
    let mut c = Client::online();
    let voice = voice_channel(&c);
    let (call, _) = voice_start(&c.command(Command::JoinVoice(voice.clone()))).expect("joins");
    c.voice(call, VoiceUpdate::Connected);
    let fx = c.voice(call, VoiceUpdate::Reset);
    assert!(fx.contains(&Effect::VoiceForget(call)));
    let (next, target) = voice_start(&fx).expect("joins again");
    assert_ne!(next, call);
    assert_eq!(target.channel_id, voice);
    assert!(target.move_grant.is_none());
    assert!(gateway_frames(&fx).is_empty(), "no presence leave");
    assert!(!fx.contains(&Effect::View(ViewUpdate::Sound(Sound::Disconnect))));
    assert_eq!(
        c.state.voice().map(|v| v.channel_id.as_str()),
        Some(voice.as_str())
    );
}

#[test]
fn a_reset_before_the_room_said_ready_should_end_with_the_reason() {
    let mut c = Client::online();
    let voice = voice_channel(&c);
    let (call, _) = voice_start(&c.command(Command::JoinVoice(voice))).expect("joins");
    let fx = c.voice(call, VoiceUpdate::Reset);
    assert!(fx.contains(&Effect::VoiceForget(call)));
    assert!(voice_start(&fx).is_none());
    assert!(c.state.voice().is_none());
    assert!(c.state.status().contains("reset"), "{}", c.state.status());
}

#[test]
fn move_should_post_the_voice_move_route() {
    let mut c = Client::online();
    let fx = c.calls(CallsCommand::Move {
        user_id: ALICE.into(),
        from_channel_id: "a".into(),
        to_channel_id: "b".into(),
    });
    let request = fx
        .iter()
        .find_map(|e| match e {
            Effect::Http { request, .. } => Some(request.clone()),
            _ => None,
        })
        .expect("a request");
    assert_eq!(request.path(), "/api/voice/move");
    assert_eq!(
        request.body(),
        json!({ "server_id": SERVER, "user_id": ALICE, "from_channel_id": "a", "to_channel_id": "b" })
    );
}

#[test]
fn a_move_should_be_pending_until_answered_and_say_why_it_was_refused() {
    let mut c = Client::online();
    let fx = c.calls(CallsCommand::Move {
        user_id: ALICE.into(),
        from_channel_id: "a".into(),
        to_channel_id: "b".into(),
    });
    let id = fx
        .iter()
        .find_map(|e| match e {
            Effect::Http { id, .. } => Some(*id),
            _ => None,
        })
        .expect("a request");
    assert!(c.view.move_pending);
    c.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 403,
            message: "ROLE_HIERARCHY".into(),
        }),
    });
    assert!(!c.view.move_pending);
    assert_eq!(
        c.view.move_error,
        "You can't move someone with an equal or higher role."
    );

    // The next one clears the copy as it goes, and an agreed move leaves
    // none.
    let fx = c.calls(CallsCommand::Move {
        user_id: ALICE.into(),
        from_channel_id: "a".into(),
        to_channel_id: "b".into(),
    });
    assert!(c.view.move_pending);
    assert!(c.view.move_error.is_empty());
    let request = fx
        .iter()
        .find_map(|e| match e {
            Effect::Http { request, .. } => Some(request.clone()),
            _ => None,
        })
        .expect("a request");
    c.respond(&request, json!({ "success": true }));
    assert!(!c.view.move_pending);
    assert!(c.view.move_error.is_empty());
}

#[test]
fn a_sticker_should_land_in_the_view_with_a_new_seq() {
    let mut c = Client::online();
    let voice = c
        .state
        .channels(SERVER)
        .expect("tree")
        .channels
        .iter()
        .find(|ch| ch.channel_type == yap_protocol::rest::ChannelType::Voice)
        .expect("a voice channel")
        .id
        .clone();
    let fx = c.command(Command::JoinVoice(voice));
    let (call, _) = voice_start(&fx).expect("joins");
    let sticker = yap_protocol::voice_app::AppEvent::decode(&json!({
        "type": "reaction.sticker", "url": "https://static.klipy.com/a.webp",
        "contentType": "image/webp", "displayMode": "rain", "participant_id": "p", "user_id": ALICE,
    }))
    .expect("decodes");
    c.voice(
        call,
        VoiceUpdate::App {
            event: Box::new(sticker),
            now_ms: 0,
        },
    );
    assert_eq!(c.view.stickers.len(), 1);
    assert_eq!(c.view.stickers[0].display_mode, "rain");
    assert_eq!(c.view.stickers[0].seq, 1);
    let fx = c.calls(CallsCommand::Sticker {
        url: "https://static.klipy.com/b.gif".into(),
        content_type: String::new(),
        display_mode: "nope".into(),
    });
    let frame = fx
        .iter()
        .find_map(|e| match e {
            Effect::Voice {
                command: VoiceCommand::SendApp(frame),
                ..
            } => Some(serde_json::from_str::<Value>(frame).expect("json")),
            _ => None,
        })
        .expect("sent");
    assert_eq!(
        frame["d"],
        json!({ "type": "reaction.sticker", "url": "https://static.klipy.com/b.gif",
                "contentType": "image/gif", "displayMode": "single" })
    );
}

// Losing the server the call is in

const OTHER: &str = "srv_fixture_two";

fn leaves(fx: &[Effect], call: CallId) -> usize {
    let leave = Effect::Voice {
        call,
        command: VoiceCommand::Leave,
    };
    fx.iter().filter(|e| **e == leave).count()
}

/// In a voice channel of the shown server (its tree loaded).
fn in_voice(c: &mut Client) -> CallId {
    let voice = voice_channel(c);
    let (call, _) = voice_start(&c.command(Command::JoinVoice(voice))).expect("joins");
    c.voice(call, VoiceUpdate::Connected);
    call
}

/// Moved into a server whose channel tree was never loaded.
fn in_voice_of_other(c: &mut Client) -> CallId {
    let call = in_voice(c);
    let fx = c.voice(
        call,
        VoiceUpdate::Moved(VoiceMoved {
            server_id: OTHER.into(),
            channel_id: "chan_other".into(),
            channel_name: "Lounge".into(),
            mover_name: "Mod".into(),
            grant: None,
        }),
    );
    assert!(c.state.channels(OTHER).is_none(), "tree not loaded");
    let (next, _) = voice_start(&fx).expect("joins the target");
    c.voice(next, VoiceUpdate::Connected);
    next
}

/// In a DM call, which no server owns.
fn in_dm_call(c: &mut Client) -> CallId {
    ring(c);
    c.calls(CallsCommand::Accept { video: false });
    let fx = c.dispatch(
        "CALL_RING_STOP",
        json!({ "call_id": "call-1", "reason": "accepted" }),
    );
    voice_start(&fx).expect("joins").0
}

fn member_remove(c: &mut Client, server_id: &str) -> Vec<Effect> {
    let me = c.me();
    c.dispatch(
        "GUILD_MEMBER_REMOVE",
        json!({ "server_id": server_id, "user_id": me }),
    )
}

fn guild_delete(c: &mut Client, server_id: &str) -> Vec<Effect> {
    c.dispatch("GUILD_DELETE", json!({ "id": server_id }))
}

/// The server list changes and its refetch answers without `gone`.
fn refetch_without(c: &mut Client, gone: &str) -> Vec<Effect> {
    let mut list = fixture("servers-list.json");
    list.as_array_mut()
        .expect("list")
        .retain(|s| s["id"] != gone);
    c.dispatch("USER_SERVERS_UPDATE", json!({}));
    c.respond(&ApiRequest::Servers, list)
}

#[test]
fn being_removed_from_the_calls_server_should_end_the_call_once() {
    let mut c = Client::online();
    let call = in_voice(&mut c);
    let mut fx = member_remove(&mut c, SERVER);
    fx.extend(member_remove(&mut c, SERVER));
    fx.extend(guild_delete(&mut c, SERVER));
    assert_eq!(leaves(&fx, call), 1);
    assert!(c.state.voice().is_none());
}

#[test]
fn a_removal_should_end_the_call_with_the_server_tree_not_loaded() {
    let mut c = Client::online();
    let call = in_voice_of_other(&mut c);
    let fx = member_remove(&mut c, OTHER);
    assert_eq!(leaves(&fx, call), 1);
    assert!(c.state.voice().is_none());
}

#[test]
fn a_deleted_server_should_end_the_call_in_it_once() {
    let mut c = Client::online();
    let call = in_voice(&mut c);
    let mut fx = guild_delete(&mut c, SERVER);
    fx.extend(guild_delete(&mut c, SERVER));
    assert_eq!(leaves(&fx, call), 1);
    assert!(c.state.voice().is_none());
}

#[test]
fn a_server_gone_from_the_refetched_list_should_end_the_call_in_it() {
    let mut c = Client::online();
    let call = in_voice(&mut c);
    let mut fx = refetch_without(&mut c, SERVER);
    fx.extend(guild_delete(&mut c, SERVER));
    assert_eq!(leaves(&fx, call), 1);
    assert!(c.state.voice().is_none());
}

#[test]
fn a_failed_refetch_should_not_end_the_call() {
    let mut c = Client::online();
    let call = in_voice(&mut c);
    c.dispatch("USER_SERVERS_UPDATE", json!({}));
    let id = c
        .asked
        .iter()
        .rev()
        .find(|(_, r)| *r == ApiRequest::Servers)
        .expect("asked")
        .0;
    let fx = c.input(Input::Http {
        id,
        result: Err(yap_core::ApiError::Http {
            status: 500,
            message: "down".into(),
        }),
    });
    assert_eq!(leaves(&fx, call), 0);
    assert!(c.state.voice().is_some());
}

#[test]
fn losing_another_server_should_not_end_a_call() {
    for lose in [member_remove, guild_delete, refetch_without] {
        let mut c = Client::online();
        let call = in_voice(&mut c);
        assert_eq!(leaves(&lose(&mut c, OTHER), call), 0);
        assert!(c.state.voice().is_some());
    }
}

#[test]
fn losing_a_server_should_not_end_a_dm_call() {
    for lose in [member_remove, guild_delete, refetch_without] {
        let mut c = Client::online();
        let call = in_dm_call(&mut c);
        assert_eq!(leaves(&lose(&mut c, SERVER), call), 0);
        assert!(c.state.voice().is_some());
    }
}

#[test]
fn leaving_the_calls_server_yourself_should_end_the_call() {
    let mut c = Client::online();
    let call = in_voice_of_other(&mut c);
    c.command(Command::Admin(AdminCommand::LeaveServer {
        server_id: OTHER.into(),
    }));
    let request = ApiRequest::Admin(AdminRequest::LeaveServer {
        server_id: OTHER.into(),
    });
    let fx = c.respond(&request, json!({ "left": true }));
    assert_eq!(leaves(&fx, call), 1);
    assert!(c.state.voice().is_none());
}
