//! Voice channel join notifications: one card per voice channel saying who
//! walked in. The rules (when one shows, what it says, how it groups and
//! when it goes) without Qt or Win32. The web's `src/lib/voice-join-notify.ts`
//! decides the same way; keep the two rule lists alike.
//!
//! A join to a voice channel you can see and are not in shows, unless:
//!   - it is you;
//!   - that channel's view is on screen;
//!   - it is a reconnect replay or the first snapshot;
//!   - the person is blocked;
//!   - the same person was announced for that channel in the last 2 minutes;
//!   - your status is Do not disturb;
//!   - the channel or its server is muted, or set to mentions or nothing
//!     ([`level_suppresses`]);
//!   - the "Voice channel joins" setting is off.
//!
//! One card per channel (`voice-join:{channelId}`): a join while it is up
//! rewrites it; a named person who leaves is taken off it, and a card left
//! with nobody goes at once. At most [`MAX_CARDS`] at a time: a third
//! channel dismisses the oldest.

use std::collections::HashMap;

use serde::Serialize;

use crate::notification_levels::{is_mute_active, NotificationLevel, NotificationSetting};

/// The same person again in the same channel within this stays quiet.
pub const COOLDOWN_MS: i64 = 2 * 60 * 1000;
/// Join cards up at once (one per channel).
pub const MAX_CARDS: usize = 2;
/// How long an in-app card stays up (other toasts take 4 s).
pub const CARD_MS: i64 = 6_000;
/// A burst nobody closed (a toast nobody saw) ends after this.
pub const BURST_MS: i64 = 5 * 60 * 1000;
/// Faces on a card.
pub const MAX_FACES: usize = 3;
/// A name in a plain string (Windows toast, accessible name) is cut here.
pub const PLAIN_NAME_MAX: usize = 20;

/// The card's id, shared by the in-app card and the Windows toast's tag.
pub fn card_id(channel_id: &str) -> String {
    format!("voice-join:{channel_id}")
}

/// Whether the notification settings keep joins quiet. Muted (the channel or
/// its server) always does. An explicit level of mentions or nothing (the
/// channel's row, else the server's) does. The default, with no row at all
/// (servers default to mentions), does not.
///
/// The owner's call for v1; it may flip to "the effective level", which
/// would make the default quiet too. Keep `voice-join-notify.ts` in step.
pub fn level_suppresses(
    channel: Option<&NotificationSetting>,
    server: Option<&NotificationSetting>,
    now_ms: i64,
) -> bool {
    if is_mute_active(channel, now_ms) || is_mute_active(server, now_ms) {
        return true;
    }
    let explicit = channel
        .and_then(|c| c.level)
        .or_else(|| server.and_then(|s| s.level));
    matches!(
        explicit,
        Some(NotificationLevel::Mentions | NotificationLevel::None)
    )
}

/// Someone in a voice channel, as the tree shows them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub user_id: String,
    /// The tree's name for them (server nickname, else display name).
    pub name: String,
    /// Absolute, or empty for the initial.
    pub avatar: String,
}

/// The channel a roster belongs to. `name` is empty for one you cannot see.
#[derive(Debug, Clone, Copy, Default)]
pub struct ChannelInfo<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub server_id: &'a str,
    pub server_name: &'a str,
}

/// What the rules read besides the rosters.
#[derive(Debug, Clone, Copy, Default)]
pub struct Context<'a> {
    pub me: &'a str,
    pub now_ms: i64,
    /// The "Voice channel joins" setting.
    pub enabled: bool,
    /// A reconnect replay or the first snapshot.
    pub replay: bool,
    /// Your status is Do not disturb.
    pub dnd: bool,
    /// This channel's view is on screen.
    pub on_screen: bool,
    /// [`level_suppresses`] for this channel.
    pub level_quiet: bool,
    /// Everyone you blocked.
    pub blocked: &'a [String],
    /// You are in a call (any): the card has no Join.
    pub in_call: bool,
    /// The server on screen, if any: its name is left off line 2.
    pub shown_server: Option<&'a str>,
}

