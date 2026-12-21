//! The voice join driver (`YAP_FIXTURE_VOICE_JOIN=<scenario>`): replays
//! voice rosters so the join cards can be seen and captured offline. It works
//! on any fixture, from its gateway connect.
//!
//! It sends a baseline roster first (the lounge already has Eli in it), waits
//! out the core's quiet window (a reconnect replay is not a join), then plays
//! one scenario and leaves the rosters as they are:
//!
//! - `single`: Ana joins the lounge.
//! - `update`: Ana joins; 2.4 s on Ben does; 1.7 s on Cy and Dee do (one
//!   card, rewritten twice: "Ana", "Ana and Ben", "Ana and 3 others").
//! - `long`: two people with very long names join.
//! - `in-call`: you join the lounge, then Dee joins Late night (the card has
//!   no Join).
//! - `other-server`: Cy joins Standup, a voice channel of a second server
//!   ("Ops Crew", only with this driver on): the card names its server.
//!

use yap_protocol::rest::{Category, Channel, ChannelType, ChannelsResponse};

// The driver does I/O (a tokio channel and sleeps); the ids and the second
// server's channels above stay pure, so the wasm build can answer them.
#[cfg(feature = "runtime")]
pub use driver::run;

/// The second voice channel (only with this driver on).
pub const LATE: &str = "chan_fixture_late_night";

/// The second server (only with this driver on) and its voice channel.
pub const OTHER_SERVER: &str = "srv_fixture_ops";
pub const STANDUP: &str = "chan_fixture_standup";

/// The second server's channels: one voice channel.
pub fn other_server_channels() -> ChannelsResponse {
    ChannelsResponse {
        channels: vec![Channel {
            id: STANDUP.into(),
            server_id: Some(OTHER_SERVER.into()),
            name: "Standup".into(),
            description: None,
            channel_type: ChannelType::Voice,
            category_id: Some("cat_fixture_ops_voice".into()),
            position: 0,
            created_at: None,
            permissions: None,
            allow_public_shares: None,
            voice_status: None,
        }],
        categories: vec![Category {
            id: "cat_fixture_ops_voice".into(),
            server_id: Some(OTHER_SERVER.into()),
            name: "Voice".into(),
            rank: 0,
        }],
    }
}

/// The scenario named by `YAP_FIXTURE_VOICE_JOIN`, if any.
pub fn from_env() -> Option<String> {
    let name = std::env::var("YAP_FIXTURE_VOICE_JOIN").ok()?;
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(feature = "runtime")]
mod driver {
    use std::time::Duration;

    use tokio::sync::mpsc::UnboundedSender;
    use yap_protocol::payload::{VoiceChannelMember, VoiceChannelStateUpdate};

    use super::super::{media_base, AUTHORS, VOICE};
    use super::{LATE, STANDUP};
    use crate::store::{Command, Dispatch, GatewayEvent, Input, SessionId};

    /// One person in a roster.
    #[derive(Clone, Copy)]
    struct Person {
        id: &'static str,
        username: &'static str,
        display: &'static str,
    }

    const ELI: Person = Person {
        id: AUTHORS[5].0,
        username: "eli",
        display: "Eli",
    };
    const ANA: Person = Person {
        id: "user_fixture_ana",
        username: "ana",
        display: "Ana",
    };
    const BEN: Person = Person {
        id: "user_fixture_ben",
        username: "ben",
        display: "Ben",
    };
    const CY: Person = Person {
        id: "user_fixture_cy",
        username: "cy",
        display: "Cy",
    };
    const DEE: Person = Person {
        id: "user_fixture_dee",
        username: "dee",
        display: "Dee",
    };
    const LONG_A: Person = Person {
        id: "user_fixture_long_a",
        username: "bartholomew",
        display: "Bartholomew Featherstonehaugh",
    };
    const LONG_B: Person = Person {
        id: "user_fixture_long_b",
        username: "nightmare",
        display: "xX_NightmareSlayer_Xx",
    };

    fn member(person: Person) -> VoiceChannelMember {
        VoiceChannelMember {
            user_id: person.id.into(),
            name: Some(person.display.into()),
            username: Some(person.username.into()),
            display_name: Some(person.display.into()),
            // A path on the API's own origin, so a local media server there can
            // serve it (YAP_API_URL and YAP_FIXTURE_MEDIA): a third party's
            // picture would go through the media proxy, which an offline run has
            // no session for.
            avatar_url: Some(media_base().map(|_| format!("/av/{}.png", person.username))),
            self_mute: Some(false),
            self_deaf: Some(false),
            self_video: Some(false),
            self_stream: Some(false),
            stream_preview_url: None,
            joined_at: None,
            connection_state: None,
            connected: Some(true),
        }
    }

    fn state(channel: &str, people: &[Person]) -> VoiceChannelStateUpdate {
        VoiceChannelStateUpdate {
            channel_id: channel.into(),
            members: people.iter().copied().map(member).collect(),
            started_at: None,
        }
    }

    /// Runs until the scenario is played or the inbox closes.
    pub async fn run(inbox: UnboundedSender<Input>, session: SessionId, scenario: String) {
        eprintln!("[voice-join] scenario {scenario}");
        let send = |update: VoiceChannelStateUpdate| {
            inbox
                .send(Input::Gateway {
                    session,
                    event: GatewayEvent::Dispatch(Dispatch::VoiceChannelState(update)),
                })
                .is_ok()
        };
        let sleep = |ms: u64| tokio::time::sleep(Duration::from_millis(ms));

        // The baseline: Eli is already in the lounge. It lands inside the quiet
        // window, so it is the first state, not a join.
        sleep(300).await;
        if !send(state(VOICE, &[ELI])) {
            return;
        }
        // Past the core's 5 s quiet window.
        sleep(6_500).await;

        // Logged for the capture script: each step says what the cards show now.
        let step = |n: u32| eprintln!("[voice-join] step {n}");
        match scenario.as_str() {
            "single" => {
                step(1);
                send(state(VOICE, &[ELI, ANA]));
            }
            "update" => {
                step(1);
                send(state(VOICE, &[ELI, ANA]));
                sleep(2_400).await;
                step(2);
                send(state(VOICE, &[ELI, ANA, BEN]));
                sleep(1_700).await;
                step(3);
                send(state(VOICE, &[ELI, ANA, BEN, CY, DEE]));
            }
            "long" => {
                step(1);
                send(state(VOICE, &[ELI, LONG_A, LONG_B]));
            }
            "in-call" => {
                // You are in the lounge; Dee walks into Late night.
                let _ = inbox.send(Input::User(Command::JoinVoice(VOICE.into())));
                sleep(2_000).await;
                step(1);
                send(state(LATE, &[DEE]));
            }
            "other-server" => {
                step(1);
                send(state(STANDUP, &[CY]));
            }
            other => eprintln!("[voice-join] unknown scenario {other}"),
        }
    }
}
