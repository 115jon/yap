//! Voice channel join notifications in the store: the rosters' changes go
//! through [`crate::voice_join`], and what it decides goes to the shell as
//! [`ViewUpdate::VoiceJoin`]. The shell picks the surface (the in-app card
//! with the window in front, else the Windows toast) and says when a card
//! closed.

use super::{Effects, VOICE_ROSTER_GRACE};
use crate::notification_levels::NotificationTargetType;
use crate::store::state::State;
use crate::store::view::{absolute_url, ViewUpdate};
use crate::store::{Effect, Input, Occupant};
use crate::voice_join::{level_suppresses, ChannelInfo, Context, JoinEvent, Person};

/// What a card's click asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceJoinAction {
    /// Its time ran out, Dismiss, or its toast went: nothing else happens.
    Closed,
    /// Open the channel (switching servers when needed).
    Open,
    /// Join it, as a click on it in the tree does, and open it.
    Join,
}

impl State {
    /// A gateway Ready or Resumed: the rosters it restates for a while are
    /// a replay, not joins (`areReconnectSoundsSuppressed`).
    pub(super) fn quiet_voice_joins(&mut self, fx: &mut Effects) {
        self.voice_join_quiet = true;
        self.voice_join_generation += 1;
        fx.push(Effect::Later {
            delay: VOICE_ROSTER_GRACE,
            input: Box::new(Input::VoiceJoinQuietEnd {
                generation: self.voice_join_generation,
            }),
        });
    }

    pub(super) fn end_voice_join_quiet(&mut self, generation: u64) {
        if generation == self.voice_join_generation {
            self.voice_join_quiet = false;
        }
    }

    /// One voice channel's roster changed from `prev` (user ids) to
    /// `next`. `snapshot` is a full restatement (the first, or after a
    /// reconnect): only leaves count.
    pub(super) fn voice_join_roster(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        prev: &[String],
        next: &[Occupant],
        snapshot: bool,
    ) {
        let me = self.me().map(|me| me.id.clone()).unwrap_or_default();
        let dnd = self.me().and_then(|me| me.status.as_deref()) == Some("dnd");
        let gateway_ready = self.session.as_ref().is_some_and(|s| s.gateway.ready);
        let server_id = self.server_of(channel_id).unwrap_or_default();
        let (channel_name, server_name) = self
            .channel_and_server(channel_id)
            .map(|(name, server)| (name.to_owned(), server.unwrap_or_default().to_owned()))
            .unwrap_or_default();
        let now_ms = self.clock_ms();
        let level_quiet = level_suppresses(
            self.notify.get(NotificationTargetType::Channel, channel_id),
            (!server_id.is_empty())
                .then(|| self.notify.get(NotificationTargetType::Server, &server_id))
                .flatten(),
            now_ms,
        );
        let on_screen = self.focused
            && self.window_shown
            && (self.voice_view.as_deref() == Some(channel_id)
                || self.active_channel.as_deref() == Some(channel_id));
        let blocked = crate::store::blocks::blocked_ids(&self.friends.relationships);
        let shown_server = if self.home {
            None
        } else {
            self.active_server.as_deref()
        };
        let ctx = Context {
            me: &me,
            now_ms,
            enabled: self.voice_joins.enabled,
            replay: snapshot || !gateway_ready || self.voice_join_quiet,
            dnd,
            on_screen,
            level_quiet,
            blocked: &blocked,
            in_call: self.voice.is_some(),
            shown_server,
        };
        let channel = ChannelInfo {
            id: channel_id,
            name: &channel_name,
            server_id: &server_id,
            server_name: &server_name,
        };
        let prev: Vec<&str> = prev.iter().map(String::as_str).collect();
        let next: Vec<Person> = next
            .iter()
            .map(|o| Person {
                user_id: o.user_id.clone(),
                name: o.name.clone(),
                avatar: if o.avatar_url.is_empty() {
                    String::new()
                } else {
                    absolute_url(&self.api_base, Some(&o.avatar_url))
                },
            })
            .collect();
        let events = self.voice_joins.on_roster(&ctx, channel, &prev, &next);
        emit(fx, events);
    }

    /// The "Voice channel joins" setting; off takes every card down.
    pub(super) fn set_voice_join_notify(&mut self, fx: &mut Effects, on: bool) {
        self.voice_joins.enabled = on;
        if !on {
            let events = self.voice_joins.clear();
            emit(fx, events);
        }
    }

    /// Signed out: every card goes, and the announcements are forgotten.
    pub(super) fn forget_voice_joins(&mut self, fx: &mut Effects) {
        let enabled = self.voice_joins.enabled;
        let events = self.voice_joins.clear();
        emit(fx, events);
        self.voice_joins = crate::voice_join::VoiceJoins::default();
        self.voice_joins.enabled = enabled;
    }

    /// A card's click, or the shell saying it closed.
    pub(super) fn voice_join_card(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        server_id: &str,
        action: VoiceJoinAction,
    ) {
        self.voice_joins.closed(channel_id);
        match action {
            VoiceJoinAction::Closed => {}
            VoiceJoinAction::Open => {
                self.open_channel(fx, channel_id, Some(server_id.to_owned()));
            }
            VoiceJoinAction::Join => {
                // Never out of a call: the card has no Join then.
                if self.voice.is_none() && !server_id.is_empty() {
                    self.start_voice(fx, server_id.to_owned(), channel_id.to_owned(), None, None);
                }
                self.open_channel(fx, channel_id, Some(server_id.to_owned()));
            }
        }
    }
}

fn emit(fx: &mut Effects, events: Vec<JoinEvent>) {
    for event in events {
        fx.view(ViewUpdate::VoiceJoin(Box::new(event)));
    }
}