/// A card as the shell draws it (the in-app card, or the Windows toast).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    pub id: String,
    pub channel_id: String,
    pub server_id: String,
    /// Line 1's names: the first two joiners, or the first one for three
    /// or more. The layout shortens only these.
    pub names: Vec<String>,
    /// "and {others} others": 0 below three people.
    pub others: usize,
    /// Line 1 in full.
    pub line1: String,
    pub channel: String,
    /// Line 2's server: empty when it is the server on screen.
    pub server: String,
    /// Up to [`MAX_FACES`], in join order (the first on top).
    pub faces: Vec<Person>,
    /// The open target's name: "Ana and Ben joined Lounge in Ralph HQ".
    pub accessible_name: String,
    /// The Windows toast's title and body (names capped, server always).
    pub toast_title: String,
    pub toast_body: String,
    /// Hides Join: one click must never pull you out of a call.
    pub in_call: bool,
    /// Counts rewrites: the time bar refills on each.
    pub revision: u64,
}

/// What the shell does with a card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JoinEvent {
    /// A new card enters.
    Show(CardView),
    /// The card up for that channel is rewritten in place (same id).
    Update(CardView),
    /// The card goes at once.
    #[serde(rename_all = "camelCase")]
    Dismiss { id: String, channel_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Card {
    channel_id: String,
    server_id: String,
    channel: String,
    server: String,
    people: Vec<Person>,
    updated_ms: i64,
    revision: u64,
}

/// The cards up and who was announced where; owned by the store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceJoins {
    /// Oldest first.
    cards: Vec<Card>,
    /// When each (channel, user) was last announced.
    announced: HashMap<(String, String), i64>,
    /// The "Voice channel joins" setting (on by default).
    pub enabled: bool,
}

impl Default for VoiceJoins {
    fn default() -> Self {
        Self {
            cards: Vec::new(),
            announced: HashMap::new(),
            enabled: true,
        }
    }
}

/// `text` cut to `max` characters plus "…".
pub fn cap(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut out: String = text.chars().take(max).collect();
        out.push('…');
        out
    }
}

/// Line 1 (section 4): "A joined", "A and B joined", "A and n others joined"
/// with n the people after the first (never "1 others").
pub fn names_sentence(names: &[&str]) -> String {
    match names {
        [] => String::new(),
        [a] => format!("{a} joined"),
        [a, b] => format!("{a} and {b} joined"),
        [a, rest @ ..] => format!("{a} and {} others joined", rest.len()),
    }
}

impl Card {
    fn view(&self, in_call: bool, shown_server: Option<&str>) -> CardView {
        let all: Vec<&str> = self.people.iter().map(|p| p.name.as_str()).collect();
        let capped: Vec<String> = all.iter().map(|n| cap(n, PLAIN_NAME_MAX)).collect();
        let capped: Vec<&str> = capped.iter().map(String::as_str).collect();
        let line1 = names_sentence(&all);
        let toast_title = names_sentence(&capped);
        let named = if all.len() >= 3 { 1 } else { all.len() };
        let others = if all.len() >= 3 { all.len() - 1 } else { 0 };
        let other_server = !self.server.is_empty() && shown_server != Some(self.server_id.as_str());
        let server = if other_server {
            self.server.clone()
        } else {
            String::new()
        };
        let mut accessible_name = format!("{toast_title} {}", self.channel);
        if other_server {
            accessible_name.push_str(" in ");
            accessible_name.push_str(&self.server);
        }
        let toast_body = if self.server.is_empty() {
            self.channel.clone()
        } else {
            format!("{} · {}", self.channel, self.server)
        };
        CardView {
            id: card_id(&self.channel_id),
            channel_id: self.channel_id.clone(),
            server_id: self.server_id.clone(),
            names: all[..named].iter().map(|n| (*n).to_owned()).collect(),
            others,
            line1,
            channel: self.channel.clone(),
            server,
            faces: self.people.iter().take(MAX_FACES).cloned().collect(),
            accessible_name,
            toast_title,
            toast_body,
            in_call,
            revision: self.revision,
        }
    }

