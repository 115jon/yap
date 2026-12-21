//! Voice channel join notifications in the store: the rosters' changes go
//! through [`crate::voice_join`], and what it decides goes to the shell as
//! [`ViewUpdate::VoiceJoin`]. The shell picks the surface (the in-app card
//! with the window in front, else the Windows toast) and says when a card
//! closed.

use serde_json::json;

use super::{Effects, VOICE_ROSTER_GRACE};
use crate::api::ApiError;
use crate::notification_levels::NotificationTargetType;
use crate::settings::describe_api_error;
use crate::store::state::State;
use crate::store::view::{absolute_url, ViewUpdate};
use crate::store::{ApiRequest, ApiResponse, Effect, Input, Occupant};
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

    /// The user flipped "Voice channel joins" (the web's `setVoiceJoinNotify`):
    /// shown at once, saved to the account, put back if the save fails. An
    /// explicit choice also settles the one-time migration for good.
    pub(super) fn set_voice_join_notify(&mut self, fx: &mut Effects, on: bool) {
        // One write at a time, the migration's included.
        if self.settings.voice_join_saving.is_some()
            || self.pending.settings.voice_join_migrate.is_some()
        {
            return;
        }
        let Some(before) = self.me().map(|me| me.voice_join_notify) else {
            return;
        };
        self.settle_voice_join_migration(fx);
        if (before != Some(false)) == on {
            return;
        }
        self.edit_me(fx, |me| me.voice_join_notify = Some(on));
        let request = ApiRequest::UpdateProfile(json!({ "voiceJoinNotify": on }));
        self.pending.settings.voice_join = self.http(fx, request);
        self.settings.voice_join_saving = Some(before);
        self.settings.voice_join_error.clear();
        self.follow_voice_join_setting(fx);
    }

    pub(super) fn on_voice_join_saved(
        &mut self,
        fx: &mut Effects,
        result: Result<ApiResponse, ApiError>,
    ) {
        let Some(before) = self.settings.voice_join_saving.take() else {
            return;
        };
        if let Err(error) = result {
            self.edit_me(fx, |me| me.voice_join_notify = before);
            self.settings.voice_join_error =
                describe_api_error(&error, "save your voice channel joins setting");
            self.follow_voice_join_setting(fx);
        }
    }

    /// The account's value arrived (`GET /api/users/me`, or another of the
    /// user's sessions through `USER_PROFILE_UPDATE`, or an edit here): the
    /// rules follow it. Absent means on. Off takes every card down. Also
    /// where a device's old local "off" is written up, once.
    pub(super) fn follow_voice_join_setting(&mut self, fx: &mut Effects) {
        let Some(me) = self.me() else {
            return;
        };
        let on = me.voice_join_notify != Some(false);
        let server_on = me.voice_join_notify.unwrap_or(true);
        let me_id = me.id.clone();
        if self.voice_joins.enabled != on {
            self.voice_joins.enabled = on;
            if !on {
                let events = self.voice_joins.clear();
                emit(fx, events);
            }
        }
        // The migration needs the account's answer, not an optimistic edit
        // of ours in flight.
        // Only a fresh account answer counts: the cached copy may be as old
        // as the last launch, and writing "off" over a newer "on" would
        // undo a choice made on another device.
        let fresh = self.session.as_ref().is_some_and(|s| s.fresh_me);
        let asked = self.voice_join_migrate.as_deref() == Some(me_id.as_str());
        if fresh
            && asked
            && self.pending.settings.voice_join_migrate.is_none()
            && self.settings.voice_join_saving.is_none()
        {
            if server_on {
                // Local off, account on (the default): the local choice
                // wins, once.
                let request = ApiRequest::UpdateProfile(json!({ "voiceJoinNotify": false }));
                self.pending.settings.voice_join_migrate = self.http(fx, request);
            } else {
                self.settle_voice_join_migration(fx);
            }
        }
    }

    /// The shell has an old local "off" for this device that the signed-in
    /// account has not had yet.
    /// `user_id` is the account the shell kept it for: anything but the
    /// signed-in one (asked before a sign-out, arriving after) is ignored.
    pub(super) fn voice_join_migrate_asked(&mut self, fx: &mut Effects, user_id: String) {
        if self.me().map(|me| me.id.as_str()) != Some(user_id.as_str()) {
            return;
        }
        self.voice_join_migrate = Some(user_id);
        self.follow_voice_join_setting(fx);
    }

    /// The migration is over (written, not needed, or overruled by an
    /// explicit choice): the shell may forget the local value.
    fn settle_voice_join_migration(&mut self, fx: &mut Effects) {
        if let Some(user_id) = self.voice_join_migrate.take() {
            fx.view(ViewUpdate::VoiceJoinSynced { user_id });
        }
    }

    /// The migration's write answered. Marked done only after it succeeded;
    /// a failure (offline) tries again at the next account load.
    pub(super) fn on_voice_join_migrated(
        &mut self,
        fx: &mut Effects,
        result: Result<ApiResponse, ApiError>,
    ) {
        if result.is_err() {
            return;
        }
        // An explicit choice made meanwhile stays; else the account now
        // holds the old local value.
        if self.voice_join_migrate.is_some() && self.settings.voice_join_saving.is_none() {
            self.edit_me(fx, |me| me.voice_join_notify = Some(false));
            self.follow_voice_join_setting(fx);
        }
        self.settle_voice_join_migration(fx);
    }

    /// Signed out: every card goes, and the announcements are forgotten.
    /// The migration was this account's: the next one is asked for again.
    pub(super) fn forget_voice_joins(&mut self, fx: &mut Effects) {
        self.voice_join_migrate = None;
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