    fn dismiss(&self) -> JoinEvent {
        JoinEvent::Dismiss {
            id: card_id(&self.channel_id),
            channel_id: self.channel_id.clone(),
        }
    }
}

impl VoiceJoins {
    /// The card up for `channel_id`, as it would be drawn now.
    pub fn card(
        &self,
        channel_id: &str,
        in_call: bool,
        shown_server: Option<&str>,
    ) -> Option<CardView> {
        self.cards
            .iter()
            .find(|c| c.channel_id == channel_id)
            .map(|c| c.view(in_call, shown_server))
    }

    /// Channels with a card up, oldest first.
    pub fn channels(&self) -> Vec<String> {
        self.cards.iter().map(|c| c.channel_id.clone()).collect()
    }

    /// The shell closed the card (its time ran out, Dismiss, Open, Join, or
    /// its toast went): the next join starts a new one.
    pub fn closed(&mut self, channel_id: &str) -> bool {
        let before = self.cards.len();
        self.cards.retain(|c| c.channel_id != channel_id);
        self.cards.len() != before
    }

    /// Every card goes (signed out, the setting turned off).
    pub fn clear(&mut self) -> Vec<JoinEvent> {
        std::mem::take(&mut self.cards)
            .iter()
            .map(Card::dismiss)
            .collect()
    }

    /// Drops bursts nobody closed and announcements past the cooldown.
    fn prune(&mut self, now_ms: i64, out: &mut Vec<JoinEvent>) {
        self.announced
            .retain(|_, at| now_ms.saturating_sub(*at) < COOLDOWN_MS);
        self.cards.retain(|card| {
            let live = now_ms.saturating_sub(card.updated_ms) < BURST_MS;
            if !live {
                out.push(card.dismiss());
            }
            live
        });
    }

    /// A voice channel's roster went from `prev` (user ids) to `next`: what
    /// the shell shows, rewrites or dismisses.
    pub fn on_roster(
        &mut self,
        ctx: &Context,
        channel: ChannelInfo,
        prev: &[&str],
        next: &[Person],
    ) -> Vec<JoinEvent> {
        let mut out = Vec::new();
        self.prune(ctx.now_ms, &mut out);
        let me_in = !ctx.me.is_empty() && next.iter().any(|p| p.user_id == ctx.me);

        // The card up: you joined it (it goes), or people left it.
        let mut rewritten = false;
        if let Some(at) = self.cards.iter().position(|c| c.channel_id == channel.id) {
            let card = &mut self.cards[at];
            let before = card.people.len();
            card.people
                .retain(|p| next.iter().any(|n| n.user_id == p.user_id));
            if me_in || card.people.is_empty() {
                out.push(card.dismiss());
                self.cards.remove(at);
            } else if card.people.len() != before {
                card.revision += 1;
                rewritten = true;
            }
        }

        let joiners: Vec<&Person> = next
            .iter()
            .filter(|p| p.user_id != ctx.me && !prev.contains(&p.user_id.as_str()))
            .collect();
        let quiet = !self.enabled
            || channel.name.is_empty()
            || me_in
            || ctx.replay
            || ctx.dnd
            || ctx.on_screen
            || ctx.level_quiet;
        let mut fresh = Vec::new();
        if !quiet {
            for person in joiners {
                if ctx.blocked.contains(&person.user_id) {
                    continue;
                }
                let key = (channel.id.to_owned(), person.user_id.clone());
                if self
                    .announced
                    .get(&key)
                    .is_some_and(|at| ctx.now_ms.saturating_sub(*at) < COOLDOWN_MS)
                {
                    continue;
                }
                self.announced.insert(key, ctx.now_ms);
                fresh.push(person.clone());
            }
        }

        let at = self.cards.iter().position(|c| c.channel_id == channel.id);
        match (at, fresh.is_empty()) {
            (Some(at), true) => {
                if rewritten {
                    out.push(JoinEvent::Update(
                        self.cards[at].view(ctx.in_call, ctx.shown_server),
                    ));
                }
            }
            (Some(at), false) => {
                let card = &mut self.cards[at];
                card.people.extend(fresh);
                card.updated_ms = ctx.now_ms;
                if !rewritten {
                    card.revision += 1;
                }
                out.push(JoinEvent::Update(card.view(ctx.in_call, ctx.shown_server)));
            }
            (None, true) => {}
            (None, false) => {
                if self.cards.len() >= MAX_CARDS {
                    let oldest = self.cards.remove(0);
                    out.push(oldest.dismiss());
                }
                let card = Card {
                    channel_id: channel.id.to_owned(),
                    server_id: channel.server_id.to_owned(),
                    channel: channel.name.to_owned(),
                    server: channel.server_name.to_owned(),
                    people: fresh,
                    updated_ms: ctx.now_ms,
                    revision: 0,
                };
                out.push(JoinEvent::Show(card.view(ctx.in_call, ctx.shown_server)));
                self.cards.push(card);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notification_levels::NotificationTargetType;

    const NOW: i64 = 1_800_000_000_000;
    const ME: &str = "u_me";

    fn person(id: &str, name: &str) -> Person {
        Person {
            user_id: id.into(),
            name: name.into(),
            avatar: format!("https://example.test/{id}.png"),
        }
    }

    fn ana() -> Person {
        person("u_ana", "Ana")
    }
    fn ben() -> Person {
        person("u_ben", "Ben")
    }
    fn cy() -> Person {
        person("u_cy", "Cy")
    }
    fn dee() -> Person {
        person("u_dee", "Dee")
    }

    fn ctx() -> Context<'static> {
        Context {
            me: ME,
            now_ms: NOW,
            enabled: true,
            shown_server: Some("s_hq"),
            ..Context::default()
        }
    }

    fn lounge() -> ChannelInfo<'static> {
        ChannelInfo {
            id: "c_lounge",
            name: "Lounge",
            server_id: "s_hq",
            server_name: "Ralph HQ",
        }
    }

    fn late() -> ChannelInfo<'static> {
        ChannelInfo {
            id: "c_late",
            name: "Late night",
            server_id: "s_hq",
            server_name: "Ralph HQ",
        }
    }

    fn third() -> ChannelInfo<'static> {
        ChannelInfo {
            id: "c_third",
            name: "Third",
            server_id: "s_hq",
            server_name: "Ralph HQ",
        }
    }

    fn ids(people: &[Person]) -> Vec<&str> {
        people.iter().map(|p| p.user_id.as_str()).collect()
    }

    /// The roster grows from `prev` to `next`.
    fn step(
        joins: &mut VoiceJoins,
        ctx: &Context,
        channel: ChannelInfo,
        prev: &[Person],
        next: &[Person],
    ) -> Vec<JoinEvent> {
        joins.on_roster(ctx, channel, &ids(prev), next)
    }

    fn shown(events: &[JoinEvent]) -> &CardView {
        match events {
            [JoinEvent::Show(card)] => card,
            other => panic!("expected one Show, got {other:?}"),
        }
    }

    fn updated(events: &[JoinEvent]) -> &CardView {
        match events {
            [JoinEvent::Update(card)] => card,
            other => panic!("expected one Update, got {other:?}"),
        }
    }

    fn setting(
        target_type: NotificationTargetType,
        level: Option<NotificationLevel>,
        muted: bool,
    ) -> NotificationSetting {
        NotificationSetting {
            target_type,
            target_id: "x".into(),
            level,
            muted,
            muted_until: None,
        }
    }

    #[test]
    fn one_person_shows_a_card() {
        let mut joins = VoiceJoins::default();
        let events = step(&mut joins, &ctx(), lounge(), &[], &[ana()]);
        let card = shown(&events);
        assert_eq!(card.id, "voice-join:c_lounge");
        assert_eq!(card.line1, "Ana joined");
        assert_eq!(card.names, ["Ana"]);
        assert_eq!(card.others, 0);
        assert_eq!(card.channel, "Lounge");
        assert_eq!(card.server, "");
        assert_eq!(card.accessible_name, "Ana joined Lounge");
        assert_eq!(card.toast_title, "Ana joined");
        assert_eq!(card.toast_body, "Lounge · Ralph HQ");
        assert_eq!(card.faces, [ana()]);
        assert!(!card.in_call);
    }

    #[test]
    fn first_snapshot_and_reconnect_replay_stay_quiet() {
        let mut joins = VoiceJoins::default();
        let replay = Context {
            replay: true,
            ..ctx()
        };
        // The first snapshot: everyone already there.
        assert!(step(&mut joins, &replay, lounge(), &[], &[ana(), ben()]).is_empty());
        // A reconnect's restated roster with someone new.
        assert!(step(&mut joins, &replay, lounge(), &[ana()], &[ana(), cy()]).is_empty());
        // Not counted as announced: a real join right after shows.
        assert_eq!(
            shown(&step(&mut joins, &ctx(), late(), &[], &[cy()])).line1,
            "Cy joined"
        );
    }

    #[test]
    fn your_own_join_never_shows_and_dismisses_the_card() {
        let mut joins = VoiceJoins::default();
        let me = person(ME, "Me");
        assert!(step(&mut joins, &ctx(), lounge(), &[], std::slice::from_ref(&me)).is_empty());
        // Others joining a channel you are in: the join sound's job.
        assert!(step(
            &mut joins,
            &ctx(),
            lounge(),
            std::slice::from_ref(&me),
            &[me.clone(), ana()]
        )
        .is_empty());
        // A card up, then you join that channel: it goes.
        let mut joins = VoiceJoins::default();
        step(&mut joins, &ctx(), late(), &[], &[ben()]);
        let events = step(&mut joins, &ctx(), late(), &[ben()], &[ben(), me]);
        assert_eq!(
            events,
            [JoinEvent::Dismiss {
                id: "voice-join:c_late".into(),
                channel_id: "c_late".into()
            }]
        );
        assert!(joins.channels().is_empty());
    }

    #[test]
    fn the_channel_on_screen_stays_quiet() {
        let mut joins = VoiceJoins::default();
        let on_screen = Context {
            on_screen: true,
            ..ctx()
        };
        assert!(step(&mut joins, &on_screen, lounge(), &[], &[ana()]).is_empty());
    }

    #[test]
    fn a_channel_you_cannot_see_stays_quiet() {
        let mut joins = VoiceJoins::default();
        let hidden = ChannelInfo {
            name: "",
            ..lounge()
        };
        assert!(step(&mut joins, &ctx(), hidden, &[], &[ana()]).is_empty());
    }

    #[test]
    fn blocked_people_are_left_out() {
        let mut joins = VoiceJoins::default();
        let blocked = vec!["u_ana".to_owned()];
        let ctx = Context {
            blocked: &blocked,
            ..ctx()
        };
        assert!(step(&mut joins, &ctx, lounge(), &[], &[ana()]).is_empty());
        // With someone else, only they are named.
        let card = shown(&step(&mut joins, &ctx, lounge(), &[ana()], &[ana(), ben()])).clone();
        assert_eq!(card.line1, "Ben joined");
    }

    #[test]
    fn the_same_person_within_two_minutes_stays_quiet() {
        let mut joins = VoiceJoins::default();
        shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()]));
        joins.closed("c_lounge");
        // Ana leaves and comes back a minute later.
        step(&mut joins, &ctx(), lounge(), &[ana()], &[]);
        let later = Context {
            now_ms: NOW + 60_000,
            ..ctx()
        };
        assert!(step(&mut joins, &later, lounge(), &[], &[ana()]).is_empty());
        // Just inside the window still counts.
        step(&mut joins, &later, lounge(), &[ana()], &[]);
        let edge = Context {
            now_ms: NOW + COOLDOWN_MS - 1,
            ..ctx()
        };
        assert!(step(&mut joins, &edge, lounge(), &[], &[ana()]).is_empty());
        // Another channel is another count.
        assert_eq!(
            shown(&step(&mut joins, &later, late(), &[], &[ana()])).line1,
            "Ana joined"
        );
    }

    #[test]
    fn the_same_person_after_two_minutes_shows_again() {
        let mut joins = VoiceJoins::default();
        shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()]));
        joins.closed("c_lounge");
        step(&mut joins, &ctx(), lounge(), &[ana()], &[]);
        let after = Context {
            now_ms: NOW + COOLDOWN_MS,
            ..ctx()
        };
        assert_eq!(
            shown(&step(&mut joins, &after, lounge(), &[], &[ana()])).line1,
            "Ana joined"
        );
    }

    #[test]
    fn do_not_disturb_stays_quiet() {
        let mut joins = VoiceJoins::default();
        let dnd = Context { dnd: true, ..ctx() };
        assert!(step(&mut joins, &dnd, lounge(), &[], &[ana()]).is_empty());
    }

    #[test]
    fn the_setting_off_stays_quiet() {
        let mut joins = VoiceJoins {
            enabled: false,
            ..VoiceJoins::default()
        };
        assert!(step(&mut joins, &ctx(), lounge(), &[], &[ana()]).is_empty());
    }

    #[test]
    fn muted_server_or_channel_suppresses() {
        use NotificationTargetType::{Channel, Server};
        let muted_server = setting(Server, Some(NotificationLevel::All), true);
        let muted_channel = setting(Channel, Some(NotificationLevel::All), true);
        assert!(level_suppresses(None, Some(&muted_server), NOW));
        assert!(level_suppresses(Some(&muted_channel), None, NOW));
        // A channel set to all does not lift its muted server.
        let all = setting(Channel, Some(NotificationLevel::All), false);
        assert!(level_suppresses(Some(&all), Some(&muted_server), NOW));
        // A timed mute that ran out does not count.
        let mut ran_out = setting(Server, None, true);
        ran_out.muted_until = Some(crate::store::time::format_rfc3339(NOW - 1));
        assert!(!level_suppresses(None, Some(&ran_out), NOW));
        // Through the decision.
        let mut joins = VoiceJoins::default();
        let quiet = Context {
            level_quiet: level_suppresses(None, Some(&muted_server), NOW),
            ..ctx()
        };
        assert!(step(&mut joins, &quiet, lounge(), &[], &[ana()]).is_empty());
    }

    #[test]
    fn an_explicit_mentions_level_suppresses() {
        use NotificationTargetType::{Channel, Server};
        let mentions = setting(Server, Some(NotificationLevel::Mentions), false);
        assert!(level_suppresses(None, Some(&mentions), NOW));
        let channel = setting(Channel, Some(NotificationLevel::Mentions), false);
        assert!(level_suppresses(Some(&channel), None, NOW));
        // The channel's own level wins over the server's.
        let all = setting(Channel, Some(NotificationLevel::All), false);
        assert!(!level_suppresses(Some(&all), Some(&mentions), NOW));
    }

    #[test]
    fn an_explicit_nothing_level_suppresses() {
        use NotificationTargetType::{Channel, Server};
        let nothing = setting(Channel, Some(NotificationLevel::None), false);
        assert!(level_suppresses(Some(&nothing), None, NOW));
        let server = setting(Server, Some(NotificationLevel::None), false);
        assert!(level_suppresses(None, Some(&server), NOW));
        // An inheriting channel row takes the server's.
        let inherit = setting(Channel, None, false);
        assert!(level_suppresses(Some(&inherit), Some(&server), NOW));
    }

    #[test]
    fn the_default_level_is_eligible() {
        use NotificationTargetType::{Channel, Server};
        // No rows at all: servers default to mentions, but that does not count.
        assert!(!level_suppresses(None, None, NOW));
        // Rows without a level (a mute turned off) are still the default.
        let channel = setting(Channel, None, false);
        let server = setting(Server, None, false);
        assert!(!level_suppresses(Some(&channel), Some(&server), NOW));
        let all = setting(Server, Some(NotificationLevel::All), false);
        assert!(!level_suppresses(None, Some(&all), NOW));
    }

    #[test]
    fn another_server_adds_its_name() {
        let mut joins = VoiceJoins::default();
        let elsewhere = Context {
            shown_server: Some("s_other"),
            ..ctx()
        };
        let card = shown(&step(
            &mut joins,
            &elsewhere,
            lounge(),
            &[],
            &[ana(), ben()],
        ))
        .clone();
        assert_eq!(card.server, "Ralph HQ");
        assert_eq!(
            card.accessible_name,
            "Ana and Ben joined Lounge in Ralph HQ"
        );
        assert_eq!(card.toast_body, "Lounge · Ralph HQ");
        // At Home no server is on screen.
        let mut joins = VoiceJoins::default();
        let home = Context {
            shown_server: None,
            ..ctx()
        };
        assert_eq!(
            shown(&step(&mut joins, &home, lounge(), &[], &[ana()])).server,
            "Ralph HQ"
        );
    }

    #[test]
    fn names_read_for_one_two_and_more() {
        assert_eq!(names_sentence(&["Ana"]), "Ana joined");
        assert_eq!(names_sentence(&["Ana", "Ben"]), "Ana and Ben joined");
        assert_eq!(
            names_sentence(&["Ana", "Ben", "Cy"]),
            "Ana and 2 others joined"
        );
        assert_eq!(
            names_sentence(&["Ana", "Ben", "Cy", "Dee"]),
            "Ana and 3 others joined"
        );

        let mut joins = VoiceJoins::default();
        let two = shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana(), ben()])).clone();
        assert_eq!(two.names, ["Ana", "Ben"]);
        assert_eq!(two.others, 0);
        let four = updated(&step(
            &mut joins,
            &ctx(),
            lounge(),
            &[ana(), ben()],
            &[ana(), ben(), cy(), dee()],
        ))
        .clone();
        assert_eq!(four.line1, "Ana and 3 others joined");
        assert_eq!(four.names, ["Ana"]);
        assert_eq!(four.others, 3);
        // Three faces at most, in join order.
        assert_eq!(ids(&four.faces), ["u_ana", "u_ben", "u_cy"]);
    }

    #[test]
    fn long_names_are_capped_in_plain_strings_only() {
        let mut joins = VoiceJoins::default();
        let long = person("u_long", "Bartholomew the Magnificent");
        let other = person("u_x", "xX_NightOwlSniper_Xx_2026");
        let channel = ChannelInfo {
            name: "Friday night ranked grind",
            server_name: "The Backrooms Collective",
            ..lounge()
        };
        let elsewhere = Context {
            shown_server: None,
            ..ctx()
        };
        let card = shown(&step(&mut joins, &elsewhere, channel, &[], &[long, other])).clone();
        // The card gets the whole names; the layout shortens them.
        assert_eq!(
            card.names,
            ["Bartholomew the Magnificent", "xX_NightOwlSniper_Xx_2026"]
        );
        assert_eq!(
            card.toast_title,
            "Bartholomew the Magn… and xX_NightOwlSniper_Xx… joined"
        );
        assert_eq!(
            card.accessible_name,
            "Bartholomew the Magn… and xX_NightOwlSniper_Xx… joined Friday night ranked grind in The Backrooms Collective"
        );
        assert_eq!(
            card.toast_body,
            "Friday night ranked grind · The Backrooms Collective"
        );
        assert_eq!(cap("Ana", PLAIN_NAME_MAX), "Ana");
        assert_eq!(cap(&"é".repeat(20), PLAIN_NAME_MAX), "é".repeat(20));
    }

    #[test]
    fn in_a_call_the_card_has_no_join() {
        let mut joins = VoiceJoins::default();
        let in_call = Context {
            in_call: true,
            ..ctx()
        };
        assert!(shown(&step(&mut joins, &in_call, late(), &[], &[dee()])).in_call);
    }

    #[test]
    fn a_later_join_rewrites_the_same_card() {
        let mut joins = VoiceJoins::default();
        let first = shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()])).clone();
        let later = Context {
            now_ms: NOW + 2_400,
            ..ctx()
        };
        let second = updated(&step(
            &mut joins,
            &later,
            lounge(),
            &[ana()],
            &[ana(), ben()],
        ))
        .clone();
        assert_eq!(second.id, first.id);
        assert_eq!(second.line1, "Ana and Ben joined");
        assert!(second.revision > first.revision);
        assert_eq!(joins.channels(), ["c_lounge"]);
    }

    #[test]
    fn a_leave_rewrites_the_card_or_dismisses_it() {
        let mut joins = VoiceJoins::default();
        step(&mut joins, &ctx(), lounge(), &[], &[ana(), ben()]);
        let card = updated(&step(
            &mut joins,
            &ctx(),
            lounge(),
            &[ana(), ben()],
            &[ben()],
        ))
        .clone();
        assert_eq!(card.line1, "Ben joined");
        assert_eq!(ids(&card.faces), ["u_ben"]);
        // Someone not on the card leaving changes nothing.
        let mut joins2 = VoiceJoins::default();
        step(&mut joins2, &ctx(), lounge(), &[cy()], &[cy(), ana()]);
        assert!(step(&mut joins2, &ctx(), lounge(), &[cy(), ana()], &[ana()]).is_empty());
        // Nobody left: it goes at once.
        let events = step(&mut joins, &ctx(), lounge(), &[ben()], &[]);
        assert_eq!(
            events,
            [JoinEvent::Dismiss {
                id: "voice-join:c_lounge".into(),
                channel_id: "c_lounge".into()
            }]
        );
        // Leaves rewrite even while joins are quiet (a replay).
        let mut joins = VoiceJoins::default();
        step(&mut joins, &ctx(), lounge(), &[], &[ana(), ben()]);
        let replay = Context {
            replay: true,
            ..ctx()
        };
        assert_eq!(
            updated(&step(
                &mut joins,
                &replay,
                lounge(),
                &[ana(), ben()],
                &[ana()]
            ))
            .line1,
            "Ana joined"
        );
    }

    #[test]
    fn a_third_channel_dismisses_the_oldest() {
        let mut joins = VoiceJoins::default();
        shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()]));
        shown(&step(&mut joins, &ctx(), late(), &[], &[ben()]));
        let events = step(&mut joins, &ctx(), third(), &[], &[cy()]);
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[0],
            JoinEvent::Dismiss {
                id: "voice-join:c_lounge".into(),
                channel_id: "c_lounge".into()
            }
        );
        assert!(matches!(&events[1], JoinEvent::Show(card) if card.channel_id == "c_third"));
        assert_eq!(joins.channels(), ["c_late", "c_third"]);
    }

    #[test]
    fn a_closed_card_starts_over() {
        let mut joins = VoiceJoins::default();
        shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()]));
        assert!(joins.closed("c_lounge"));
        let card = shown(&step(
            &mut joins,
            &ctx(),
            lounge(),
            &[ana()],
            &[ana(), ben()],
        ))
        .clone();
        assert_eq!(card.line1, "Ben joined");
    }

    #[test]
    fn a_burst_nobody_closed_ends() {
        let mut joins = VoiceJoins::default();
        shown(&step(&mut joins, &ctx(), lounge(), &[], &[ana()]));
        let much_later = Context {
            now_ms: NOW + BURST_MS,
            ..ctx()
        };
        let events = step(&mut joins, &much_later, lounge(), &[ana()], &[ana(), ben()]);
        assert!(matches!(&events[0], JoinEvent::Dismiss { .. }));
        assert!(matches!(&events[1], JoinEvent::Show(card) if card.line1 == "Ben joined"));
    }

    #[test]
    fn events_serialize_for_the_shell() {
        let mut joins = VoiceJoins::default();
        let events = step(&mut joins, &ctx(), lounge(), &[], &[ana()]);
        let json = serde_json::to_value(&events[0]).unwrap_or_default();
        assert_eq!(json["kind"], "show");
        assert_eq!(json["channelId"], "c_lounge");
        assert_eq!(json["faces"][0]["userId"], "u_ana");
        let dismiss = serde_json::to_value(JoinEvent::Dismiss {
            id: "voice-join:c".into(),
            channel_id: "c".into(),
        })
        .unwrap_or_default();
        assert_eq!(dismiss["kind"], "dismiss");
        assert_eq!(dismiss["channelId"], "c");
    }
}
