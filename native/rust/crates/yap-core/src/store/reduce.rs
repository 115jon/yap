//! The reducer: one arm per input, emitting effects in the order the old
//! sequential core performed them, so the UI sees the same updates.

mod admin;
mod apps;
mod backgrounds;
mod board;
mod bootstrap;
mod calls;
mod connections;
mod deletion;
mod embeds;
mod extras;
mod favorites;
mod friends;
mod games;
mod invites;
mod media;
mod notify;
mod page_events;
mod push;
mod search;
mod settings;
mod shop;
mod site;
mod social;
mod threads;
mod voice_join;
mod warm;

pub use voice_join::VoiceJoinAction;

use std::time::Duration;

use serde::Serialize;
use yap_protocol::payload::{
    ChannelRef, ServerSubscribe, StreamPreviewUpdate, VoiceChannelJoin, VoiceChannelLeave,
};
use yap_protocol::rest::{ChannelType, Message, MessagePatch, ReadState, ReplyTo, Server, User};
use yap_protocol::{Frame, GatewayOp};

use super::state::{
    pending_id, Boot, Divider, EditFlight, MarkFlight, MessageLog, NextMark, Outgoing, Pending,
    Phase, ServerChannels, Session, Standby, Startup, State, Typer, VoiceCall, VoicePrefs,
    SCROLL_BOTTOM,
};
use super::time::{is_after, parse_rfc3339, Stamp};
use super::view::{
    self, ChannelTreeRow, MessageRow, Row, RowContext, TreeKind, ViewDiff, ViewUpdate,
};
use super::view::{MeView, MemberKind, MemberRole, Seat, UnreadView, VoicePanelView, VoiceView};
use super::{
    ApiRequest, ApiResponse, CacheWrite, CallId, Command, Dispatch, Effect, GatewayEvent,
    HttpReason, Input, Occupant, Page, RequestId, SessionId, SignInEvent, SignInId, Snapshot,
    SwitchSource, VoiceCommand, VoiceTarget, VoiceUpdate,
};
use crate::api::{ApiError, Token};
use crate::command_menu::RecentTarget;
use crate::notification_levels;
use crate::shell::{self, Sound};
use crate::store::calls::{CallsCommand, RingStatus};
pub use push::SUSPEND_GRACE;
use yap_protocol::payload::VoiceChannelMember;

const SESSION_ENDED: &str = "Your session ended. Sign in again.";

/// The status line while a view shown from the cache is revalidated.
pub const REFRESHING: &str = "Refreshing…";

/// How long someone stays on the typing line after their last typing event.
pub const TYPING_TIMEOUT: Duration = Duration::from_secs(8);

/// How long a hidden window keeps its standby session before dropping it
/// (voice-standby.ts STANDBY_HIDDEN_GRACE_MS), so an alt-tab or a quick
/// trip to the tray does not churn sessions.
pub const STANDBY_HIDDEN_GRACE: Duration = Duration::from_secs(15);

/// How long after a gateway Ready or Resumed the server's roster snapshot
/// may take. Current servers always send `VOICE_CHANNEL_STATES` after
/// Ready or Resumed (empty when quiet); older ones sent it only when some
/// channel had people in it. Either way a channel not resent by then is
/// empty, and this timer is the fallback for servers that never answer.
pub const VOICE_ROSTER_GRACE: Duration = Duration::from_secs(5);

/// Mention suggestions shown at once (MentionAutocomplete.tsx).
pub const MENTION_SUGGESTIONS: usize = 5;

const EDIT_FAILED: &str =
    "Couldn't save your edit. Your message is unchanged. Try editing it again.";
/// The text of a toast reply that could not be sent follows, so it is not
/// lost with the toast (the channel is not open, so no composer to keep it).
const TOAST_REPLY_FAILED: &str =
    "Couldn't send your reply. Check your connection and try again. Your reply was:";
const DELETE_FAILED: &str = "Couldn't delete the message. Check your connection and try again.";

/// Permission bits (src/lib/permissions.ts).
const ADMINISTRATOR: i64 = 1;
const SEND_MESSAGES: i64 = 1 << 9;
const MANAGE_MESSAGES: i64 = 1 << 10;

fn is_pending(message: &Message) -> bool {
    message.id.starts_with("pending-")
}

/// Takes the text of `from`, a copy of the same message.
fn copy_text(to: &mut Message, from: &Message) {
    to.content.clone_from(&from.content);
    to.updated_at.clone_from(&from.updated_at);
    to.content_revision = from.content_revision;
}

/// Keeps the text of `known` when `message`, another copy of it, is older.
pub(super) fn keep_newer_text(message: &mut Message, known: &Message) {
    if message.content_revision.unwrap_or(0) < known.content_revision.unwrap_or(0) {
        copy_text(message, known);
    }
}

/// Takes the text of the server's update, unless `saved` is newer.
fn take_patch(saved: &mut Message, patch: &MessagePatch) {
    let Some(content) = &patch.content else {
        return;
    };
    if patch.content_revision.unwrap_or(0) >= saved.content_revision.unwrap_or(0) {
        saved.content.clone_from(content);
        saved.updated_at = patch.updated_at.clone().or(saved.updated_at.take());
        saved.content_revision = patch.content_revision.or(saved.content_revision);
    }
}

/// Applies one input and returns the effects to run, in order.
pub fn reduce(state: &mut State, input: Input) -> Vec<Effect> {
    let mut fx = Effects(Vec::new());
    match input {
        Input::User(command) => state.on_command(&mut fx, command),
        Input::UserAt { command, now_ms } => {
            state.now_ms = Some(now_ms);
            state.clock_ms = state.clock_ms.max(now_ms);
            // A timed mute that ran out by now ends before the command.
            state.notify_check_expiry(&mut fx);
            state.on_command(&mut fx, command);
            state.now_ms = None;
        }
        Input::WindowLoaded {
            channel_id,
            messages,
        } => state.on_window(&mut fx, &channel_id, messages),
        Input::TokenLoaded(token) => state.on_token(&mut fx, token),
        Input::SnapshotLoaded(snapshot) => state.on_snapshot(&mut fx, snapshot),
        Input::CatalogLoaded(stored) => state.on_catalog_loaded(&mut fx, stored),
        Input::Http { id, result } => state.on_http(&mut fx, id, result),
        Input::SignIn { attempt, event } => state.on_sign_in(&mut fx, attempt, event),
        Input::Gateway { session, event } => state.on_gateway(&mut fx, session, event),
        Input::Voice { call, update } => state.on_voice(&mut fx, call, update),
        Input::UploadProgress { id, sent } => state.on_upload_progress(&mut fx, id, sent),
        Input::Audio(event) => state.on_audio(&mut fx, event),
        Input::TypingExpired {
            user_id,
            generation,
        } => {
            let before = state.typing.len();
            state
                .typing
                .retain(|t| !(t.user_id == user_id && t.generation == generation));
            if state.typing.len() != before {
                state.emit_typing(&mut fx);
            }
        }
        Input::VoiceRosterCheck { generation } => {
            state.check_voice_rosters(&mut fx, generation);
        }
        Input::VoiceJoinQuietEnd { generation } => state.end_voice_join_quiet(generation),
        Input::StandbyHidden { generation } => {
            if generation == state.window_generation && !state.window_shown {
                state.standby_paused = true;
                state.sync_standby(&mut fx);
            }
        }
        Input::BootRetry { session } => state.on_boot_retry(&mut fx, session),
        Input::SuspendElapsed { generation } => state.on_suspend_elapsed(&mut fx, generation),
        Input::SiteRefresh { generation } => state.on_site_refresh(generation),
    }
    state.hold_edits(&mut fx);
    // A cancelled, replaced or failed request takes its changes with it.
    let p = &mut state.pending;
    p.page_events.retain(|id, _| {
        p.page.as_ref().is_some_and(|(req, _)| req == id)
            || p.prefetch.contains_key(id)
            || state.panels.pending.contains_key(id)
    });
    state.sync_activity(&mut fx);
    state.sync_settings(&mut fx);
    state.sync_admin(&mut fx);
    state.sync_panels(&mut fx);
    state.sync_search(&mut fx);
    state.sync_friends(&mut fx);
    state.sync_blocks(&mut fx);
    state.sync_invites(&mut fx);
    state.sync_apps(&mut fx);
    state.sync_deletion(&mut fx);
    state.sync_site(&mut fx);
    state.sync_connections(&mut fx);
    fx.0
}

struct Effects(Vec<Effect>);

impl Effects {
    fn push(&mut self, effect: Effect) {
        self.0.push(effect);
    }

    fn view(&mut self, update: ViewUpdate) {
        self.0.push(Effect::View(update));
    }

    fn messages(&mut self, diff: ViewDiff<MessageRow>) {
        self.view(ViewUpdate::Messages(Box::new(diff)));
    }
}

fn frame<T: Serialize>(op: GatewayOp, payload: &T) -> Option<Frame> {
    // These payloads are plain structs of strings and bools: they always encode.
    Frame::with_payload(op, payload).ok()
}

impl State {
    fn set_phase(&mut self, fx: &mut Effects, phase: Phase) {
        self.phase = phase;
        fx.view(ViewUpdate::Phase(phase));
    }

    /// A toast for the signed-in account.
    fn emit_toast(&self, fx: &mut Effects, mut toast: shell::ToastView) {
        toast.account = self.me().map(|me| me.id.clone()).unwrap_or_default();
        fx.view(ViewUpdate::Toast(Box::new(toast)));
    }

    fn set_status(&mut self, fx: &mut Effects, text: impl Into<String>) {
        self.page_status = false;
        self.status = text.into();
        fx.view(ViewUpdate::Status(self.status.clone()));
    }

    fn set_connected(&mut self, fx: &mut Effects, connected: bool) {
        self.connected = connected;
        fx.view(ViewUpdate::Connected(connected));
    }

    /// The session's link retries (the gateway's, or the launch's `me`).
    fn set_link(&mut self, fx: &mut Effects, attempt: u32, offline: bool) {
        if let Some(session) = self.session.as_mut() {
            session.gateway.attempt = attempt;
            session.gateway.offline = offline;
        }
        if self.link_shown != (attempt, offline) {
            self.link_shown = (attempt, offline);
            fx.view(ViewUpdate::Link { attempt, offline });
        }
    }

    /// The session once `me` is known (what the old core called a session).
    fn signed_in(&self) -> Option<(&Session, &User)> {
        let session = self.session.as_ref()?;
        Some((session, session.me.as_ref()?))
    }

    fn http(&mut self, fx: &mut Effects, request: ApiRequest) -> Option<RequestId> {
        self.http_for(fx, request, HttpReason::Other)
    }

    /// [`Self::http`] with the reason the `[http]` trace shows.
    fn http_for(
        &mut self,
        fx: &mut Effects,
        request: ApiRequest,
        reason: HttpReason,
    ) -> Option<RequestId> {
        let token = self.session.as_ref()?.token.clone();
        let id = RequestId(self.next_id());
        // The boot bundle answers (or will answer) some reads itself.
        if self.bundle_takes(id, &request, reason) {
            return Some(id);
        }
        fx.push(Effect::Http {
            id,
            token,
            request,
            reason,
        });
        Some(id)
    }

    /// Sends a frame if the gateway is up; dropped otherwise (it re-syncs on Ready).
    fn gateway_send(&self, fx: &mut Effects, frame: Option<Frame>) {
        let ready = self.session.as_ref().is_some_and(|s| s.gateway.ready);
        if let (true, Some(frame)) = (ready, frame) {
            fx.push(Effect::GatewaySend(frame));
        }
    }

    fn voice_join_frame(call: &VoiceCall) -> Option<Frame> {
        let join = VoiceChannelJoin {
            channel_id: call.channel_id.clone(),
            self_mute: Some(call.muted),
            started_at: None,
            move_grant: call.move_grant.clone(),
        };
        frame(GatewayOp::VoiceChannelJoin, &join)
    }

    fn voice_leave_frame(channel_id: &str) -> Option<Frame> {
        let leave = VoiceChannelLeave {
            channel_id: Some(channel_id.to_owned()),
        };
        frame(GatewayOp::VoiceChannelLeave, &leave)
    }

    fn channel_frame(op: GatewayOp, channel_id: &str) -> Option<Frame> {
        let channel = ChannelRef {
            channel_id: channel_id.to_owned(),
        };
        frame(op, &channel)
    }

    // View projection

    fn row_context(&self) -> RowContext<'_> {
        let me = self.me();
        RowContext {
            api_base: &self.api_base,
            me_id: me.map_or("", |me| me.id.as_str()),
            me_username: me.map_or("", |me| me.username.as_str()),
            offset: self.local_offset,
            outbox: &self.outbox,
            divider: self.divider.as_ref().map(|d| d.message_id.as_str()),
            names: &self.names,
            hydrations: &self.hydrations,
            // A DM has no server roles to colour its names with (the open
            // server stays set behind Home).
            members: self
                .active_server
                .as_ref()
                .filter(|_| !self.home)
                .and_then(|server| self.members.get(server))
                .map_or(&[], Vec::as_slice),
            dm_recipient: self.active_dm().map(|dm| &dm.recipient),
            relationships: &self.friends.relationships,
        }
    }

    /// Runs `change`, then emits updates for the rows at `indices` that it
    /// changed (a flag the row reads from the state, not the message).
    fn touch_rows(&mut self, fx: &mut Effects, indices: &[usize], change: impl FnOnce(&mut Self)) {
        let before: Vec<(usize, Option<MessageRow>)> = indices
            .iter()
            .map(|&i| (i, self.message_row_at(i)))
            .collect();
        change(self);
        for (at, old) in before {
            if let (Some(old), Some(row)) = (old, self.message_row_at(at)) {
                let roles = old.changed(&row);
                if !roles.is_empty() {
                    fx.messages(ViewDiff::Update { at, row, roles });
                }
            }
        }
    }

    fn position_of(&self, id: &str) -> Option<usize> {
        self.messages.as_ref()?.position(id)
    }

    /// Removes a row from the open channel (the one below may regroup).
    fn remove_row(&mut self, fx: &mut Effects, id: &str) -> Option<Message> {
        let message = self.hide_row(fx, id)?;
        self.bump_reply_count(fx, message.reply_to_id.as_deref(), -1);
        Some(message)
    }

    // A row beyond a gap still exists. Keep its parent's reply count.
    fn hide_row(&mut self, fx: &mut Effects, id: &str) -> Option<Message> {
        let at = self.position_of(id)?;
        let below = self.message_row_at(at + 1);
        let (_, message) = self.messages.as_mut()?.remove(id)?;
        fx.messages(ViewDiff::Remove { at, count: 1 });
        self.emit_message_changes(fx, at, [below, None]);
        Some(message)
    }

    /// Puts a message back into the open channel by time.
    fn insert_row_sorted(&mut self, fx: &mut Effects, message: Message) {
        let Some(log) = self.messages.as_ref() else {
            return;
        };
        if log.channel_id != message.channel_id || log.get(&message.id).is_some() {
            return;
        }
        let at = log
            .iter()
            .position(|m| m.created_at > message.created_at)
            .unwrap_or(log.len());
        // The row at `at` moves down one and may regroup under the new one.
        let shifted = self.message_row_at(at);
        let parent = message.reply_to_id.clone();
        if let Some(log) = self.messages.as_mut() {
            log.insert_sorted(message);
        }
        if let Some(row) = self.message_row_at(at) {
            fx.messages(ViewDiff::Insert {
                at,
                rows: vec![row],
            });
        }
        self.emit_message_changes(fx, at, [None, shifted]);
        self.bump_reply_count(fx, parent.as_deref(), 1);
    }

    /// The open channel's row at `index`, grouped against the one above.
    fn message_row_at(&self, index: usize) -> Option<MessageRow> {
        let log = self.messages.as_ref()?;
        let message = log.at(index)?;
        let previous = index.checked_sub(1).and_then(|i| log.at(i));
        Some(view::message_row(message, previous, &self.row_context()))
    }

    fn message_rows(&self) -> Vec<MessageRow> {
        let Some(log) = &self.messages else {
            return Vec::new();
        };
        let ctx = self.row_context();
        let mut previous = None;
        log.iter()
            .map(|message| {
                let row = view::message_row(message, previous, &ctx);
                previous = Some(message);
                row
            })
            .collect()
    }

    /// Emits updates for rows `at` and `at + 1` that differ from `before`
    /// (a change at `at` can regroup the row below it).
    fn emit_message_changes(&self, fx: &mut Effects, at: usize, before: [Option<MessageRow>; 2]) {
        for (offset, old) in before.into_iter().enumerate() {
            let index = at + offset;
            if let (Some(old), Some(row)) = (old, self.message_row_at(index)) {
                let roles = old.changed(&row);
                if !roles.is_empty() {
                    fx.messages(ViewDiff::Update {
                        at: index,
                        row,
                        roles,
                    });
                }
            }
        }
    }

    fn sync_servers(&mut self, fx: &mut Effects) {
        let here = self.voice.as_ref().map(|v| v.server_id.as_str());
        let rows = view::server_rows(
            &self.servers,
            &self.api_base,
            |id| {
                (
                    self.server_unread(id),
                    self.server_mentions(id),
                    self.server_notify_muted(id),
                )
            },
            |id| self.server_voice(id, here == Some(id)),
        );
        for diff in view::ordered_diff(&self.view.servers, &rows) {
            fx.view(ViewUpdate::Servers(diff));
        }
        self.view.servers = rows;
    }

    /// The server's voice channels with people in them, in position order.
    fn server_voice(&self, server_id: &str, here: bool) -> view::ServerVoice {
        let Some(list) = self.channels.get(server_id) else {
            return view::ServerVoice::default();
        };
        let mut active: Vec<_> = list
            .channels
            .iter()
            .filter(|c| c.channel_type == ChannelType::Voice)
            .filter_map(|c| {
                let occupants = self.voice_channels.get(&c.id)?;
                (!occupants.is_empty()).then(|| {
                    let names = occupants.iter().map(|o| o.name.clone()).collect();
                    (c.position, (c.name.clone(), names))
                })
            })
            .collect();
        active.sort_by_key(|(position, _)| *position);
        view::ServerVoice {
            channels: active.into_iter().map(|(_, channel)| channel).collect(),
            here,
        }
    }

    /// Who is in a voice channel, as the tree and the voice view show it.
    fn seats(&self, channel_id: &str) -> Vec<Seat> {
        let me = self.me().map_or("", |me| me.id.as_str());
        view::seats(
            channel_id,
            &self.voice_channels,
            self.voice.as_ref(),
            me,
            &self.api_base,
        )
    }

    /// What the store holds about a user for a voice seat before the
    /// gateway lists them: their name and avatar as sent (no crop: the
    /// gateway echo is drawn without one, and the string must not change).
    fn voice_identity(&self, id: &str) -> Option<(String, String)> {
        if id.is_empty() {
            return None;
        }
        let user = self
            .known_user(id)
            .or_else(|| self.profile_cache.get(id).map(|entry| &entry.user))
            .or_else(|| self.friends.get(id).map(|r| &r.user))?;
        Some((
            user.label().to_owned(),
            user.avatar_url.clone().unwrap_or_default(),
        ))
    }

    /// Looks up who the call's members are in the store, for the seats the
    /// gateway has not listed: when the roster changes, never per redraw.
    /// `again` drops what was found first, for when the member lists changed.
    fn refresh_voice_identities(&mut self, again: bool) {
        let me = self.me().map(|me| me.id.clone()).unwrap_or_default();
        let Some(call) = self.voice.as_ref() else {
            return;
        };
        let keys: Vec<String> = call
            .roster
            .iter()
            .filter(|m| m.me || !m.user_id.is_empty())
            .map(|m| view::call_seat_key(m, &me))
            .collect();
        let found: Vec<_> = keys
            .iter()
            .filter(|key| again || !call.identities.contains_key(*key))
            .map(|key| (key.clone(), self.voice_identity(key)))
            .collect();
        if let Some(call) = self.voice.as_mut() {
            if again {
                call.identities.clear();
            }
            call.identities.retain(|key, _| keys.contains(key));
            call.identities.extend(found);
        }
    }

    /// Gives the occupants listed before their member list loaded the picture
    /// that list holds. Whether any was found.
    fn resolve_pending_avatars(&mut self) -> bool {
        let mut found = Vec::new();
        for (channel, list) in &self.voice_channels {
            for (at, o) in list.iter().enumerate().filter(|(_, o)| o.avatar_pending) {
                if let Some((_, avatar)) = self.voice_identity(&o.user_id) {
                    found.push((channel.clone(), at, avatar));
                }
            }
        }
        let any = !found.is_empty();
        for (channel, at, avatar) in found {
            if let Some(o) = self
                .voice_channels
                .get_mut(&channel)
                .and_then(|l| l.get_mut(at))
            {
                o.avatar_url = avatar;
                o.avatar_pending = false;
            }
        }
        any
    }

    fn tree_rows(&self) -> Vec<ChannelTreeRow> {
        let list = self
            .tree_server
            .as_ref()
            .and_then(|id| self.channels.get(id));
        let mut rows = view::tree_rows(
            list,
            |id| self.seats(id),
            |id| {
                let muted = self
                    .notify_effective_in(self.tree_server.as_deref(), id)
                    .muted;
                (
                    self.is_unread(id) && !muted,
                    self.channel_mentions(id),
                    muted,
                )
            },
            self.tree_manage_all(),
        );
        self.add_voice_status(&mut rows);
        self.fold_rows(&mut rows);
        self.style_member_rows(&mut rows);
        rows
    }

    /// The people under voice channels wear their display-name style
    /// (ChannelSidebar.tsx `resolvedDisplayNameStyle`): from whoever we know
    /// them as (us, a server's members, a DM), else a relationship.
    fn style_member_rows(&self, rows: &mut [ChannelTreeRow]) {
        for row in rows.iter_mut().filter(|r| r.kind == TreeKind::Member) {
            let Some((_, user_id)) = row.id.split_once('/') else {
                continue;
            };
            let style = self
                .known_user(user_id)
                .and_then(|u| u.display_name_style.as_ref())
                .or_else(|| {
                    self.friends
                        .get(user_id)
                        .and_then(|r| r.user.display_name_style.as_ref())
                });
            row.name_style = view::name_style(style);
        }
    }

    /// Marks each row under a collapsed category, and the label itself.
    fn fold_rows(&self, rows: &mut [ChannelTreeRow]) {
        let mut folded = false;
        for row in rows {
            if row.kind == TreeKind::Label {
                folded = self.collapsed.contains(&row.id);
            }
            row.folded = folded;
        }
    }

    /// Collapses a category, or expands it; kept for the next launch.
    fn toggle_category(&mut self, fx: &mut Effects, id: &str) {
        if id.is_empty() || self.signed_in().is_none() {
            return;
        }
        if !self.collapsed.remove(id) {
            self.collapsed.insert(id.to_owned());
        }
        self.sync_tree(fx);
        let ids = self.collapsed.iter().cloned().collect();
        self.persist(fx, CacheWrite::Collapsed(ids));
    }

    /// The channel menu's Mark as read: the channel up to its newest
    /// message; the open one also drops its divider.
    fn mark_channel_read(&mut self, fx: &mut Effects, channel_id: &str) {
        if channel_id.is_empty() || self.signed_in().is_none() {
            return;
        }
        if self.active_channel.as_deref() == Some(channel_id) {
            self.release_read_hold();
            self.mark_read(fx, channel_id, None);
            self.read_seen_mentions(fx, true);
            self.set_divider(fx, None);
            return;
        }
        self.mark_read(fx, channel_id, None);
    }

    /// ChannelSidebar.tsx: the status shows under a voice channel while
    /// anyone is in it, after its people (on the last one's row, or the
    /// channel's when nobody is listed); we may change it once our voice
    /// session is up there. The channel row also carries how many are in
    /// the call and when it started, for "2 · 0:47".
    fn add_voice_status(&self, rows: &mut [ChannelTreeRow]) {
        for i in 0..rows.len() {
            if !rows[i].voice || rows[i].kind != TreeKind::Channel {
                continue;
            }
            let id = rows[i].id.clone();
            let mut end = i;
            while end + 1 < rows.len() && rows[end + 1].kind == TreeKind::Member {
                end += 1;
            }
            rows[i].occupants = i64::try_from(end - i).unwrap_or(i64::MAX);
            rows[i].started_at = if end > i {
                self.voice_started_at.get(&id).copied().unwrap_or_default()
            } else {
                0
            };
            rows[end].status_here = true;
            rows[end].status_channel = rows[i].name.clone();
            self.fill_voice_status(&id, &mut rows[end]);
            if end != i {
                let (status, media, editable) = (
                    rows[end].status.clone(),
                    rows[end].status_media.clone(),
                    rows[end].status_editable,
                );
                rows[i].status = status;
                rows[i].status_media = media;
                rows[i].status_editable = editable;
            }
        }
    }

    fn fill_voice_status(&self, channel_id: &str, row: &mut ChannelTreeRow) {
        let (status, media, editable) = self.voice_status_shown(channel_id);
        row.status = status;
        row.status_media = media;
        row.status_editable = editable;
    }

    /// A voice channel's status as the tree shows it: its text, its picture
    /// (`<url>#<type>;<w>x<h>`), and whether we may change it.
    pub(super) fn voice_status_shown(&self, channel_id: &str) -> (String, String, bool) {
        let connected = self
            .voice
            .as_ref()
            .filter(|_| !self.apps.participant_id.is_empty())
            .map(|call| call.channel_id.as_str());
        let editable = connected == Some(channel_id);
        let occupied = editable
            || self
                .voice_channels
                .get(channel_id)
                .is_some_and(|people| !people.is_empty());
        let status = self
            .find_channel(channel_id)
            .and_then(|c| c.voice_status.as_ref())
            .filter(|_| occupied);
        let text = status
            .and_then(|s| s.text.as_deref())
            .map(str::trim)
            .unwrap_or_default()
            .to_owned();
        let media = status
            .and_then(|s| s.media.as_ref())
            .map(|m| {
                // The URL, then `#<type>;<w>x<h>` (VoiceChannelMediaDisplay
                // sizes the picture at its preview's aspect and plays a clip
                // only while hovered); the sidebar strips the fragment.
                let url = view::absolute_url(
                    &self.api_base,
                    Some(&crate::store::extras::status_media_url(m)),
                );
                let (w, h) = crate::store::extras::status_media_size(m);
                let kind = m
                    .get("preview_content_type")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default();
                if url.is_empty() {
                    url
                } else {
                    format!("{url}#{kind};{w}x{h}")
                }
            })
            .unwrap_or_default();
        (text, media, editable)
    }

    /// Read marks, newest messages or notifications changed.
    fn sync_badges(&mut self, fx: &mut Effects) {
        self.sync_servers(fx);
        self.sync_tree(fx);
        self.sync_dms(fx);
        self.sync_tray_badge(fx);
        self.sync_extras(fx);
    }

    /// The tray badge (desktop-notifications.ts): unread notifications,
    /// else a dot while any DM or server channel has unread messages.
    fn sync_tray_badge(&mut self, fx: &mut Effects) {
        let notifications = self.notifications.iter().filter(|n| !n.is_read).count();
        let any_unread = self
            .last_message_at
            .keys()
            .any(|id| self.has_unread(id) && !self.channel_notify_muted(id));
        let badge = shell::badge(notifications, any_unread);
        if badge != self.view.badge {
            self.view.badge = badge.clone();
            fx.view(ViewUpdate::Badge(badge));
        }
    }

    /// A server channel's name and its server's name, from any loaded tree.
    fn channel_and_server(&self, id: &str) -> Option<(&str, Option<&str>)> {
        self.channels.iter().find_map(|(server_id, list)| {
            let channel = list.get(id)?;
            let server = self
                .servers
                .iter()
                .find(|s| s.id == *server_id)
                .map(|s| s.name.as_str());
            Some((channel.name.as_str(), server))
        })
    }

    /// The server whose tree holds a channel.
    fn server_of(&self, channel_id: &str) -> Option<String> {
        self.channels
            .iter()
            .find(|(_, list)| list.get(channel_id).is_some())
            .map(|(server_id, _)| server_id.clone())
    }

    /// A toast click: the DM, or the channel in its server (switching
    /// servers first when it is another one).
    fn open_channel(&mut self, fx: &mut Effects, id: &str, hint: Option<String>) {
        if self.signed_in().is_none() || id.is_empty() {
            return;
        }
        if self.dm(id).is_some() {
            return self.select_dm(fx, id);
        }
        let hint = hint
            .filter(|s| !s.is_empty())
            .filter(|s| self.servers.iter().any(|known| known.id == *s));
        match self.server_of(id).or(hint) {
            Some(server)
                if !self.home && self.active_server.as_deref() == Some(server.as_str()) =>
            {
                self.select_channel(fx, id);
            }
            Some(server) => {
                self.wanted_channel = Some(id.to_owned());
                self.select_server(fx, server);
            }
            // Neither a known DM nor a loaded server's channel: a DM the
            // list does not have yet (a launch from a notification shows
            // the cached view first). It opens when the list answers.
            None => {
                self.wanted_dm = Some(id.to_owned());
                if self.pending.dms.is_none() {
                    self.pending.dms = self.http(fx, ApiRequest::Dms);
                }
            }
        }
    }

    /// The voice channel the roster model shows: the open voice view, else
    /// the call's channel.
    fn roster_channel(&self) -> Option<&str> {
        // A meeting room covers the shell: its people, whatever is open.
        let room = self.voice.as_ref().filter(|c| c.room.is_some());
        room.map(|c| c.channel_id.as_str())
            .or(self.voice_view.as_deref())
            .or(self.voice.as_ref().map(|c| c.channel_id.as_str()))
    }

    /// A newly loaded tree (another server, or a refetch): one reset.
    fn reset_tree(&mut self, fx: &mut Effects) {
        let rows = self.tree_rows();
        fx.view(ViewUpdate::Channels(ViewDiff::Reset(rows.clone())));
        self.view.tree = rows;
        // The call page shows its channel's status from the calls view.
        self.sync_calls(fx);
    }

    /// The same tree with the call's members changed: row diffs only.
    fn sync_tree(&mut self, fx: &mut Effects) {
        let rows = self.tree_rows();
        for diff in view::ordered_diff(&self.view.tree, &rows) {
            fx.view(ViewUpdate::Channels(diff));
        }
        self.view.tree = rows;
        // The call page shows its channel's status from the calls view.
        self.sync_calls(fx);
    }

    fn sync_roster(&mut self, fx: &mut Effects) {
        let seats = self
            .roster_channel()
            .map(|id| self.seats(id))
            .unwrap_or_default();
        let rows = view::roster_rows(&seats);
        for diff in view::ordered_diff(&self.view.roster, &rows) {
            fx.view(ViewUpdate::Roster(diff));
        }
        self.view.roster = rows;
        let tiles = self
            .voice
            .as_ref()
            .map(|call| view::tile_rows(&self.seats(&call.channel_id), call))
            .unwrap_or_default()
            .into_iter()
            .map(|mut tile| {
                if tile.kind == "person" {
                    tile.deco = self
                        .known_user(&tile.member_id)
                        .map(|u| crate::collectibles::decoration_url(u.avatar_display.as_ref()))
                        .unwrap_or_default();
                } else if tile.me || tile.watching {
                    tile.watchers = self.watchers_json(&tile.member_id);
                }
                tile
            })
            .collect::<Vec<_>>();
        for diff in view::ordered_diff(&self.view.tiles, &tiles) {
            fx.view(ViewUpdate::Tiles(diff));
        }
        self.view.tiles = tiles;
    }

    /// Their share's tile goes and, if the room still says they share,
    /// comes back: a view lets go of what it had on stage with the tile.
    fn share_ended(&mut self, fx: &mut Effects, call: CallId, participant_id: &str) {
        let Some(current) = self.voice.as_ref().filter(|v| v.id == call) else {
            return;
        };
        let Some(user) = current
            .roster
            .iter()
            .find(|m| m.id == participant_id)
            .map(|m| m.user_id.clone())
        else {
            return;
        };
        if self.awaited_share.as_ref().is_some_and(|(_, u)| *u == user) {
            self.awaited_share = None;
            self.emit_voice(fx);
        }
        let id = format!("screen:{user}");
        let without: Vec<_> = self
            .view
            .tiles
            .iter()
            .filter(|t| t.id != id)
            .cloned()
            .collect();
        for diff in view::ordered_diff(&self.view.tiles, &without) {
            fx.view(ViewUpdate::Tiles(diff));
        }
        self.view.tiles = without;
        self.sync_roster(fx);
    }

    /// The people watching a share (stream-watchers.ts
    /// `buildStreamWatcherIdentities`): the call's names, "You" for us.
    fn watchers_json(&self, streamer: &str) -> String {
        let Some(viewers) = self.apps.watchers.get(streamer) else {
            return String::new();
        };
        let me = self.me().map(|me| me.id.clone()).unwrap_or_default();
        let seats = self
            .voice
            .as_ref()
            .map(|call| self.seats(&call.channel_id))
            .unwrap_or_default();
        let people: Vec<serde_json::Value> = viewers
            .iter()
            .map(|id| {
                let seat = seats.iter().find(|s| &s.key == id);
                let name = if *id == me {
                    "You".to_owned()
                } else {
                    seat.map(|s| s.name.clone())
                        .or_else(|| self.known_user(id).map(|u| u.label().to_owned()))
                        .unwrap_or_else(|| "Someone".to_owned())
                };
                serde_json::json!({
                    "userId": id,
                    "initials": view::initials(&name),
                    "name": name,
                    "avatar": seat.map(|s| s.avatar.clone()).unwrap_or_default(),
                })
            })
            .collect();
        serde_json::Value::Array(people).to_string()
    }

    /// The open voice view's scalars (its count follows the roster).
    fn emit_voice_panel(&mut self, fx: &mut Effects) {
        let panel = match self.voice_view.as_deref() {
            Some(id) => VoicePanelView {
                id: id.to_owned(),
                name: self
                    .find_channel(id)
                    .map(|c| c.name.clone())
                    .unwrap_or_default(),
                count: i64::try_from(self.seats(id).len()).unwrap_or(i64::MAX),
                chat: self.voice_chat,
            },
            None => VoicePanelView::default(),
        };
        fx.view(ViewUpdate::VoicePanel(panel));
    }

    /// The call's scalars, the roster, and the voice channels in the tree.
    fn emit_voice(&mut self, fx: &mut Effects) {
        let prefs = self.voice_prefs;
        let voice = match &self.voice {
            Some(call) => VoiceView {
                channel_id: call.channel_id.clone(),
                channel_name: self
                    .find_channel(&call.channel_id)
                    .map(|c| c.name.clone())
                    .or_else(|| {
                        self.dm(&call.channel_id)
                            .map(|dm| dm.recipient.label().to_owned())
                    })
                    .or_else(|| call.room.clone())
                    .unwrap_or_default(),
                live: call.status == "Connected",
                status: call.status.clone(),
                muted: call.muted,
                deafened: call.deafened,
                speaking: call.roster.iter().any(|m| m.me && m.speaking),
                error: String::new(),
                awaited_share: self.awaited_user(),
                camera_wanted: call.camera_wanted,
                camera: call.camera,
                camera_error: call.camera_error.clone(),
                share_pending: call.share.is_none() && call.share_wanted.is_some(),
                share: call.share.clone().unwrap_or_default(),
                sharing: call.share.is_some(),
                share_error: call.share_error.clone(),
                spatial: call.spatial.clone(),
                room: call.room.clone().unwrap_or_default(),
            },
            None => VoiceView {
                muted: prefs.muted,
                deafened: prefs.deafened,
                error: self.voice_error.clone(),
                awaited_share: self.awaited_user(),
                ..VoiceView::default()
            },
        };
        fx.view(ViewUpdate::Voice(voice));
        if self.voice_view.is_some() {
            self.emit_voice_panel(fx);
        }
        self.sync_roster(fx);
        self.sync_tree(fx);
        self.sync_member_call(fx);
    }

    /// The call changed (who is in it, who speaks, mute): only the member
    /// rows whose LED or in-call mark changed are updated. Neither moves a
    /// row, so the list is not rebuilt, and a speaking change of someone the
    /// panel does not show emits nothing.
    fn sync_member_call(&mut self, fx: &mut Effects) {
        let seats = self
            .call_channel()
            .map(|id| self.seats(id))
            .unwrap_or_default();
        for (at, row) in self.view.members.iter_mut().enumerate() {
            if row.kind != MemberKind::Member {
                continue;
            }
            let seat = seats.iter().find(|s| s.key == row.user_id);
            let in_call = seat.is_some();
            let speaking = seat.is_some_and(|s| s.speaking && !s.muted);
            let mut roles = Vec::new();
            if row.in_call != in_call {
                row.in_call = in_call;
                roles.push(MemberRole::InCall);
            }
            if row.speaking != speaking {
                row.speaking = speaking;
                roles.push(MemberRole::Speaking);
            }
            if !roles.is_empty() {
                fx.view(ViewUpdate::Members(ViewDiff::Update {
                    at,
                    row: row.clone(),
                    roles,
                }));
            }
        }
    }

    /// Opens a voice channel's view (its landing; the call once joined).
    /// Selecting it closes its text chat (`SET_VOICE_TEXT` false); a jump
    /// into it opens the chat after.
    fn open_voice_panel(&mut self, fx: &mut Effects, id: &str) {
        self.voice_view = Some(id.to_owned());
        self.voice_chat = false;
        self.emit_voice_panel(fx);
        self.sync_roster(fx);
        self.sync_standby(fx);
        // What reads as unread follows the channel on screen.
        self.sync_badges(fx);
    }

    fn close_voice_panel(&mut self, fx: &mut Effects) {
        self.voice_chat = false;
        if self.voice_view.take().is_some() {
            fx.view(ViewUpdate::VoicePanel(VoicePanelView::default()));
            self.sync_roster(fx);
            self.sync_badges(fx);
        }
        self.sync_standby(fx);
    }

    /// The voice channel's text chat beside its view (ChatPageClient.tsx
    /// "Voice chat" SidePanel): the channel's messages open as the active
    /// channel; hiding them keeps them loaded for the next open.
    fn show_voice_chat(&mut self, fx: &mut Effects, show: bool) {
        let Some(id) = self.voice_view.clone() else {
            return;
        };
        self.voice_chat = show;
        if show && self.active_channel.as_deref() != Some(id.as_str()) {
            let name = self
                .find_channel(&id)
                .map(|c| c.name.clone())
                .unwrap_or_default();
            self.open_messages(fx, &id, name, false);
        }
        self.emit_voice_panel(fx);
        self.on_seen(fx, false);
    }

    /// Where the open channel is left: its top message, or the end.
    fn set_scroll_position(&mut self, fx: &mut Effects, channel_id: &str, at: &str) {
        if channel_id.is_empty()
            || at.is_empty()
            || self.scroll_positions.get(channel_id).map(String::as_str) == Some(at)
        {
            return;
        }
        self.scroll_positions
            .insert(channel_id.to_owned(), at.to_owned());
        self.persist(
            fx,
            CacheWrite::Scroll {
                channel_id: channel_id.to_owned(),
                message_id: at.to_owned(),
            },
        );
    }

    /// The list reports its top message while scrolled up. A jump's
    /// window keeps the jump's position (`lockPosition`).
    fn scroll_at(&mut self, fx: &mut Effects, message_id: &str) {
        let Some(channel) = self.active_channel.clone() else {
            return;
        };
        self.panels.jump.top = Some(message_id.to_owned());
        if self.at_bottom
            || self.restoring()
            || !self.chat_on_screen()
            || (self.detached() && self.jump_anchors.contains(&channel))
            || self
                .messages
                .as_ref()
                .is_none_or(|l| l.channel_id != channel)
        {
            return;
        }
        self.set_scroll_position(fx, &channel, message_id);
    }

    /// Holds a standby for the open voice landing while someone else is in
    /// that channel and we are in no call (voice-standby.ts: a join only has
    /// to swap the mic in); drops it otherwise.
    fn sync_standby(&mut self, fx: &mut Effects) {
        let me = self.me().map(|me| me.id.clone()).unwrap_or_default();
        let wanted = self
            .voice_view
            .clone()
            .filter(|_| {
                self.standby_enabled && !self.standby_paused && self.voice.is_none() && !self.home
            })
            .filter(|id| {
                self.voice_channels
                    .get(id)
                    .is_some_and(|list| list.iter().any(|o| o.user_id != me))
            })
            .zip(self.active_server.clone());
        let held = self
            .standby
            .as_ref()
            .map(|s| (s.channel_id.clone(), s.server_id.clone()));
        if wanted == held {
            return;
        }
        if let Some(standby) = self.standby.take() {
            fx.push(Effect::Voice {
                call: standby.id,
                command: VoiceCommand::Leave,
            });
        }
        let (Some((channel_id, server_id)), Some((session, me))) = (wanted, self.signed_in())
        else {
            return;
        };
        let target = VoiceTarget {
            server_id: server_id.clone(),
            me_id: me.id.clone(),
            channel_id: channel_id.clone(),
            me_name: me.label().to_owned(),
            me_username: me.username.clone(),
            standby: true,
            ..VoiceTarget::default()
        };
        let token = session.token.clone();
        let call = CallId(self.next_id());
        fx.push(Effect::VoiceStart {
            call,
            token,
            target,
        });
        self.standby = Some(Standby {
            id: call,
            server_id,
            channel_id,
        });
    }

    /// The window went on or off screen. Hidden, the standby goes after
    /// [`STANDBY_HIDDEN_GRACE`]; shown, it comes back at once.
    fn set_window_shown(&mut self, fx: &mut Effects, shown: bool) {
        if shown == self.window_shown {
            return;
        }
        self.window_shown = shown;
        self.window_generation += 1;
        if shown {
            self.site_on_screen();
            self.standby_paused = false;
            self.sync_standby(fx);
        } else {
            fx.push(Effect::Later {
                delay: STANDBY_HIDDEN_GRACE,
                input: Box::new(Input::StandbyHidden {
                    generation: self.window_generation,
                }),
            });
        }
    }

    /// A fresh or resumed gateway session: the server resends the roster
    /// snapshot (older servers skipped it when every channel was empty, so
    /// whoever left while we were away stayed listed). A check after
    /// [`VOICE_ROSTER_GRACE`] drops what it has not confirmed, which also
    /// covers those older servers.
    fn expect_voice_rosters(&mut self, fx: &mut Effects) {
        self.voice_roster_check += 1;
        self.voice_confirmed.clear();
        if self.awaited_share.take().is_some() {
            self.emit_voice(fx);
        }
        if self.voice_channels.is_empty() {
            return;
        }
        fx.push(Effect::Later {
            delay: VOICE_ROSTER_GRACE,
            input: Box::new(Input::VoiceRosterCheck {
                generation: self.voice_roster_check,
            }),
        });
    }

    fn check_voice_rosters(&mut self, fx: &mut Effects, generation: u64) {
        if generation != self.voice_roster_check {
            return;
        }
        let confirmed = std::mem::take(&mut self.voice_confirmed);
        let before = self.voice_channels.len();
        self.voice_channels.retain(|id, _| confirmed.contains(id));
        self.voice_started_at.retain(|id, _| confirmed.contains(id));
        if self.voice_channels.len() != before {
            self.sync_voice_channels(fx);
            self.sync_standby(fx);
            self.sync_calls(fx);
        }
    }

    /// Who is in a voice channel now, by user id.
    fn occupant_ids(&self, channel_id: &str) -> Vec<String> {
        self.voice_channels
            .get(channel_id)
            .into_iter()
            .flatten()
            .map(|o| o.user_id.clone())
            .collect()
    }

    /// A gateway roster for one voice channel, profiles kept from the last
    /// full member with the same user (deltas leave them out).
    fn occupants_from(&self, channel_id: &str, members: Vec<VoiceChannelMember>) -> Vec<Occupant> {
        let previous = self.voice_channels.get(channel_id);
        members
            .into_iter()
            .map(|m| {
                let known = previous.and_then(|list| list.iter().find(|o| o.user_id == m.user_id));
                // A picture the gateway sent wins. `null` is a removed one or
                // a room that does not know them yet, so the store decides:
                // it hears of a removal (USER_PROFILE_UPDATE) itself.
                let looked_up = || {
                    known
                        .is_none()
                        .then(|| self.voice_identity(&m.user_id))
                        .flatten()
                };
                let (avatar_url, avatar_pending) = match m.avatar_url {
                    Some(Some(sent)) => (sent, false),
                    sent => match known {
                        // A delta that leaves the picture out keeps it.
                        Some(o) if sent.is_none() && !o.avatar_pending => {
                            (o.avatar_url.clone(), false)
                        }
                        // Not known yet, or still waiting: the store may
                        // hold them now, else the member list will.
                        _ => match self.voice_identity(&m.user_id) {
                            Some((_, avatar)) => (avatar, false),
                            None => (String::new(), true),
                        },
                    },
                };
                let name = [&m.display_name, &m.name, &m.username]
                    .into_iter()
                    .flatten()
                    .find(|n| !n.is_empty())
                    .cloned()
                    .or_else(|| known.map(|o| o.name.clone()))
                    .or_else(|| looked_up().map(|(name, _)| name).filter(|n| !n.is_empty()))
                    .unwrap_or_else(|| "Someone".to_owned());
                Occupant {
                    avatar_url,
                    avatar_pending,
                    name,
                    muted: m.self_mute.unwrap_or(false),
                    deafened: m.self_deaf.unwrap_or(false),
                    video: m.self_video.unwrap_or(false),
                    stream: m.self_stream.unwrap_or(false),
                    stream_preview: m
                        .stream_preview_url
                        .filter(|url| view::is_still_url(url))
                        .unwrap_or_default(),
                    reconnecting: m.connection_state.as_deref() == Some("reconnecting")
                        || m.connected == Some(false),
                    user_id: m.user_id,
                }
            })
            .collect()
    }

    /// A click is for the share that is up when it is made.
    fn await_share(&mut self, fx: &mut Effects, channel_id: String, user_id: String) {
        let up = self.shares_in(&channel_id, &user_id);
        self.awaited_share = up.then_some((channel_id, user_id));
        self.emit_voice(fx);
    }

    fn shares_in(&self, channel_id: &str, user_id: &str) -> bool {
        self.voice_channels
            .get(channel_id)
            .is_some_and(|list| list.iter().any(|o| o.user_id == user_id && o.stream))
    }

    fn awaited_user(&self) -> String {
        self.awaited_share
            .as_ref()
            .map(|(_, user)| user.clone())
            .unwrap_or_default()
    }

    /// The voice channels changed: the tree, the roster and the open view.
    fn sync_voice_channels(&mut self, fx: &mut Effects) {
        if let Some((channel_id, user_id)) = &self.awaited_share {
            if !self.shares_in(channel_id, user_id) {
                self.awaited_share = None;
                self.emit_voice(fx);
            }
        }
        if self.voice_view.is_some() {
            self.emit_voice_panel(fx);
        }
        self.sync_roster(fx);
        self.sync_tree(fx);
        self.sync_members(fx);
        self.sync_servers(fx);
    }

    fn active_server_name(&self) -> String {
        let id = self.active_server.as_deref();
        self.servers
            .iter()
            .find(|s| Some(s.id.as_str()) == id)
            .map(|s| s.name.clone())
            .unwrap_or_default()
    }

    fn emit_typing(&mut self, fx: &mut Effects) {
        let names: Vec<&str> = self.typing.iter().map(|t| t.name.as_str()).collect();
        let text = view::typing_text(&names);
        if text != self.typing_text {
            self.typing_text.clone_from(&text);
            fx.view(ViewUpdate::Typing(text));
        }
        self.sync_members(fx);
    }

    fn clear_typing(&mut self, fx: &mut Effects) {
        self.typing.clear();
        self.emit_typing(fx);
    }

    /// A user's name for the typing line: what messages and the member
    /// list said, else "Someone" (useChatArea.ts).
    fn user_name(&self, user_id: &str) -> String {
        if let Some(name) = self.names.get(user_id) {
            return name.clone();
        }
        self.active_server
            .as_ref()
            .and_then(|server| self.members.get(server))
            .and_then(|list| list.iter().find(|m| m.user.id == user_id))
            .map(|m| &m.user)
            .or_else(|| {
                self.dms
                    .iter()
                    .map(|dm| &dm.recipient)
                    .find(|u| u.id == user_id)
            })
            .map_or_else(|| "Someone".to_owned(), |u| u.label().to_owned())
    }

    /// The open channel, and whether this user may delete others'
    /// messages in it (useChatArea.ts `canDeleteMessages`; the channel's
    /// `permissions` are the user's effective ones there).
    fn emit_active_channel(&mut self, fx: &mut Effects, id: String, name: String) {
        fx.view(ViewUpdate::ActiveChannel { id, name });
        fx.view(ViewUpdate::ManageMessages(self.can_manage_messages()));
        fx.view(ViewUpdate::ReadOnly(!self.can_send_messages()));
        // The tray shows the open channel's uploads.
        self.sync_uploads(fx);
    }

    fn can_manage_messages(&self) -> bool {
        self.active_channel
            .as_deref()
            .and_then(|id| self.find_channel(id))
            .and_then(|c| c.permissions)
            .is_some_and(|p| p & ADMINISTRATOR != 0 || p & MANAGE_MESSAGES != 0)
    }

    /// useChatArea.ts `canSendMessages`: Send messages or Administrator in
    /// the open channel; a DM, or a channel without its permissions, can.
    fn can_send_messages(&self) -> bool {
        if self.home {
            return true;
        }
        self.active_channel
            .as_deref()
            .and_then(|id| self.find_channel(id))
            .and_then(|c| c.permissions)
            .is_none_or(|p| p & ADMINISTRATOR != 0 || p & SEND_MESSAGES != 0)
    }

    // Unread

    /// The banner and the divider's scalars.
    fn emit_unread(&self, fx: &mut Effects) {
        let view = self
            .divider
            .as_ref()
            .map(|d| {
                let sent = self
                    .messages
                    .as_ref()
                    .and_then(|log| log.get(&d.message_id))
                    .and_then(|m| parse_rfc3339(&m.created_at))
                    .map(|ms| Stamp::new(ms, self.local_offset))
                    .unwrap_or_default();
                UnreadView {
                    divider_id: d.message_id.clone(),
                    count: d.count,
                    banner: d.banner,
                    since_time: sent.time,
                    since_date: sent.date,
                    since_day: sent.day,
                }
            })
            .unwrap_or_default();
        fx.view(ViewUpdate::Unread(view));
    }

    /// Moves (or drops) the divider, updating the rows it leaves and joins.
    fn set_divider(&mut self, fx: &mut Effects, divider: Option<Divider>) {
        let indices: Vec<usize> = [self.divider.as_ref(), divider.as_ref()]
            .into_iter()
            .flatten()
            .filter_map(|d| self.position_of(&d.message_id))
            .collect();
        self.touch_rows(fx, &indices, |state| state.divider = divider);
        self.emit_unread(fx);
    }

    /// Keeps the newest message time per channel.
    fn bump_last_message(&mut self, channel_id: &str, at: &str) {
        let newer = self
            .last_message_at
            .get(channel_id)
            .is_none_or(|last| is_after(at, last));
        if newer && !at.is_empty() {
            self.last_message_at
                .insert(channel_id.to_owned(), at.to_owned());
        }
    }

    /// Marks a channel read up to `at` (its newest message by default),
    /// optimistically; skipped when it already is (chat-actions.ts).
    fn mark_read(&mut self, fx: &mut Effects, channel_id: &str, at: Option<&str>) {
        let Some(mark) = at
            .map(str::to_owned)
            .or_else(|| self.last_message_at.get(channel_id).cloned())
        else {
            return;
        };
        let previous = self.read_states.get(channel_id).cloned();
        let moves = previous.as_deref().is_none_or(|read| is_after(&mark, read));
        // Another device can have moved the local mark on while the server
        // has yet to handle our Mark unread.
        let overrules = self.pending.marks.get(channel_id).is_some_and(|f| {
            f.next.as_ref().unwrap_or(&f.sent) != &NextMark::Read && is_after(&mark, &f.mark)
        });
        if !moves && !overrules {
            return;
        }
        // The automatic mark checks the hold first (`on_seen`): whoever gets
        // here asked for the read, which ends a Mark unread.
        if self.extras.unread_hold.as_deref() == Some(channel_id) {
            self.release_read_hold();
        }
        if moves {
            self.read_states.insert(channel_id.to_owned(), mark.clone());
        }
        match self.pending.marks.get_mut(channel_id) {
            Some(flight) => flight.next = Some(NextMark::Read),
            None => self.put_read(fx, channel_id, previous, mark),
        }
        self.sync_badges(fx);
    }

    /// `saved` is the mark the server holds: a refusal goes back to it.
    fn put_read(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        saved: Option<String>,
        mark: String,
    ) {
        let request = ApiRequest::MarkRead {
            channel_id: channel_id.to_owned(),
        };
        if let Some(id) = self.http(fx, request) {
            self.pending
                .reads
                .insert(id, (channel_id.to_owned(), mark.clone()));
            let flight = MarkFlight {
                id,
                sent: NextMark::Read,
                mark,
                saved,
                heard: false,
                next: None,
            };
            self.pending.marks.insert(channel_id.to_owned(), flight);
        }
    }

    /// The server's read mark, from this device's writes or another's.
    fn on_read_state_update(&mut self, fx: &mut Effects, read: ReadState) {
        let older = self
            .read_states
            .get(&read.channel_id)
            .is_some_and(|mine| is_after(mine, &read.last_read_at));
        let mut waits = false;
        if let Some(flight) = self.pending.marks.get_mut(&read.channel_id) {
            flight.saved = Some(read.last_read_at.clone());
            flight.heard = true;
            waits = flight.unread_waits() || (older && flight.next.is_some());
        }
        // What waits will overrule this: a Mark unread any mark, a read an
        // older one. Otherwise the server's order counts: it broadcasts a
        // write before it answers.
        if waits {
            return;
        }
        self.read_states.insert(read.channel_id, read.last_read_at);
        self.sync_badges(fx);
    }

    /// Marks read the unread notifications for messages in the open channel
    /// that have been on screen: the list is at its end, which shows the
    /// rows from the top one it reported, the divider's batch and whatever
    /// arrived while it was open, not rows far above (useChatArea.ts marks
    /// only messages that become visible).
    /// `all` (Mark as read) takes every loaded one.
    fn read_seen_mentions(&mut self, fx: &mut Effects, all: bool) {
        let Some(log) = &self.messages else {
            return;
        };
        let from = [
            self.divider.as_ref().map(|d| d.message_id.as_str()),
            self.seen_from.as_deref(),
        ]
        .into_iter()
        .flatten()
        .filter_map(|id| log.position(id))
        .min();
        let seen = |message_id: &str| {
            let Some(at) = log.position(message_id) else {
                return false;
            };
            all || from.is_some_and(|from| at >= from)
                || log.at(at).is_some_and(|m| {
                    self.seen_floor
                        .as_deref()
                        .is_none_or(|floor| is_after(&m.created_at, floor))
                })
        };
        let ids: Vec<String> = self
            .notifications
            .iter()
            .filter(|n| n.channel_id.as_deref() == Some(log.channel_id.as_str()))
            .filter(|n| n.message_id.as_deref().is_some_and(seen))
            .map(|n| n.id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        self.notifications.retain(|n| !ids.contains(&n.id));
        self.inbox_read(Some(&ids));
        let _ = self.http(fx, ApiRequest::MarkNotificationsRead { ids });
        self.sync_badges(fx);
    }

    /// The open channel shows its end in a focused window: read it, clear
    /// its seen mentions and drop the banner (useChatArea.ts
    /// `handleAtBottom`). Coming back into focus there also locks the
    /// divider (`onReturn`). Not before the read states have answered: the
    /// divider is not placed yet, and marking would lose it everywhere.
    fn on_seen(&mut self, fx: &mut Effects, returned: bool) {
        if !(self.focused && self.at_bottom)
            || self.pending.page.is_some()
            || self.pending.read_states.is_some()
            || self.detached()
            || self.restoring()
            || !self.chat_on_screen()
        {
            return;
        }
        let Some(channel) = self.active_channel.clone() else {
            return;
        };
        if self
            .messages
            .as_ref()
            .is_none_or(|l| l.channel_id != channel)
        {
            return;
        }
        self.drop_banner(fx, returned);
        // A Mark unread waits for the user.
        if self.read_held() {
            return;
        }
        self.mark_read(fx, &channel, None);
        self.read_seen_mentions(fx, false);
    }

    /// Hides the banner; the "New" line stays. A locked line gives way to
    /// the next message that arrives while away.
    fn drop_banner(&mut self, fx: &mut Effects, lock: bool) {
        if let Some(divider) = self
            .divider
            .as_mut()
            .filter(|d| d.banner || (lock && !d.locked))
        {
            divider.banner = false;
            divider.locked |= lock;
            self.emit_unread(fx);
        }
    }

    /// Where the divider goes in `log`: above the first message after the
    /// read mark, when the channel has unread messages (useChatArea.ts).
    fn divider_for(&self, log: &MessageLog) -> Option<Divider> {
        let read = self
            .read_states
            .get(&log.channel_id)
            .filter(|_| self.has_unread(&log.channel_id))?;
        let first = log
            .iter()
            .position(|m| !is_pending(m) && is_after(&m.created_at, read))?;
        Some(Divider {
            message_id: log.at(first)?.id.clone(),
            count: i64::try_from(log.len() - first).unwrap_or(i64::MAX),
            banner: true,
            locked: false,
        })
    }

    /// The reader has landed. Count the rows actually loaded, even when
    /// live events arrived beyond the gap. Leave a seen divider in place.
    fn sync_gap_divider(&mut self, fx: &mut Effects) {
        let Some(log) = &self.messages else { return };
        if self
            .divider
            .as_ref()
            .is_some_and(|d| !d.banner && log.get(&d.message_id).is_some())
        {
            return;
        }
        let divider = self.divider_for(log);
        if divider != self.divider {
            self.set_divider(fx, divider);
        }
    }

    /// Place a missing divider when read states arrive late. A list that
    /// reported its place keeps it instead of landing on the divider again.
    fn place_divider(&mut self, fx: &mut Effects) {
        if self.divider.is_some() {
            return;
        }
        let Some(log) = self
            .messages
            .as_ref()
            .filter(|l| self.active_channel.as_deref() == Some(l.channel_id.as_str()))
        else {
            return;
        };
        let Some(divider) = self.divider_for(log) else {
            return;
        };
        self.set_divider(fx, Some(divider));
        if self.panels.jump.top.is_none() && !self.refreshing_rows() {
            self.at_bottom = false;
            fx.view(ViewUpdate::Reland);
        }
    }

    /// Read states and notifications (at sign-in and after a fresh
    /// gateway session).
    fn load_unread(&mut self, fx: &mut Effects) {
        self.pending.read_states = self.http(fx, ApiRequest::ReadStates);
        self.pending.notifications = self.http(fx, ApiRequest::Notifications);
        self.pending.dms = self.http(fx, ApiRequest::Dms);
        self.load_friends(fx, false);
        self.load_notify(fx);
        self.refresh_inbox(fx);
    }

    fn mention_query(&mut self, fx: &mut Effects, query: Option<String>) {
        let rows = match query {
            Some(query) => {
                let query = query.to_lowercase();
                let hits: Vec<&User> = self
                    .mention_candidates()
                    .into_iter()
                    .filter(|u| u.username.to_lowercase().contains(&query))
                    .take(MENTION_SUGGESTIONS)
                    .collect();
                view::mention_rows(&hits, &self.api_base)
            }
            None => Vec::new(),
        };
        for diff in view::ordered_diff(&self.view.mentions, &rows) {
            fx.view(ViewUpdate::Mentions(diff));
        }
        self.view.mentions = rows;
    }

    /// The composer's hovered `@name` (HoveredMentionTooltip.tsx): the
    /// candidate whose username matches it, ignoring case, as JSON
    /// `{name, avatar, deco}`; empty when nobody matches.
    fn mention_hover(&mut self, fx: &mut Effects, username: Option<String>) {
        let json = username
            .and_then(|name| {
                let name = name.to_lowercase();
                self.mention_candidates()
                    .into_iter()
                    .find(|u| u.username.to_lowercase() == name)
            })
            .map(|u| view::mention_hover_json(u, &self.api_base))
            .unwrap_or_default();
        if json != self.view.mention_hover {
            self.view.mention_hover.clone_from(&json);
            fx.view(ViewUpdate::MentionHover(json));
        }
    }

    // Snapshot cache (write-through; the writer coalesces)

    /// Stores part of the signed-in user's snapshot.
    fn persist(&self, fx: &mut Effects, write: CacheWrite) {
        if let Some(me) = self.me() {
            fx.push(Effect::CacheWrite {
                user_id: me.id.clone(),
                write,
            });
        }
    }

    fn persist_route(&self, fx: &mut Effects) {
        // Home is not stored: the next launch opens the last server.
        if self.home {
            return;
        }
        self.persist(
            fx,
            CacheWrite::Route {
                server_id: self.active_server.clone(),
                channel_id: self.active_channel.clone(),
            },
        );
    }

    /// The open channel's newest window. Not while a reaction on one of its
    /// messages is unconfirmed: the optimistic chip must not reach the
    /// cache, where a refusal after leaving the channel could not undo it.
    fn persist_messages(&self, fx: &mut Effects) {
        if let Some(log) = &self.messages {
            self.persist_log(fx, log);
        }
    }

    /// Wipes the signed-in user's snapshot (sign-out, session gone).
    fn forget_user(&self, fx: &mut Effects) {
        if let Some(me) = self.me() {
            fx.push(Effect::CacheClear {
                user_id: me.id.clone(),
            });
        }
    }

    // Commands

    fn on_command(&mut self, fx: &mut Effects, command: Command) {
        match command {
            Command::Start => {
                // The keyring and the cache are read in parallel.
                self.startup = Startup::Waiting {
                    token: None,
                    snapshot: None,
                };
                fx.push(Effect::LoadToken);
                fx.push(Effect::LoadSnapshot);
            }
            Command::RetryGateway => self.retry_gateway(fx),
            Command::StartSignIn => {
                let attempt = SignInId(self.next_id());
                self.sign_in = Some(attempt);
                self.sign_in_code = None;
                self.set_phase(fx, Phase::DeviceCode);
                fx.view(ViewUpdate::DeviceCode {
                    user_code: String::new(),
                    url: String::new(),
                });
                fx.push(Effect::SignInStart(attempt));
            }
            Command::CancelSignIn => {
                if self.sign_in.take().is_some() {
                    fx.push(Effect::SignInCancel);
                }
                self.set_phase(fx, Phase::SignedOut);
            }
            Command::UseToken(token) => {
                let token = token.trim();
                if !token.is_empty() {
                    self.begin_session(fx, Token::new(token));
                }
            }
            Command::SignOut => {
                // While the session can still ask; its revoke waits for it.
                self.unregister_push(fx, true);
                self.forget_user(fx);
                self.end_session(fx, true);
            }
            // Somewhere else picked: a DM still wanted from a tap is not.
            Command::SelectServer(_)
            | Command::SelectHome
            | Command::SelectHomeLast
            | Command::SelectChannel(_)
            | Command::OpenDm(_)
                if self.wanted_dm.take().is_some() =>
            {
                self.on_command(fx, command);
            }
            Command::SelectServer(id) => self.select_server(fx, id),
            Command::SelectHome => self.select_home(fx),
            Command::SelectHomeLast => self.select_home_last(fx),
            Command::NavigateChannel { forward, unread } => {
                self.navigate_channel(fx, forward, unread);
            }
            Command::NavigateServer { forward } => self.navigate_server(fx, forward),
            Command::SelectChannel(id) => self.select_channel(fx, &id),
            Command::PrefetchChannel(id) => self.prefetch_channel(fx, &id),
            Command::OpenChannel {
                channel_id,
                server_id,
            } => self.open_channel(fx, &channel_id, server_id),
            Command::OpenDm(user_id) => self.open_dm(fx, &user_id),
            Command::ToastReply {
                channel_id,
                message_id,
                content,
                nonce,
                sent_at,
            } => self.toast_reply(fx, &channel_id, message_id, content.trim(), nonce, sent_at),
            Command::ToastMarkRead(channel_id) => self.toast_mark_read(fx, &channel_id),
            Command::FromToast { account, command } => {
                // A toast outlives the account it was shown for.
                if self.me().is_some_and(|me| me.id == account) {
                    self.on_command(fx, *command);
                }
            }
            Command::MarkServerRead(server_id) => self.mark_server_read(fx, &server_id),
            Command::MarkChannelRead(channel_id) => self.mark_channel_read(fx, &channel_id),
            Command::ToggleCategory(id) => self.toggle_category(fx, &id),
            Command::SetStatus {
                status,
                custom_status,
            } => {
                self.set_presence(fx, &status, custom_status);
            }
            Command::ShowProfile(user_id) => self.show_profile(fx, user_id),
            Command::PrefetchProfile(user_id) => self.prefetch_profile(fx, user_id),
            Command::HideProfile(user_id) => {
                if self.profile_user() == Some(user_id.as_str()) {
                    self.show_profile(fx, None);
                }
            }
            Command::Send {
                content,
                reply_to_id,
                nonce,
                sent_at,
            } => self.send(fx, content.trim(), reply_to_id, nonce, sent_at),
            Command::RetrySend(nonce) => self.retry_send(fx, &nonce),
            Command::DiscardSend(nonce) => {
                if self.outbox.remove(&nonce).is_some() {
                    self.remove_row(fx, &pending_id(&nonce));
                }
            }
            Command::EditMessage {
                message_id,
                content,
            } => self.edit_message(fx, &message_id, content.trim()),
            Command::DeleteMessage(id) => self.delete_message(fx, &id),
            Command::WindowShown(shown) => self.set_window_shown(fx, shown),
            Command::Suspend(suspended) => self.set_suspended(fx, suspended),
            Command::RegisterPush {
                token,
                platform,
                format,
                app_variant,
            } => self.register_push(
                fx,
                super::state::PushRegistration {
                    token,
                    platform,
                    format,
                    app_variant,
                },
            ),
            Command::UnregisterPush => self.unregister_push(fx, false),
            Command::Typing => {
                if let (Some(channel_id), Some(_)) = (self.active_channel.clone(), self.signed_in())
                {
                    let _ = self.http(fx, ApiRequest::Typing { channel_id });
                }
            }
            Command::PrefetchEmbeds { text, pasted } => {
                if self.signed_in().is_some() {
                    let urls = super::prefetch::prefetchable(&text, pasted);
                    let urls = self.prefetched.take_fresh(urls);
                    if !urls.is_empty() {
                        let _ = self.http(fx, ApiRequest::PrefetchEmbeds { urls });
                    }
                }
            }
            Command::LoadOlder => self.load_older(fx),
            Command::SetAtBottom(at_bottom) => {
                self.at_bottom = at_bottom;
                // Forget the old row, but keep the fact that history has landed.
                if at_bottom && (self.detached() || self.panels.jump.top.is_some()) {
                    self.panels.jump.top = Some(SCROLL_BOTTOM.into());
                }
                // At the end of the newest page: the channel reopens there.
                if at_bottom && !self.detached() && !self.restoring() && self.chat_on_screen() {
                    if let Some(channel) = self.active_channel.clone() {
                        self.jump_anchors.remove(&channel);
                        self.set_scroll_position(fx, &channel, SCROLL_BOTTOM);
                    }
                }
                self.on_seen(fx, false);
            }
            Command::ScrollAt(id) => self.scroll_at(fx, &id),
            Command::ShowVoiceChat(show) => self.show_voice_chat(fx, show),
            Command::SeenFrom(id) => self.seen_from = Some(id),
            Command::SetFocused(focused) => {
                let returned = focused && !self.focused;
                self.focused = focused;
                self.on_seen(fx, returned);
            }
            Command::MarkRead => {
                self.release_read_hold();
                if let Some(channel) = self.active_channel.clone() {
                    self.mark_read(fx, &channel, None);
                    self.read_seen_mentions(fx, true);
                    self.set_divider(fx, None);
                }
            }
            Command::MentionQuery(query) => self.mention_query(fx, query),
            Command::MentionHover(username) => self.mention_hover(fx, username),
            Command::ToggleReaction { message_id, emoji } => {
                self.toggle_reaction(fx, &message_id, &emoji);
            }
            Command::AddUploads(files) => self.add_uploads(fx, files),
            Command::RemoveUpload(id) => self.remove_upload(fx, &id),
            Command::RemoveOversizedUploads => self.remove_oversized(fx),
            Command::RetryUpload(id) => self.retry_upload(fx, &id),
            Command::SetUploadSensitive { local_id, nsfw } => {
                self.set_upload_sensitive(fx, &local_id, nsfw);
            }
            Command::GifSearch {
                query,
                media_type,
                provider,
            } => self.gif_search(fx, &query, &media_type, &provider),
            Command::GifReset => self.gifs.feeds.clear(),
            Command::GifStart {
                media_type,
                provider,
            } => self.gif_start(fx, &media_type, &provider),
            Command::GifFavorites { media_type } => self.gif_favorites(fx, &media_type),
            Command::GifTerms { query, provider } => self.gif_terms(fx, &query, &provider),
            Command::GifTileFavorite(gif_id) => self.gif_tile_favorite(fx, &gif_id),
            Command::GifMore => self.gif_more(fx),
            Command::SendGif {
                gif_id,
                reply_to_id,
                nonce,
                sent_at,
            } => self.send_gif(fx, &gif_id, reply_to_id, nonce, sent_at),
            Command::Download { url, dest, open } => self.download(fx, &url, &dest, open),
            Command::LoadAccount => self.load_account(fx),
            Command::LoadSessions => self.load_sessions(fx),
            Command::LoadBilling => self.load_billing(fx),
            Command::LoadShares => self.load_shares(fx),
            Command::RevokeShare(share_id) => self.revoke_share(fx, share_id),
            Command::SaveDisplayName(name) => self.save_display_name(fx, &name),
            Command::SaveProfile(draft) => self.save_profile(fx, &draft),
            Command::SetMediaFilter(level) => self.set_media_filter(fx, &level),
            Command::SetShareActivity(on) => self.set_share_activity(fx, on),
            Command::SetDmPermission(value) => self.set_dm_permission(fx, &value),
            Command::SetGameActivity(activity) => self.set_game_activity(activity.map(|a| *a)),
            Command::SaveTheme { theme, sync } => self.save_theme(fx, theme, sync),
            Command::JoinVoice(id) => self.join_voice(fx, id),
            Command::SetVoiceJoinNotify(on) => self.set_voice_join_notify(fx, on),
            Command::VoiceJoinMigrate { user_id } => self.voice_join_migrate_asked(fx, user_id),
            Command::VoiceJoinCard {
                channel_id,
                server_id,
                action,
            } => self.voice_join_card(fx, &channel_id, &server_id, action),
            Command::JoinRoom { slug, name } => self.join_room(fx, &slug, &name),
            Command::WatchStream {
                participant_id,
                watch,
            } => self.watch_stream(fx, participant_id, watch),
            Command::AwaitShare {
                channel_id,
                user_id,
            } => self.await_share(fx, channel_id, user_id),
            Command::LeaveVoice => self.leave_voice(fx),
            Command::StartVoiceShare(share) => {
                self.voice_share(fx, |call| {
                    call.share_wanted = Some(share.clone());
                    call.share_error.clear();
                    Some(VoiceCommand::StartShare(share))
                });
            }
            Command::StopVoiceShare => {
                self.voice_share(fx, |call| {
                    call.share_wanted.take().map(|_| VoiceCommand::StopShare)
                });
            }
            Command::SetVoiceShareAudio(on) => {
                self.voice_share(fx, |call| {
                    let wanted = call.share_wanted.as_mut()?;
                    wanted.audio = on;
                    Some(VoiceCommand::SetShareAudio(on))
                });
            }
            Command::SetVoiceShareQuality(quality) => {
                self.voice_share(fx, |call| {
                    let wanted = call.share_wanted.as_mut()?;
                    wanted.quality.clone_from(&quality);
                    Some(VoiceCommand::SetShareQuality(quality))
                });
            }
            // SpatialAudioPanel.tsx `commit`: the call keeps the state, plays
            // it and sends it to the room; its map comes back as an update.
            Command::SetVoiceSpatial(state) => {
                if let Some(call) = &self.voice {
                    fx.push(Effect::Voice {
                        call: call.id,
                        command: VoiceCommand::SetSpatialRoom(state),
                    });
                }
            }
            Command::SetVoiceCamera(on) => self.set_voice_camera(fx, on, None),
            Command::VoiceCameraFailed(reason) => {
                self.set_voice_camera(fx, false, Some(reason));
            }
            // useVoiceSettingsStore.ts: unmuting while deafened undeafens;
            // a mute change outside deafen is the one to come back to.
            Command::SetVoiceMuted(muted) => {
                // useVoiceChannel.ts `toggleMic`, in or out of a call.
                if muted != self.voice_prefs.muted {
                    let sound = if muted { Sound::Mute } else { Sound::Unmute };
                    fx.view(ViewUpdate::Sound(sound));
                }
                let mut prefs = self.voice_prefs;
                if !muted {
                    prefs.deafened = false;
                }
                if !prefs.deafened {
                    prefs.muted_before_deafen = muted;
                }
                prefs.muted = muted;
                self.set_voice_prefs(fx, prefs);
            }
            Command::ToggleVoiceMuted => {
                let muted = !self.voice_prefs.muted;
                self.on_command(fx, Command::SetVoiceMuted(muted));
            }
            Command::ToggleVoiceDeafened => {
                let deafened = !self.voice_prefs.deafened;
                self.on_command(fx, Command::SetVoiceDeafened(deafened));
            }
            // Deafening mutes too and remembers the mic; undeafening puts
            // it back.
            Command::SetVoiceDeafened(deafened) => {
                if deafened != self.voice_prefs.deafened {
                    let sound = if deafened {
                        Sound::Deafen
                    } else {
                        Sound::Undeafen
                    };
                    fx.view(ViewUpdate::Sound(sound));
                }
                let mut prefs = self.voice_prefs;
                if deafened && !prefs.deafened {
                    prefs.muted_before_deafen = prefs.muted;
                    prefs.muted = true;
                } else if !deafened && prefs.deafened {
                    prefs.muted = prefs.muted_before_deafen;
                }
                prefs.deafened = deafened;
                self.set_voice_prefs(fx, prefs);
            }
            Command::Admin(command) => self.on_admin(fx, command),
            Command::JumpToMessage {
                channel_id,
                message_id,
            } => self.jump_to_message(fx, &channel_id, &message_id),
            Command::LoadNewer => self.load_newer(fx),
            Command::JumpToPresent => self.jump_to_present(fx),
            Command::Thread(command) => self.on_thread(fx, command),
            Command::Pins(command) => self.on_pins(fx, command),
            Command::Search(command) => self.on_search(fx, command),
            Command::Friends(command) => self.on_friends(fx, command),
            Command::Apps(command) => self.on_apps(fx, command),
            Command::Shop(command) => self.on_shop(fx, command),
            Command::Board(command) => self.on_board(fx, command),
            Command::Embeds(command) => self.on_embeds(fx, command),
            Command::Favorites(command) => self.on_favorites(fx, command),
            Command::Notify(command) => self.on_notify(fx, command),
            Command::Backgrounds(command) => self.on_backgrounds(fx, command),
            Command::RemoveEmbeds(id) => self.remove_embeds(fx, &id),
            Command::Extras(command) => self.on_extras(fx, command),
            Command::Deletion(command) => self.on_deletion(fx, command),
            Command::Site(command) => self.on_site(fx, command),
            Command::Connections(command) => self.on_connections(fx, command),
            Command::Calls(command) => self.on_calls(fx, command),
            Command::Quit => {
                if let Some(standby) = self.standby.take() {
                    fx.push(Effect::Voice {
                        call: standby.id,
                        command: VoiceCommand::Leave,
                    });
                }
                self.leave_voice(fx);
                // A ring still going: an outgoing one is cancelled (op 39) so
                // the peer stops ringing, and ours goes quiet.
                let status = self.calls.ring.as_ref().map(|r| r.status);
                if matches!(
                    status,
                    Some(RingStatus::RingingIncoming | RingStatus::RingingOutgoing)
                ) {
                    if status == Some(RingStatus::RingingOutgoing) {
                        self.on_calls(fx, CallsCommand::Cancel);
                    }
                    self.end_ring(fx, "left");
                    self.sync_calls(fx);
                }
            }
            Command::Invites(command) => self.on_invites(fx, command),
        }
    }

    // Session

    fn on_token(&mut self, fx: &mut Effects, token: Option<Token>) {
        match &mut self.startup {
            Startup::Idle => match token {
                Some(token) => self.begin_session(fx, token),
                None => self.set_phase(fx, Phase::SignedOut),
            },
            Startup::Waiting { token: slot, .. } => {
                *slot = Some(token);
                self.launch(fx);
            }
            Startup::Done => {}
        }
    }

    fn on_snapshot(&mut self, fx: &mut Effects, snapshot: Option<Box<Snapshot>>) {
        if let Startup::Waiting { snapshot: slot, .. } = &mut self.startup {
            *slot = Some(snapshot);
            self.launch(fx);
        }
    }

    /// Starts the launch once the token and the snapshot are both read.
    fn launch(&mut self, fx: &mut Effects) {
        let Startup::Waiting {
            token: Some(_),
            snapshot: Some(_),
        } = &self.startup
        else {
            return;
        };
        let Startup::Waiting {
            token: Some(token),
            snapshot: Some(snapshot),
        } = std::mem::replace(&mut self.startup, Startup::Done)
        else {
            return;
        };
        match (token, snapshot) {
            (None, snapshot) => {
                // Signed out since: what the snapshot shows is no one's now.
                if let Some(snapshot) = snapshot {
                    fx.push(Effect::CacheClear {
                        user_id: snapshot.me.id,
                    });
                }
                self.set_phase(fx, Phase::SignedOut);
            }
            (Some(token), None) => self.begin_session(fx, token),
            (Some(token), Some(snapshot)) => self.begin_cached_session(fx, token, *snapshot),
        }
    }

    /// Ends whatever ran before a new session (and any launch still waiting).
    fn replace_session(&mut self, fx: &mut Effects) {
        // A pasted token wins over a device sign-in still in flight; its
        // later approval would otherwise replace this session.
        if self.sign_in.take().is_some() {
            fx.push(Effect::SignInCancel);
        }
        if matches!(self.startup, Startup::Waiting { .. }) {
            self.startup = Startup::Done;
        }
        self.end_session(fx, false);
    }

    /// Shows the last session at once and revalidates all of it in parallel:
    /// `me`, servers, the cached server's channels and the cached channel's
    /// page, with the gateway (its ticket) connecting alongside as the
    /// cached user. Results reconcile through the same diffs as live events.
    fn begin_cached_session(&mut self, fx: &mut Effects, token: Token, snapshot: Snapshot) {
        self.replace_session(fx);
        let Snapshot {
            me,
            servers,
            channels,
            active_server,
            active_channel,
            messages,
            voice,
            scroll_positions,
            last_channels,
            collapsed_categories,
            ..
        } = snapshot;
        // An empty cache value clears a position whose window failed to open.
        self.scroll_positions = scroll_positions
            .into_iter()
            .filter(|(_, id)| !id.is_empty())
            .collect();
        self.last_channels = last_channels.into_iter().collect();
        self.collapsed = collapsed_categories.into_iter().collect();
        if let Some(prefs) = voice.filter(|p| *p != self.voice_prefs) {
            self.voice_prefs = prefs;
            self.emit_voice(fx);
        }
        let session = SessionId(self.next_id());
        fx.push(Effect::GatewayConnect {
            session,
            token: token.clone(),
            user_id: me.id.clone(),
        });
        self.names.insert(me.id.clone(), me.label().to_owned());
        fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
        fx.view(ViewUpdate::MediaAuth(Some(token.clone())));
        self.session = Some(Session {
            id: session,
            token,
            me: Some(me),
            fresh_me: false,
            gateway: Default::default(),
        });
        self.refreshing = true;
        // The cached account's own "Voice channel joins" off holds from the
        // first frame, not only once `/api/users/me` answers.
        self.follow_voice_join_setting(fx);

        self.servers = servers;
        self.sync_servers(fx);
        self.channels = channels
            .into_iter()
            .map(|(id, tree)| (id, ServerChannels::new(tree)))
            .collect();
        let server = active_server
            .filter(|id| self.servers.iter().any(|s| &s.id == id))
            .or_else(|| self.servers.first().map(|s| s.id.clone()));
        if let Some(server) = &server {
            self.active_server = Some(server.clone());
            fx.view(ViewUpdate::ActiveServer {
                id: server.clone(),
                name: self.active_server_name(),
            });
            if self.channels.contains_key(server) {
                self.tree_server = Some(server.clone());
                self.reset_tree(fx);
            }
        }
        let channel = active_channel.filter(|_| server.is_some()).and_then(|id| {
            let list = self.channels.get(server.as_deref()?)?;
            list.get(&id)
                .filter(|c| c.channel_type == ChannelType::Text)
                .map(|c| (id.clone(), c.name.clone()))
        });
        if let Some((id, name)) = &channel {
            self.active_channel = Some(id.clone());
            self.emit_active_channel(fx, id.clone(), name.clone());
            let mut log = MessageLog::new(id);
            // Unknown until the page answers; it keeps what is older.
            log.has_more_before = true;
            for message in messages.into_iter().filter(|m| &m.channel_id == id) {
                self.remember_author(&message);
                log.upsert(message);
            }
            let shown = !log.is_empty();
            self.seen_floor = log.iter().last().map(|m| m.created_at.clone());
            self.messages = Some(log);
            fx.messages(ViewDiff::Reset(self.message_rows()));
            self.emit_history(fx);
            if shown {
                fx.push(Effect::StartupMark("cached content"));
            }
        }
        self.set_phase(fx, Phase::Ready);
        self.set_status(fx, REFRESHING);

        self.begin_bootstrap(
            fx,
            server.clone(),
            channel.as_ref().map(|(id, _)| id.clone()),
        );
        self.pending.me = self.http(fx, ApiRequest::Me);
        self.pending.servers = self.http(fx, ApiRequest::Servers);
        if let Some(server_id) = server {
            self.request_members(fx, &server_id);
            let request = ApiRequest::Channels {
                server_id: server_id.clone(),
            };
            self.pending.channels = self.http(fx, request).map(|req| (req, server_id));
        }
        if let Some((channel_id, _)) = channel {
            self.load_page(fx, &channel_id);
        }
        // Before the page answers, so the divider can be placed in the
        // cached rows (chat-actions.ts loads read states before the channel).
        self.load_unread(fx);
    }

    /// Ends the revalidation once every request it started has answered.
    fn settle_refresh(&mut self, fx: &mut Effects) {
        let pending = &self.pending;
        let waiting = pending.me.is_some()
            || pending.servers.is_some()
            || pending.channels.is_some()
            || pending.page.is_some();
        if self.refreshing && !waiting {
            self.refreshing = false;
            // An error shown meanwhile stays.
            if self.status == REFRESHING {
                self.set_status(fx, "");
            }
        }
    }

    fn begin_session(&mut self, fx: &mut Effects, token: Token) {
        self.replace_session(fx);
        self.set_phase(fx, Phase::Loading);
        self.set_status(fx, "Signing in…");
        fx.view(ViewUpdate::MediaAuth(Some(token.clone())));
        self.session = Some(Session {
            id: SessionId(self.next_id()),
            token,
            me: None,
            fresh_me: false,
            gateway: Default::default(),
        });
        self.boot = Some(Boot::default());
        // The bundle answers all of the launch's reads in one request (and
        // one session check); without it, independent requests overlap.
        self.begin_bootstrap(fx, None, None);
        self.pending.me = self.http(fx, ApiRequest::Me);
        // The gateway waits for `me` (it needs the account), but its ticket
        // does not.
        if let Some(session) = &self.session {
            fx.push(Effect::PrefetchGatewayTicket {
                token: session.token.clone(),
            });
        }
        self.pending.servers = self.http(fx, ApiRequest::Servers);
    }

    fn end_session(&mut self, fx: &mut Effects, revoke: bool) {
        self.end_bootstrap();
        self.reset_deletion();
        self.reset_connections();
        // A sign-out during a drop: the next session starts with no strip.
        self.set_link(fx, 0, false);
        // The next account registers the push token again.
        self.push_registered = false;
        self.push_request = None;
        self.gateway_suspended = false;
        self.clear_settings();
        self.clear_admin();
        self.clear_panels();
        self.clear_search();
        self.clear_friends();
        self.clear_invites();
        self.clear_shop();
        self.clear_notify(fx);
        self.board = Default::default();
        self.leave_voice(fx);
        self.calls = Default::default();
        fx.view(ViewUpdate::StopSound(Sound::Ring));
        fx.view(ViewUpdate::StopSound(Sound::OutgoingRing));
        self.close_voice_panel(fx);
        self.voice_channels.clear();
        // The next user brings their own (from their snapshot).
        self.voice_prefs = VoicePrefs::default();
        self.voice_error.clear();
        if let Some(session) = self.session.take() {
            fx.view(ViewUpdate::MediaAuth(None));
            fx.push(Effect::GatewayDisconnect);
            if session.me.is_some() {
                fx.view(ViewUpdate::Me(MeView::default()));
            }
            if revoke {
                fx.push(Effect::Revoke(session.token));
            }
        }
        if revoke {
            fx.push(Effect::ClearToken);
        }
        self.servers.clear();
        self.channels.clear();
        if self.active_server.take().is_some() {
            fx.view(ViewUpdate::ActiveServer {
                id: String::new(),
                name: String::new(),
            });
        }
        if self.active_channel.take().is_some() {
            self.emit_active_channel(fx, String::new(), String::new());
        }
        if self.messages.take().is_some() {
            fx.messages(ViewDiff::Reset(Vec::new()));
        }
        // Nothing of this account's stays in memory for the next one.
        self.warm.clear();
        self.last_channels.clear();
        self.collapsed.clear();
        self.open_confirmed = (0, 0);
        self.disk_shown = false;
        self.forget_volatile_caches();
        self.names.clear();
        self.clear_typing(fx);
        self.scroll_positions.clear();
        self.profile_cache.clear();
        self.profile_marks.clear();
        self.profile_dirty.clear();
        self.jump_anchors.clear();
        self.read_states.clear();
        self.own_sent.clear();
        self.last_message_at.clear();
        self.notifications.clear();
        self.reset_inbox(fx);
        self.members.clear();
        self.clear_social(fx);
        self.wanted_channel = None;
        self.wanted_dm = None;
        self.toasted = shell::Toasted::default();
        self.forget_voice_joins(fx);
        self.sync_tray_badge(fx);
        self.outbox.clear();
        self.clear_media(fx);
        self.at_bottom = false;
        if self.divider.take().is_some() {
            self.emit_unread(fx);
        }
        self.mention_query(fx, None);
        self.tree_server = None;
        self.sync_servers(fx);
        self.sync_tree(fx);
        self.sync_calls(fx);
        self.pending = Pending::default();
        self.boot = None;
        self.refreshing = false;
        self.set_connected(fx, false);
        self.set_phase(fx, Phase::SignedOut);
    }

    /// A request failed: a 401 ends the session, anything else is a status line.
    fn fail(&mut self, fx: &mut Effects, error: &ApiError) {
        if error.is_pending_deletion() {
            // The restore screen says it (`hold_for_deletion`).
            return;
        }
        if error.is_unauthorized() {
            self.forget_user(fx);
            self.end_session(fx, false);
            fx.push(Effect::ClearToken);
            self.set_status(fx, SESSION_ENDED);
        } else if matches!(error, ApiError::Network(_)) {
            // The connection strip says offline or unreachable; the raw
            // transport error never reaches the header (api-errors.ts).
            self.set_status(fx, "");
        } else {
            self.set_status(fx, crate::settings::describe_api_error(error, "load this"));
        }
    }

    /// The boot chain reached its end.
    fn finish_boot(&mut self, fx: &mut Effects) {
        if self.boot.take().is_some() {
            self.set_phase(fx, Phase::Ready);
            self.set_status(fx, "");
        }
    }

    /// A step of the select/load chain failed. Signed in but a list failed:
    /// show the shell, not the boot screen.
    fn chain_failed(&mut self, fx: &mut Effects, error: &ApiError) {
        if self.boot.take().is_some() {
            self.set_phase(fx, Phase::Ready);
        }
        self.fail(fx, error);
    }

    // Sign-in

    fn on_sign_in(&mut self, fx: &mut Effects, attempt: SignInId, event: SignInEvent) {
        if self.sign_in != Some(attempt) {
            return;
        }
        match event {
            SignInEvent::DeviceCode { user_code, url } => {
                self.sign_in_code = crate::links::user_code(&user_code);
                fx.view(ViewUpdate::DeviceCode { user_code, url });
            }
            SignInEvent::Approved(token) => {
                self.sign_in = None;
                self.sign_in_code = None;
                self.begin_session(fx, token);
            }
            SignInEvent::Failed(message) => {
                self.sign_in = None;
                self.sign_in_code = None;
                self.set_phase(fx, Phase::SignedOut);
                self.set_status(fx, message);
            }
        }
    }

    // HTTP results

    fn on_http(&mut self, fx: &mut Effects, id: RequestId, result: Result<ApiResponse, ApiError>) {
        // Any answer may say the account is waiting for deletion: the
        // restore screen, whichever request heard it first.
        if result.as_ref().is_err_and(ApiError::is_pending_deletion) {
            self.hold_for_deletion(fx);
        }
        let Some(result) = self.on_bootstrap(fx, id, result) else {
            // The bundle: the reads waiting for it are answered.
            return self.drain_bootstrap(fx);
        };
        self.route_http(fx, id, result);
        self.settle_refresh(fx);
        self.drain_bootstrap(fx);
    }

    fn route_http(
        &mut self,
        fx: &mut Effects,
        id: RequestId,
        result: Result<ApiResponse, ApiError>,
    ) {
        if self.pending.presence.contains(&id) {
            // Not consumed: a profile save waits on it too.
            self.on_presence_saved(fx, id, result.is_ok());
        }
        let mut answer = Some(result);
        if self.route_deletion_http(fx, id, &mut answer)
            || self.route_site_http(fx, id, &mut answer)
            || self.route_connections_http(fx, id, &mut answer)
            || self.route_push_http(id, &mut answer)
            || self.route_prefetch(fx, id, &mut answer)
            || self.route_calls_http(fx, id, &mut answer)
            || self.route_settings_http(fx, id, &mut answer)
            || self.route_admin_http(fx, id, &mut answer)
            || self.route_thread_http(fx, id, &mut answer)
            || self.route_search_http(fx, id, &mut answer)
            || self.route_friends_http(fx, id, &mut answer)
            || self.route_invites_http(fx, id, &mut answer)
            || self.route_apps_http(fx, id, &mut answer)
            || self.route_shop_http(fx, id, &mut answer)
            || self.route_board_http(fx, id, &mut answer)
            || self.route_embeds_http(fx, id, &mut answer)
            || self.route_favorites_http(fx, id, &mut answer)
            || self.route_notify_http(fx, id, &mut answer)
            || self.route_backgrounds_http(fx, id, &mut answer)
            || self.route_extras_http(fx, id, &mut answer)
        {
            return;
        }
        let Some(result) = answer else {
            return;
        };
        let pending = &mut self.pending;
        if pending.me == Some(id) {
            pending.me = None;
            return self.on_me(fx, id, result);
        }
        if pending.servers == Some(id) {
            pending.servers = None;
            let servers = result.and_then(|response| match response {
                ApiResponse::Servers(list) => Ok(list),
                other => Err(unexpected(&other)),
            });
            return self.on_servers(fx, servers);
        }
        if let Some((_, server_id)) = pending.channels.take_if(|(slot, _)| *slot == id) {
            return self.on_channels(fx, server_id, result);
        }
        if let Some((_, channel_id)) = pending.page.take_if(|(slot, _)| *slot == id) {
            let events = pending.page_events.remove(&id).unwrap_or_default();
            return self.on_page(fx, &channel_id, result, events);
        }
        if let Some((_, channel_id)) = pending.older.take_if(|(slot, _)| *slot == id) {
            return self.on_older(fx, &channel_id, result);
        }
        if let Some(server_id) = pending.trees.remove(&id) {
            return self.on_tree(fx, server_id, result);
        }
        if pending.read_states == Some(id) {
            pending.read_states = None;
            return self.on_read_states(fx, result);
        }
        if pending.notifications == Some(id) {
            pending.notifications = None;
            return self.on_notifications(fx, result);
        }
        if let Some(server_id) = pending.members.remove(&id) {
            return self.on_members(fx, server_id, result);
        }
        if pending.dms == Some(id) {
            pending.dms = None;
            return self.on_dms(fx, result);
        }
        if let Some((_, user_id)) = pending.open_dm.take_if(|(slot, _)| *slot == id) {
            return self.on_dm_opened(fx, &user_id, result);
        }
        if let Some((user_id, epoch)) = pending.profile_prefetch.remove(&id) {
            return self.on_profile_fetch(fx, &user_id, epoch, result);
        }
        if let Some(read) = pending.reads.remove(&id) {
            return self.on_marked(fx, id, read, result);
        }
        if let Some(edit) = pending.edits.remove(&id) {
            return self.on_edited(fx, edit, result);
        }
        if let Some(message) = pending.deletes.remove(&id) {
            return self.on_deleted(fx, message, result);
        }
        if let Some(nonce) = pending.sends.remove(&id) {
            return self.on_sent(fx, &nonce, result);
        }
        if let Some(change) = pending.reactions.remove(&id) {
            return self.on_reacted(fx, change, result);
        }
        if let Some(local_id) = pending.uploads.remove(&id) {
            return self.on_uploaded(fx, &local_id, result);
        }
        if let Some(nonce) = pending.gif_uploads.remove(&id) {
            return self.on_gif_uploaded(fx, &nonce, result);
        }
        if let Some((_, more)) = pending.gifs.take_if(|(slot, _)| *slot == id) {
            return self.on_gifs(fx, more, result);
        }
        if let Some(op) = pending.gif_extra.remove(&id) {
            return self.on_gif_extra(fx, op, result);
        }
        if let Some(download) = pending.downloads.remove(&id) {
            self.on_downloaded(fx, download, result);
        }
        // Anything else is stale (a newer request replaced it, or the
        // session ended) or fire-and-forget (typing).
    }

    /// The account as `/api/users/me` (asked for as `id`) read it.
    fn on_me(&mut self, fx: &mut Effects, id: RequestId, result: Result<ApiResponse, ApiError>) {
        let mut me = match result {
            Ok(ApiResponse::Me(me)) => *me,
            Ok(other) => return self.me_failed(fx, &unexpected(&other)),
            Err(error) => return self.me_failed(fx, &error),
        };
        self.keep_own_status(id, &mut me);
        self.apps_on_me(&me);
        let Some(session) = &mut self.session else {
            return;
        };
        if let Some(cached) = &session.me {
            // A session shown from the cache: the gateway is already up as
            // the cached user.
            if cached.id != me.id {
                // The token is someone else's: drop the cached view and
                // start over as them.
                fx.push(Effect::CacheClear {
                    user_id: cached.id.clone(),
                });
                let token = session.token.clone();
                return self.begin_session(fx, token);
            }
            fx.push(Effect::StoreToken(session.token.clone()));
            if *cached != me {
                self.names.insert(me.id.clone(), me.label().to_owned());
                fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
            }
            session.me = Some(me.clone());
            session.fresh_me = true;
            // Its read states and notifications were asked for already.
            self.persist(fx, CacheWrite::Me(Box::new(me)));
            self.sync_push(fx);
            self.follow_voice_join_setting(fx);
            return;
        }
        fx.push(Effect::StoreToken(session.token.clone()));
        self.names.insert(me.id.clone(), me.label().to_owned());
        fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
        fx.push(Effect::GatewayConnect {
            session: session.id,
            token: session.token.clone(),
            user_id: me.id.clone(),
        });
        session.me = Some(me.clone());
        session.fresh_me = true;
        self.persist(fx, CacheWrite::Me(Box::new(me)));
        self.sync_push(fx);
        self.follow_voice_join_setting(fx);
        // Reached after launch retries: the gateway reports its own now.
        self.set_link(fx, 0, false);
        self.load_unread(fx);
        self.set_status(fx, "Loading servers…");
        let early = self.boot.as_mut().and_then(|boot| {
            boot.me_done = true;
            boot.early_servers.take()
        });
        if let Some(servers) = early {
            self.on_servers(fx, servers);
        }
    }

    fn me_failed(&mut self, fx: &mut Effects, error: &ApiError) {
        if error.is_pending_deletion() {
            // The session stays (held) for the restore screen; Restore
            // starts the load over.
            return;
        }
        if self.me().is_some() {
            // A cached session: a 401 signs out (and wipes the snapshot);
            // anything else keeps the cached view up, offline.
            if !error.is_unauthorized() {
                self.refreshing = false;
            }
            if matches!(error, ApiError::Network(_)) {
                // The connection strip says it ("Offline", "Reconnecting");
                // the raw error never reaches the header.
                return self.set_status(fx, "");
            }
            return self.fail(fx, error);
        }
        if unreachable(error) && self.session.is_some() {
            // Offline at launch keeps the stored session (DesktopLogin.tsx:95
            // "unreachable"): the cold load waits for the network and asks
            // again, instead of showing sign-in.
            return self.retry_boot_later(fx, error);
        }
        self.session = None;
        self.boot = None;
        self.pending = Pending::default();
        self.set_phase(fx, Phase::SignedOut);
        // On a 401 this ends the session and clears the stored token.
        self.fail(fx, error);
    }

    /// `me` could not be reached at launch: keep booting, say whether the
    /// device is offline (the cold load's "Waiting for network"), and ask
    /// again after a backoff.
    fn retry_boot_later(&mut self, fx: &mut Effects, error: &ApiError) {
        let Some(session) = self.session.as_ref().map(|s| s.id) else {
            return;
        };
        let boot = self.boot.get_or_insert_with(Boot::default);
        boot.retries += 1;
        let retries = boot.retries;
        self.set_link(fx, retries, error.is_offline());
        fx.push(Effect::Later {
            delay: boot_backoff(retries),
            input: Box::new(Input::BootRetry { session }),
        });
    }

    fn on_boot_retry(&mut self, fx: &mut Effects, session: SessionId) {
        let booting = self
            .session
            .as_ref()
            .is_some_and(|s| s.id == session && s.me.is_none());
        if !booting || self.boot.is_none() || self.pending.me.is_some() {
            return;
        }
        self.pending.me = self.http(fx, ApiRequest::Me);
        let servers_ok = self
            .boot
            .as_ref()
            .is_some_and(|b| matches!(b.early_servers, Some(Ok(_))));
        if !servers_ok && self.pending.servers.is_none() {
            if let Some(boot) = &mut self.boot {
                boot.early_servers = None;
            }
            self.pending.servers = self.http(fx, ApiRequest::Servers);
        }
    }

    /// The strip's Retry: a new gateway connection now (the old one and
    /// its backoff go), keeping what the strip says until it answers.
    fn retry_gateway(&mut self, fx: &mut Effects) {
        let Some((session, _)) = self.signed_in() else {
            return;
        };
        // Refused until the account is restored.
        if self.deletion.held {
            return;
        }
        if session.gateway.ready {
            return;
        }
        // A fresh id for the new connection: events the old one queued
        // (a late `Reconnecting { attempt: 6 }`) no longer match it.
        let id = SessionId(self.next_id());
        let Some(session) = self.session.as_mut() else {
            return;
        };
        session.id = id;
        let offline = session.gateway.offline;
        let token = session.token.clone();
        let user_id = session
            .me
            .as_ref()
            .map(|me| me.id.clone())
            .unwrap_or_default();
        fx.push(Effect::GatewayConnect {
            session: id,
            token,
            user_id,
        });
        self.set_link(fx, 0, offline);
    }

    fn on_servers(&mut self, fx: &mut Effects, result: Result<Vec<Server>, ApiError>) {
        if let Some(boot) = &mut self.boot {
            if !boot.me_done {
                boot.early_servers = Some(result);
                return;
            }
        }
        match result {
            Ok(servers) => self.apply_servers(fx, servers),
            Err(error) => self.chain_failed(fx, &error),
        }
    }

    fn apply_servers(&mut self, fx: &mut Effects, servers: Vec<Server>) {
        // The call's server was on the old list and is not on the new one.
        let lost = self
            .voice
            .as_ref()
            .map(|call| call.server_id.clone())
            .filter(|id| {
                self.servers.iter().any(|s| &s.id == id) && !servers.iter().any(|s| &s.id == id)
            });
        self.select_servers(fx, servers);
        if let Some(server_id) = lost {
            self.leave_voice_in(fx, &server_id);
        }
        self.prefetch_trees(fx);
    }

    /// Every other server's channel tree, for its unread pill.
    fn prefetch_trees(&mut self, fx: &mut Effects) {
        let wanted: Vec<String> = self
            .servers
            .iter()
            .map(|s| s.id.clone())
            .filter(|id| Some(id) != self.active_server.as_ref())
            .filter(|id| !self.pending.trees.values().any(|pending| pending == id))
            .collect();
        for server_id in wanted {
            let request = ApiRequest::Channels {
                server_id: server_id.clone(),
            };
            if let Some(id) = self.http(fx, request) {
                self.pending.trees.insert(id, server_id);
            }
        }
    }

    fn select_servers(&mut self, fx: &mut Effects, servers: Vec<Server>) {
        self.servers = servers;
        self.sync_servers(fx);
        self.persist(fx, CacheWrite::Servers(self.servers.clone()));
        let keep = self
            .active_server
            .clone()
            .filter(|id| self.servers.iter().any(|s| &s.id == id));
        match keep {
            // Revalidating the cached server: its channels were requested
            // with everything else, so only its name can have changed.
            // Home stays where it is.
            Some(id) if self.refreshing || self.home => {
                let name = self.active_server_name();
                fx.view(ViewUpdate::ActiveServer { id, name });
            }
            None if self.home => {
                // The server behind Home went away: the next one takes its
                // place without leaving Home.
                self.active_server = self.servers.first().map(|s| s.id.clone());
                let id = self.active_server.clone().unwrap_or_default();
                let name = self.active_server_name();
                fx.view(ViewUpdate::ActiveServer { id, name });
                self.sync_members(fx);
            }
            Some(id) => self.select_server(fx, id),
            None => match self.servers.first().map(|s| s.id.clone()) {
                Some(first) => self.select_server(fx, first),
                None => {
                    self.clear_route(fx);
                    self.finish_boot(fx);
                }
            },
        }
    }

    /// No server is left (a cached one went away): clear what showed it.
    fn clear_route(&mut self, fx: &mut Effects) {
        if self.active_server.take().is_none() {
            return;
        }
        fx.view(ViewUpdate::ActiveServer {
            id: String::new(),
            name: String::new(),
        });
        self.tree_server = None;
        self.sync_tree(fx);
        self.pending.channels = None;
        self.clear_channel(fx);
        self.persist_route(fx);
    }

    /// No text channel is open (its log is kept warm).
    fn clear_channel(&mut self, fx: &mut Effects) {
        self.active_channel = None;
        self.stash_open_log();
        self.pending.page = None;
        fx.view(ViewUpdate::PageLoading(false));
        self.pending.older = None;
        self.seen_floor = None;
        self.seen_from = None;
        self.reset_reader(fx);
        self.emit_history(fx);
        self.emit_active_channel(fx, String::new(), String::new());
        self.emit_active_dm(fx);
        self.clear_typing(fx);
        if self.divider.take().is_some() {
            self.emit_unread(fx);
        }
        fx.messages(ViewDiff::Reset(Vec::new()));
    }

    fn select_server(&mut self, fx: &mut Effects, id: String) {
        if self.signed_in().is_none() {
            return;
        }
        if self.active_server.as_deref() != Some(id.as_str()) {
            self.close_voice_panel(fx);
        }
        self.leave_home(fx);
        // A DM does not carry over into the server: nothing is open until
        // its channels answer.
        if let Some(dm) = self.active_channel.clone().filter(|c| self.dm(c).is_some()) {
            self.gateway_send(fx, Self::channel_frame(GatewayOp::ChannelUnsubscribe, &dm));
            self.clear_channel(fx);
        }
        self.active_server = Some(id.clone());
        fx.view(ViewUpdate::ActiveServer {
            id: id.clone(),
            name: self.active_server_name(),
        });
        self.persist_route(fx);
        self.request_members(fx, &id);
        // A tree already loaded shows at once with its channel; the fetch
        // below revalidates it (`on_channels` keeps the open channel).
        let known = self.channels.contains_key(&id);
        if known {
            self.show_known_server(fx, &id);
        }
        let request = ApiRequest::Channels {
            server_id: id.clone(),
        };
        let reason = if known {
            HttpReason::Revalidate
        } else {
            HttpReason::Open
        };
        self.pending.channels = self.http_for(fx, request, reason).map(|req| (req, id));
    }

    /// A server's members, once per session; dispatches keep them current.
    fn request_members(&mut self, fx: &mut Effects, server_id: &str) {
        let asked = self.pending.members.values().any(|s| s == server_id);
        if asked || self.members.contains_key(server_id) {
            return;
        }
        let request = ApiRequest::Members {
            server_id: server_id.to_owned(),
        };
        if let Some(id) = self.http(fx, request) {
            self.pending.members.insert(id, server_id.to_owned());
        }
    }

    fn on_channels(
        &mut self,
        fx: &mut Effects,
        server_id: String,
        result: Result<ApiResponse, ApiError>,
    ) {
        let response = match result {
            Ok(ApiResponse::Channels(response)) => response,
            Ok(other) => return self.chain_failed(fx, &unexpected(&other)),
            Err(error) => return self.chain_failed(fx, &error),
        };
        let list = ServerChannels::new(response);
        // A refetch of the shown server (e.g. after GUILD_UPDATE) keeps the
        // open channel while it is still one of its text channels.
        let kept = self
            .active_channel
            .as_deref()
            .and_then(|id| list.get(id))
            .filter(|c| c.channel_type == ChannelType::Text)
            .map(|c| (c.id.clone(), c.name.clone()));
        let first_text = self
            .remembered_channel(&server_id, &list)
            .or_else(|| list.first_text().map(|c| c.id.clone()));
        let same_tree = self.tree_server.as_deref() == Some(server_id.as_str());
        self.forget_lost_channels(&server_id, &list);
        let tree = list.to_response();
        self.persist(
            fx,
            CacheWrite::Channels {
                server_id: server_id.clone(),
                tree,
            },
        );
        self.channels.insert(server_id.clone(), list);
        self.tree_server = Some(server_id);
        if same_tree {
            self.sync_tree(fx);
        } else {
            self.reset_tree(fx);
        }
        self.sync_subscriptions(fx);
        if self.home {
            // A tree that answered after Home opened: kept, not shown.
            return self.finish_boot(fx);
        }
        let wanted = self
            .wanted_channel
            .take()
            .filter(|id| self.find_channel(id).is_some());
        if let Some(id) = wanted {
            self.select_channel(fx, &id);
            return self.finish_boot(fx);
        }
        if let Some((id, name)) = kept {
            // Only the name and permissions can have changed; the
            // messages stay.
            self.emit_active_channel(fx, id, name);
            return self.finish_boot(fx);
        }
        match first_text {
            Some(channel) => self.select_channel(fx, &channel),
            None => {
                self.clear_channel(fx);
                self.persist_route(fx);
                self.finish_boot(fx);
            }
        }
    }

    fn select_channel(&mut self, fx: &mut Effects, id: &str) {
        if self.signed_in().is_none() {
            return;
        }
        if self.dm(id).is_some() {
            return self.select_dm(fx, id);
        }
        let Some(channel) = self.find_channel(id) else {
            return;
        };
        let kind = channel.channel_type;
        let name = channel.name.clone();
        if matches!(kind, ChannelType::Dm | ChannelType::Other) {
            return;
        }
        // A server channel leaves Home.
        self.leave_home(fx);
        match kind {
            ChannelType::Voice => {
                self.open_voice_panel(fx, id);
                // A jump to one of its messages opens its chat
                // (useChatPageLogic.ts `navigate-channel`).
                let jumping = self
                    .panels
                    .jump
                    .wanted
                    .as_ref()
                    .is_some_and(|(channel, _)| channel == id);
                if jumping {
                    self.show_voice_chat(fx, true);
                }
            }
            _ => self.open_text(fx, id, name),
        }
    }

    /// Opens a text channel or a DM: subscribe, an empty list, the page.
    fn open_text(&mut self, fx: &mut Effects, id: &str, name: String) {
        self.close_voice_panel(fx);
        self.open_messages(fx, id, name, true);
    }

    /// The active channel becomes `id` (a text channel, a DM, or a voice
    /// channel's chat): subscribe, an empty list, the page. `recent`: it
    /// goes on the switcher's Recent list.
    fn open_messages(&mut self, fx: &mut Effects, id: &str, name: String, recent: bool) {
        fx.push(Effect::SwitchMark {
            channel_id: id.to_owned(),
            source: None,
            rows: 0,
        });
        let previous = self.active_channel.replace(id.to_owned());
        if let Some(previous) = previous.as_deref().filter(|p| *p != id) {
            self.gateway_send(
                fx,
                Self::channel_frame(GatewayOp::ChannelUnsubscribe, previous),
            );
        }
        // The list on screen is kept warm for a return. The open channel
        // chosen again loads afresh, as before.
        if previous.as_deref() == Some(id) {
            self.messages = None;
        } else {
            self.stash_open_log();
        }
        self.pending.older = None;
        self.seen_floor = None;
        self.seen_from = None;
        self.reset_reader(fx);
        // Where the list lands is the UI's to report once it has rows.
        self.at_bottom = false;
        self.open_focused = self.focused;
        if self.divider.take().is_some() {
            self.emit_unread(fx);
        }
        let name_for_recent = name.clone();
        self.emit_active_channel(fx, id.to_owned(), name);
        self.emit_active_dm(fx);
        self.clear_typing(fx);
        if recent {
            self.remember_channel(fx, id);
        }
        // Warm: its rows at once, then (unless fresh) the page revalidates
        // them through `on_page`'s row diff. Otherwise an empty list, the
        // window kept on disk if there is one, and the page.
        self.pending.prefetch.retain(|_, (ch, ..)| ch != id);
        let warm = self.open_warm(fx, id);
        if warm.is_none() {
            // A jump, say: from here on live events reach only the open list.
            self.warm.remove(id);
            self.messages = Some(MessageLog::new(id));
            self.open_confirmed = (0, 0);
            self.disk_shown = false;
            self.open_at_end = false;
            fx.messages(ViewDiff::Reset(Vec::new()));
        }
        self.emit_history(fx);
        self.persist_route(fx);
        self.gateway_send(fx, Self::channel_frame(GatewayOp::ChannelSubscribe, id));
        match warm {
            Some(true) => {
                self.pending.page = None;
                self.open_at_end = false;
                fx.view(ViewUpdate::PageLoading(false));
            }
            Some(false) => self.load_page_for(fx, id, HttpReason::Revalidate, false),
            None => {
                self.load_page_for(fx, id, HttpReason::Open, true);
                self.load_window(fx, id);
            }
        }
        // The open channel stops showing as unread.
        self.sync_badges(fx);
        self.sync_members(fx);
        if recent {
            self.emit_recent(fx, id, name_for_recent);
        }
    }

    /// The switcher's Recent list (CommandMenu.tsx `recordRecentTarget`):
    /// recorded here, once both the open channel and the open DM are set,
    /// so a DM never lands under the server it was opened from or the
    /// other way round.
    fn emit_recent(&self, fx: &mut Effects, id: &str, name: String) {
        let (server_id, server_name) = if self.active_dm().is_some() {
            ("@me".to_owned(), String::new())
        } else {
            (
                self.active_server.clone().unwrap_or_default(),
                self.active_server_name(),
            )
        };
        if server_id.is_empty() || id.is_empty() {
            return;
        }
        fx.view(ViewUpdate::Recent(RecentTarget {
            server_id,
            channel_id: id.to_owned(),
            name,
            voice: false,
            server_name,
        }));
    }

    /// Fetches the newest page of a channel; the result replaces the list.
    fn load_page(&mut self, fx: &mut Effects, channel_id: &str) {
        let reason = if self.messages.as_ref().is_some_and(|l| !l.is_empty()) {
            HttpReason::Revalidate
        } else {
            HttpReason::Open
        };
        self.load_page_for(fx, channel_id, reason, true);
    }

    /// [`Self::load_page`]; `loading`: the list shows its skeleton until
    /// the page answers (never over rows already on screen).
    fn load_page_for(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        reason: HttpReason,
        loading: bool,
    ) {
        let request = ApiRequest::Messages {
            channel_id: channel_id.to_owned(),
            before: None,
        };
        if let Some(log) = self.messages.as_mut().filter(|l| !l.has_more_after) {
            log.remember_end(false);
        }
        self.page_asked_ms = self.now_ms.unwrap_or(0);
        self.pending.page = self
            .http_for(fx, request, reason)
            .map(|req| (req, channel_id.to_owned()));
        fx.view(ViewUpdate::PageLoading(
            loading && self.pending.page.is_some(),
        ));
    }

    /// A failed or disjoint latest page must not take a reader out of
    /// history. Only a row from before the gap can anchor this side of it.
    fn keep_before_gap(
        &mut self,
        fx: &mut Effects,
        channel: &str,
        page: &[Message],
        events: &[Dispatch],
    ) -> bool {
        let Some(log) = self
            .messages
            .as_mut()
            .filter(|l| l.channel_id == channel && !l.has_more_after)
        else {
            return false;
        };
        let Some(edge) = &log.newer_cursor else {
            return false;
        };
        let covered = |m: &Message| edge.covers(m) && !page_events::created(events, &m.id);
        let top = self.panels.jump.top.as_deref().and_then(|id| log.get(id));
        if self.at_bottom
            || !top.is_some_and(|m| !is_pending(m) && edge.covers(m))
            || page.iter().any(covered)
        {
            return false;
        }
        let beyond: Vec<_> = log
            .iter()
            .rev()
            .filter(|m| !is_pending(m) && !edge.covers(m))
            .map(|m| m.id.clone())
            .collect();
        log.has_more_after = true;
        log.refresh_gap = true;
        for id in beyond {
            self.hide_row(fx, &id);
        }
        if let Some(last) = page.last() {
            self.bump_last_message(channel, &last.created_at);
        }
        self.sync_gap_divider(fx);
        self.sync_badges(fx);
        self.emit_history(fx);
        self.finish_boot(fx);
        true
    }

    fn on_page(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        result: Result<ApiResponse, ApiError>,
        events: Vec<Dispatch>,
    ) {
        fx.view(ViewUpdate::PageLoading(false));
        // A failed open must not replay its link on a later refresh.
        if !matches!(result, Ok(ApiResponse::Messages(_))) {
            self.panels.jump.wanted.take_if(|(id, _)| id == channel_id);
        }
        let Page {
            messages,
            has_more_before,
        } = match result {
            Ok(ApiResponse::Messages(page)) => page,
            Ok(other) => {
                self.keep_before_gap(fx, channel_id, &[], &events);
                self.chain_failed(fx, &unexpected(&other));
                self.page_status = true;
                return;
            }
            Err(error) if error.is_unauthorized() => return self.chain_failed(fx, &error),
            Err(error) => {
                if unreachable(&error) || matches!(error, ApiError::Decode(_)) {
                    self.keep_before_gap(fx, channel_id, &[], &events);
                }
                if self.boot.take().is_some() {
                    self.set_phase(fx, Phase::Ready);
                }
                // A channel opened by id or link that is gone (404) or not
                // ours (403) says so in the web's words (api-errors.ts);
                // server text never reaches the screen, and a network
                // failure is the connection strip's to say.
                let copy = match error {
                    ApiError::Network(_) => String::new(),
                    _ => crate::settings::describe_api_error(&error, "open this channel"),
                };
                self.set_status(fx, copy);
                self.page_status = true;
                return;
            }
        };
        if self.active_channel.as_deref() != Some(channel_id) {
            return;
        }
        // The channel shown now loaded: a failed page's error (the gone
        // channel the cache opened first) no longer applies.
        if self.page_status {
            self.set_status(fx, "");
        }
        if has_more_before && self.keep_before_gap(fx, channel_id, &messages, &events) {
            return self.after_page_jump(fx, channel_id);
        }
        // A refetch of what is on screen (the cached window, or a refetch
        // after a reconnect) changes only the rows that differ. A jump's
        // window is replaced whole.
        let shown = self.messages.as_ref().is_some_and(|log| {
            log.channel_id == channel_id && !log.is_empty() && !log.has_more_after
        });
        let before = if shown {
            self.message_rows()
        } else {
            Vec::new()
        };
        let old = self.messages.take();
        let mut log = MessageLog::new(channel_id);
        log.has_more_before = has_more_before;
        // A refetch keeps the older pages already loaded, when they join
        // up with this page: it overlaps them, or does not start after
        // their newest message. A page entirely newer than what was kept
        // (more than a page arrived since) leaves a gap: those rows go.
        if let Some(old) = old.as_ref().filter(|_| shown && has_more_before) {
            for message in warm::older_kept(old, &messages, &events) {
                log.upsert(message.clone());
                log.has_more_before = old.has_more_before;
            }
        }
        let kept = log.len();
        self.open_confirmed = (self.gateway_generation, self.page_asked_ms);
        self.disk_shown = false;
        for message in messages {
            self.remember_author(&message);
            log.upsert(message);
        }
        if !self.connected {
            log.remember_end(true);
        }
        log.merge_events(events, old.as_ref(), kept);
        // Sends still in flight (or failed) stay at the end.
        let mut outgoing: Vec<&Outgoing> = self
            .outbox
            .values()
            .filter(|o| o.message.channel_id == channel_id)
            .collect();
        outgoing.sort_by(|a, b| a.message.created_at.cmp(&b.message.created_at));
        for o in outgoing {
            if log.get(&o.message.id).is_none() {
                log.upsert(o.message.clone());
            }
        }
        if let Some(newest) = log.iter().rev().find(|m| !is_pending(m)) {
            let at = newest.created_at.clone();
            self.bump_last_message(channel_id, &at);
        }
        // Where the channel was left (useChatArea.ts restore), unless a
        // jump into it waits: a saved message in this page lands at the top
        // (the newest one: the end), one outside it loads its window, and
        // the end ("BOTTOM") in a focused window shows no divider (the
        // channel is read once the list says it is there).
        let jumping = self
            .panels
            .jump
            .wanted
            .as_ref()
            .is_some_and(|(channel, _)| channel == channel_id);
        let mut restore = String::new();
        let mut around = None;
        let mut at_end = false;
        if !shown && !jumping {
            match self.scroll_positions.get(channel_id).map(String::as_str) {
                Some(SCROLL_BOTTOM) => at_end = true,
                Some(id) if log.get(id).is_some() => {
                    let newest = log.iter().rev().find(|m| !is_pending(m));
                    if newest.is_some_and(|m| m.id == id) {
                        at_end = true;
                    } else {
                        restore = id.to_owned();
                    }
                }
                Some(id) => around = Some(id.to_owned()),
                None => {}
            }
        }
        // A complete page can remove the row the banner points to.
        if !has_more_before
            && self
                .divider
                .as_ref()
                .is_some_and(|d| log.get(&d.message_id).is_none())
        {
            self.divider = None;
            self.emit_unread(fx);
        }
        // With unread messages the divider goes above the first one after
        // the read mark (useChatArea.ts), cached rows on screen or not.
        let placed = match &self.divider {
            Some(_) => false,
            None if (at_end || (shown && self.open_at_end)) && self.in_view_since_open() => false,
            None => {
                self.divider = self.divider_for(&log);
                self.divider.is_some()
            }
        };
        // Where cached rows landed counts for their own refetch only.
        self.open_at_end = false;
        if self.seen_floor.is_none() {
            self.seen_floor = log
                .iter()
                .rev()
                .find(|m| !is_pending(m))
                .map(|m| m.created_at.clone());
        }
        if let Some(id) = around {
            // The saved window replaces this page: the list stays empty
            // (the skeleton) until it lands, so the newest page never
            // paints first (the web shows nothing until then). An empty
            // log that does not reach the end takes no live rows and is
            // not cached; a failed window loads this page again.
            let mut held = MessageLog::new(channel_id);
            held.has_more_after = true;
            self.messages = Some(held);
            fx.view(ViewUpdate::PageLoading(true));
            if placed {
                self.emit_unread(fx);
            }
            if !std::mem::replace(&mut self.first_page_shown, true) {
                fx.push(Effect::StartupMark("messages shown"));
            }
            self.finish_boot(fx);
            self.emit_history(fx);
            self.sync_badges(fx);
            // A position a jump left highlights again (`wasJump`).
            return self.load_around(fx, channel_id, &id, true);
        }
        self.messages = Some(log);
        let rows = self.message_rows();
        if shown {
            for diff in view::ordered_diff(&before, &rows) {
                fx.messages(diff);
            }
        } else {
            fx.push(Effect::SwitchMark {
                channel_id: channel_id.to_owned(),
                source: Some(SwitchSource::Cold),
                rows: rows.len(),
            });
            fx.view(ViewUpdate::ScrollRestore(restore));
            fx.messages(ViewDiff::Reset(rows));
        }
        if placed {
            self.emit_unread(fx);
            if shown {
                // The cached rows had landed at the end: land on it again
                // and hear where the list is before marking it read.
                self.at_bottom = false;
                fx.view(ViewUpdate::Reland);
            }
        }
        self.persist_messages(fx);
        if !std::mem::replace(&mut self.first_page_shown, true) {
            fx.push(Effect::StartupMark("messages shown"));
        }
        self.finish_boot(fx);
        self.emit_history(fx);
        self.sync_badges(fx);
        self.on_seen(fx, false);
        self.after_page_jump(fx, channel_id);
    }

    /// Asks for the page before the oldest loaded message.
    fn load_older(&mut self, fx: &mut Effects) {
        if self.pending.older.is_some() || self.pending.page.is_some() || self.refreshing_rows() {
            return;
        }
        let Some(log) = self.messages.as_ref().filter(|l| l.has_more_before) else {
            return;
        };
        let Some(first) = log.iter().find(|m| !is_pending(m)) else {
            return;
        };
        let channel_id = log.channel_id.clone();
        let request = ApiRequest::Messages {
            channel_id: channel_id.clone(),
            before: Some(format!("{}|{}", first.created_at, first.id)),
        };
        self.pending.older = self.http(fx, request).map(|id| (id, channel_id));
        self.emit_history(fx);
    }

    /// Whether an older page is loading and whether there are more, for
    /// the list's next ask.
    fn emit_history(&self, fx: &mut Effects) {
        fx.view(ViewUpdate::History {
            loading: self.pending.older.is_some() || self.refreshing_rows(),
            more: self.messages.as_ref().is_some_and(|l| l.has_more_before),
        });
    }

    /// Every answer ends the loading state, whatever it was.
    fn on_older(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        result: Result<ApiResponse, ApiError>,
    ) {
        self.apply_older(fx, channel_id, result);
        self.emit_history(fx);
    }

    /// An older page goes in at the top as one insert; the old first row
    /// may regroup under it.
    fn apply_older(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        result: Result<ApiResponse, ApiError>,
    ) {
        let page = match result {
            Ok(ApiResponse::Messages(page)) => page,
            Ok(_) => return,
            Err(error) if error.is_unauthorized() => return self.fail(fx, &error),
            // Scrolling up again retries.
            Err(_) => return,
        };
        if self
            .messages
            .as_ref()
            .is_none_or(|l| l.channel_id != channel_id)
        {
            return;
        }
        for message in &page.messages {
            self.remember_author(message);
        }
        let old_first = self.message_row_at(0);
        let Some(log) = self.messages.as_mut() else {
            return;
        };
        let added = log.prepend(page.messages);
        // A page with nothing new would ask for the same cursor again.
        log.has_more_before = page.has_more_before && added > 0;
        if added == 0 {
            return;
        }
        let rows: Vec<MessageRow> = (0..added).filter_map(|i| self.message_row_at(i)).collect();
        fx.messages(ViewDiff::Insert { at: 0, rows });
        if let (Some(old), Some(row)) = (old_first, self.message_row_at(added)) {
            let roles = old.changed(&row);
            if !roles.is_empty() {
                fx.messages(ViewDiff::Update {
                    at: added,
                    row,
                    roles,
                });
            }
        }
    }

    /// Shows the message at once as a pending row, then posts it with its
    /// nonce; the echo (or the answer) takes the row's place.
    fn send(
        &mut self,
        fx: &mut Effects,
        content: &str,
        reply_to_id: Option<String>,
        nonce: String,
        sent_at: String,
    ) {
        let Some(channel_id) = self.active_channel.clone() else {
            return;
        };
        if self.signed_in().is_none() || nonce.is_empty() || self.outbox.contains_key(&nonce) {
            return;
        }
        let (attachments, ids, nsfw) = self.take_ready_uploads(&channel_id);
        if content.is_empty() && attachments.is_empty() {
            return;
        }
        // An attachments-only message sends a single space (useMessageInput.ts).
        let content = if content.is_empty() { " " } else { content };
        if self.queue_send(
            fx,
            content,
            reply_to_id,
            nonce.clone(),
            sent_at,
            attachments,
        ) {
            if let Some(out) = self.outbox.get_mut(&nonce) {
                out.attachment_ids = ids;
                out.nsfw_ids = nsfw;
            }
            self.sync_uploads(fx);
            self.post(fx, &nonce);
        }
    }

    /// A toast's Reply. The open channel takes the composer's path (its
    /// pending row shows at once); any other channel is posted to directly,
    /// and the gateway echo brings the message wherever it shows.
    fn toast_reply(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        message_id: String,
        content: &str,
        nonce: String,
        sent_at: String,
    ) {
        if channel_id.is_empty()
            || content.is_empty()
            || nonce.is_empty()
            || self.signed_in().is_none()
            || self.outbox.contains_key(&nonce)
        {
            return;
        }
        let reply_to_id = Some(message_id).filter(|id| !id.is_empty());
        if self.active_channel.as_deref() == Some(channel_id) {
            if self.queue_send(fx, content, reply_to_id, nonce.clone(), sent_at, Vec::new()) {
                self.post(fx, &nonce);
            }
            return;
        }
        let request = ApiRequest::SendMessage {
            channel_id: channel_id.to_owned(),
            content: content.to_owned(),
            reply_to_id,
            nonce: nonce.clone(),
            attachment_ids: Vec::new(),
            nsfw_attachment_ids: Vec::new(),
        };
        if let Some(id) = self.http(fx, request) {
            self.pending.sends.insert(id, nonce.clone());
            self.pending.toast_replies.insert(nonce, content.to_owned());
        }
    }

    /// A toast's Mark as read (ChatPageClient.tsx `handleMarkRead`): the
    /// channel's unread notifications, then the channel itself.
    fn toast_mark_read(&mut self, fx: &mut Effects, channel_id: &str) {
        if channel_id.is_empty() || self.signed_in().is_none() {
            return;
        }
        let ids: Vec<String> = self
            .notifications
            .iter()
            .filter(|n| n.channel_id.as_deref() == Some(channel_id))
            .map(|n| n.id.clone())
            .collect();
        if !ids.is_empty() {
            self.notifications.retain(|n| !ids.contains(&n.id));
            self.inbox_read(Some(&ids));
            let _ = self.http(fx, ApiRequest::MarkNotificationsRead { ids });
        }
        if self.active_channel.as_deref() == Some(channel_id) {
            self.release_read_hold();
            self.set_divider(fx, None);
        }
        self.mark_read(fx, channel_id, None);
        self.sync_badges(fx);
    }

    fn mark_server_read(&mut self, fx: &mut Effects, server_id: &str) {
        if server_id.is_empty() || self.signed_in().is_none() {
            return;
        }
        let unread: Vec<String> = self
            .channels
            .get(server_id)
            .map(|list| {
                list.channels
                    .iter()
                    // One with a Mark unread in flight turns unread again.
                    .filter(|c| self.has_unread(&c.id) || self.pending.marks.contains_key(&c.id))
                    .map(|c| c.id.clone())
                    .collect()
            })
            .unwrap_or_default();
        for channel_id in &unread {
            self.mark_read(fx, channel_id, None);
        }
        let ids: Vec<String> = self
            .notifications
            .iter()
            .filter(|n| n.server_id.as_deref() == Some(server_id))
            .map(|n| n.id.clone())
            .collect();
        if !ids.is_empty() {
            self.notifications.retain(|n| !ids.contains(&n.id));
            self.inbox_read(Some(&ids));
            let _ = self.http(fx, ApiRequest::MarkNotificationsRead { ids });
        }
        self.sync_badges(fx);
    }

    /// The pending row and its outbox entry; `false` when nothing is open.
    fn queue_send(
        &mut self,
        fx: &mut Effects,
        content: &str,
        reply_to_id: Option<String>,
        nonce: String,
        sent_at: String,
        attachments: Vec<yap_protocol::rest::Attachment>,
    ) -> bool {
        let Some(channel_id) = self.active_channel.clone() else {
            return false;
        };
        let Some((_, me)) = self.signed_in() else {
            return false;
        };
        if nonce.is_empty() || self.outbox.contains_key(&nonce) {
            return false;
        }
        let me = me.clone();
        // A send from a jump's window goes back to the newest page, where
        // its row shows (the web appends it to the window instead).
        if self.detached() {
            self.jump_to_present(fx);
        }
        let reply_to_id = reply_to_id.filter(|id| !id.is_empty());
        let reply_to = reply_to_id
            .as_deref()
            .and_then(|id| self.messages.as_ref()?.get(id))
            .map(|parent| ReplyTo {
                id: parent.id.clone(),
                content: parent.content.chars().take(200).collect(),
                author_id: Some(parent.author_id.clone()),
                author: parent.author.as_deref().cloned(),
                attachment_count: i64::try_from(parent.attachments.len()).unwrap_or(0),
            });
        let message = Message {
            id: pending_id(&nonce),
            channel_id,
            author_id: me.id.clone(),
            author: Some(me.into()),
            content: content.to_owned(),
            reply_to_id,
            reply_to: reply_to.map(Box::new),
            is_pinned: false,
            created_at: sent_at,
            updated_at: None,
            attachments,
            reactions: Vec::new(),
            embeds: Vec::new(),
            nonce: Some(nonce.clone()),
            content_revision: None,
            kind: None,
            call: None,
            reply_count: 0,
        };
        self.outbox.insert(
            nonce.clone(),
            Outgoing {
                message: message.clone(),
                failed: false,
                attachment_ids: Vec::new(),
                nsfw_ids: Vec::new(),
                gif: None,
            },
        );
        self.upsert_if_open(fx, message);
        true
    }

    fn post(&mut self, fx: &mut Effects, nonce: &str) {
        let Some(out) = self.outbox.get(nonce) else {
            return;
        };
        // A GIF pick registers its attachment first; that answer posts.
        if out.gif.is_some() {
            return self.upload_gif(fx, nonce);
        }
        let request = ApiRequest::SendMessage {
            channel_id: out.message.channel_id.clone(),
            content: out.message.content.clone(),
            reply_to_id: out.message.reply_to_id.clone(),
            nonce: nonce.to_owned(),
            attachment_ids: out.attachment_ids.clone(),
            nsfw_attachment_ids: out.nsfw_ids.clone(),
        };
        if let Some(id) = self.http(fx, request) {
            self.pending.sends.insert(id, nonce.to_owned());
        }
    }

    fn set_send_failed(&mut self, fx: &mut Effects, nonce: &str, failed: bool) {
        let at: Vec<usize> = self.position_of(&pending_id(nonce)).into_iter().collect();
        self.touch_rows(fx, &at, |state| {
            if let Some(out) = state.outbox.get_mut(nonce) {
                out.failed = failed;
            }
        });
    }

    fn retry_send(&mut self, fx: &mut Effects, nonce: &str) {
        if self.outbox.get(nonce).is_some_and(|o| o.failed) {
            self.set_send_failed(fx, nonce, false);
            self.post(fx, nonce);
        }
    }

    fn on_sent(&mut self, fx: &mut Effects, nonce: &str, result: Result<ApiResponse, ApiError>) {
        let toast_reply = self.pending.toast_replies.remove(nonce);
        match result {
            Ok(ApiResponse::Sent(Some(message))) => {
                self.record_page_event(&Dispatch::MessageCreate(message.clone()));
                let (channel, at) = (message.channel_id.clone(), message.created_at.clone());
                self.upsert_if_open(fx, *message);
                self.on_own_message(fx, &channel, &at);
            }
            // An odd body: the gateway echo still reconciles the row.
            Ok(_) => {}
            Err(error) if error.is_unauthorized() => self.fail(fx, &error),
            // A DM closed by a block: the message never will go, so its row
            // leaves (no Retry) and the composer says why.
            Err(error) if super::blocks::dm_refusal(&error).is_some() => {
                if let Some(outgoing) = self.outbox.remove(nonce) {
                    let channel_id = outgoing.message.channel_id;
                    self.remove_row(fx, &pending_id(nonce));
                    self.note_dm_refusal(fx, &channel_id, &error);
                } else if toast_reply.is_some() {
                    // The server's sentence names the person for the setting.
                    if let Some(block) = super::blocks::dm_refusal(&error) {
                        let notice = super::blocks::block_sentence(&error)
                            .map_or_else(|| block.notice(""), str::to_owned);
                        fx.view(ViewUpdate::Notice(notice));
                    }
                }
            }
            Err(_) if self.outbox.contains_key(nonce) => self.set_send_failed(fx, nonce, true),
            // A toast reply to a channel that is not open has no row to
            // mark failed: say so, with the text.
            Err(_) => {
                if let Some(text) = toast_reply {
                    fx.view(ViewUpdate::Notice(format!("{TOAST_REPLY_FAILED} {text}")));
                }
            }
        }
    }

    // A thread reply can be edited before the channel list has loaded it.
    fn edit_target(&self, id: &str) -> Option<&Message> {
        self.messages
            .as_ref()
            .and_then(|log| log.get(id))
            .or_else(|| self.thread_message(id))
    }

    /// Edits one of our messages in place at once; the answer confirms it
    /// and a failure puts the saved text back.
    fn edit_message(&mut self, fx: &mut Effects, id: &str, content: &str) {
        let Some((_, me)) = self.signed_in() else {
            return;
        };
        let me = me.id.clone();
        let Some(original) = self
            .edit_target(id)
            .filter(|m| m.author_id == me && !is_pending(m))
            .cloned()
        else {
            return;
        };
        if content.is_empty() || content == original.content {
            return;
        }
        if let Some(edit) = self.pending.edit_of(id) {
            content.clone_into(&mut edit.text);
        } else {
            self.send_edit(fx, original, content.to_owned());
        }
    }

    fn send_edit(&mut self, fx: &mut Effects, saved: Message, text: String) {
        let request = ApiRequest::EditMessage {
            channel_id: saved.channel_id.clone(),
            message_id: saved.id.clone(),
            content: text.clone(),
        };
        if let Some(request) = self.http(fx, request) {
            let sent = text.clone();
            let edit = EditFlight { saved, sent, text };
            self.pending.edits.insert(request, edit);
        }
    }

    fn on_edited(
        &mut self,
        fx: &mut Effects,
        edit: EditFlight,
        result: Result<ApiResponse, ApiError>,
    ) {
        let EditFlight {
            mut saved,
            sent,
            text,
        } = edit;
        let mut wanted = text != sent;
        match result {
            Err(error) if error.is_unauthorized() => return self.fail(fx, &error),
            Err(_) => {
                // Edited back to the saved text: nothing is left to say.
                wanted &= text != saved.content;
                if !wanted && text != saved.content {
                    fx.view(ViewUpdate::Notice(EDIT_FAILED.to_owned()));
                }
            }
            Ok(ApiResponse::Edited(Some(patch))) if patch.content.is_some() => {
                // A page asked before this answer can still land with the old text.
                self.record_page_event(&Dispatch::MessagePatch(patch.clone()));
                take_patch(&mut saved, &patch);
            }
            // An odd body: the server took the text all the same.
            Ok(_) => {
                saved.content = sent;
                let created = saved.created_at.clone();
                saved.updated_at.get_or_insert(created);
            }
        }
        if wanted {
            let channel = saved.channel_id.clone();
            self.send_edit(fx, saved, text);
            // No row changes: the disk still takes the text saved now.
            let open = self.messages.as_ref();
            if open.is_some_and(|log| log.channel_id == channel) {
                return self.persist_messages(fx);
            }
            return self.persist_warm(fx, &channel);
        }
        // A kept list of another channel's pins is stale now.
        let kept = &mut self.panels.pins_cache;
        kept.retain(|_, list| list.iter().all(|m| m.id != saved.id));
        self.each_copy(fx, &saved.channel_id, &saved.id, |row| {
            copy_text(row, &saved);
            true
        });
    }

    /// Rows can come back with the server's text during an edit: from a
    /// broadcast, a page, a thread or a cache. Notes it when it is newer, and
    /// keeps the user's text shown.
    fn hold_edits(&mut self, fx: &mut Effects) {
        let requests: Vec<RequestId> = self.pending.edits.keys().copied().collect();
        for request in requests {
            let Some(EditFlight { saved, text, .. }) = self.pending.edits.get_mut(&request) else {
                continue;
            };
            let (channel, id, text) = (saved.channel_id.clone(), saved.id.clone(), text.clone());
            let warm = self.warm.get(&channel).map(|entry| &entry.log);
            let logs = [self.messages.as_ref(), warm, Some(&self.panels.thread.log)];
            let rows = logs.into_iter().flatten().filter_map(|log| log.get(&id));
            let deleted = self.pending.deletes.values().map(|(message, _)| message);
            let pins = self.panels.pins.load.ready().into_iter().flatten();
            // Before any row changes: a disk write takes `saved`.
            for row in rows.chain(deleted.chain(pins).filter(|m| m.id == id)) {
                if row.content_revision.unwrap_or(0) > saved.content_revision.unwrap_or(0) {
                    copy_text(saved, row);
                }
            }
            self.each_copy(fx, &channel, &id, |row| {
                if row.content == text {
                    return false;
                }
                row.content.clone_from(&text);
                // Shows "(edited)" until the server's time arrives.
                row.updated_at.get_or_insert_with(|| row.created_at.clone());
                true
            });
        }
    }

    /// Changes every loaded copy of a message in place: the open list, the
    /// thread, a warm channel, the pins, and a delete or an unpin that may still
    /// be refused. `change` says whether it changed the row.
    fn each_copy(
        &mut self,
        fx: &mut Effects,
        channel: &str,
        id: &str,
        mut change: impl FnMut(&mut Message) -> bool,
    ) {
        // Changed on a copy: a look alone must not touch the warm cache.
        let open = self.messages.as_ref().and_then(|log| log.get(id));
        let warm = || self.warm.get(channel)?.log.get(id);
        if let Some(mut row) = open.or_else(warm).cloned() {
            if change(&mut row) {
                self.upsert_if_open(fx, row);
            }
        }
        let thread = &mut self.panels.thread.log;
        if thread.get_mut(id).is_some_and(&mut change) {
            self.panels.thread_dirty = true;
        }
        if let view::Load::Ready(pins) = &mut self.panels.pins.load {
            if let Some(pin) = pins.iter_mut().find(|pin| pin.id == id) {
                self.panels.pins_dirty |= change(pin);
            }
        }
        for (message, _) in self.pending.deletes.values_mut() {
            if message.id == id {
                change(message);
            }
        }
        for op in self.panels.pending.values_mut() {
            if let super::threads::PanelOp::SetPin { message, .. } = op {
                if message.id == id {
                    change(message);
                }
            }
        }
    }

    /// `removeEmbeds`: clears the previews of one of our messages for
    /// everyone. The row clears at once; the web keeps it cleared even when
    /// the request fails (no `MESSAGE_UPDATE` then), and so does this.
    fn remove_embeds(&mut self, fx: &mut Effects, id: &str) {
        let Some((_, me)) = self.signed_in() else {
            return;
        };
        let me = me.id.clone();
        let Some(log) = &self.messages else { return };
        let Some(original) = log
            .get(id)
            .filter(|m| m.author_id == me && !is_pending(m) && !m.embeds.is_empty())
        else {
            return;
        };
        let channel_id = original.channel_id.clone();
        let patch = MessagePatch {
            id: id.to_owned(),
            channel_id: Some(channel_id.clone()),
            content: None,
            updated_at: None,
            embeds: Some(Vec::new()),
            content_revision: log.embed_revision(original),
        };
        self.apply_patch(fx, &patch);
        let _ = self.http(
            fx,
            ApiRequest::RemoveEmbeds {
                channel_id,
                message_id: id.to_owned(),
            },
        );
    }

    /// Deletes one of our messages: the row goes at once and comes back if
    /// the server refuses.
    fn delete_message(&mut self, fx: &mut Effects, id: &str) {
        let Some((_, me)) = self.signed_in() else {
            return;
        };
        let me = me.id.clone();
        // Our own, or anyone's with MANAGE_MESSAGES (messages.ts DELETE);
        // a thread reply the open list has not loaded too.
        let manage = self.can_manage_messages();
        let Some(message) = self
            .messages
            .as_ref()
            .and_then(|log| log.get(id))
            .or_else(|| self.thread_message(id))
            .filter(|m| (manage || m.author_id == me) && !is_pending(m))
            .cloned()
        else {
            return;
        };
        self.pending.drop_waiting_edit(id);
        let listed = self.remove_row(fx, id).is_some();
        if listed {
            self.persist_messages(fx);
        }
        if self.drop_thread_copy(id) && !listed {
            // The list's copy would have moved its parent's count.
            self.bump_reply_count(fx, message.reply_to_id.as_deref(), -1);
        }
        let request = ApiRequest::DeleteMessage {
            channel_id: message.channel_id.clone(),
            message_id: id.to_owned(),
        };
        if let Some(request) = self.http(fx, request) {
            self.pending.deletes.insert(request, (message, listed));
        }
    }

    fn on_deleted(
        &mut self,
        fx: &mut Effects,
        (message, listed): (Message, bool),
        result: Result<ApiResponse, ApiError>,
    ) {
        match result {
            Ok(_) => {}
            Err(error) if error.is_unauthorized() => self.fail(fx, &error),
            Err(_) => {
                if self.put_back_thread_copy(&message) && !listed {
                    self.bump_reply_count(fx, message.reply_to_id.as_deref(), 1);
                }
                if listed {
                    self.insert_row_sorted(fx, message);
                }
                fx.view(ViewUpdate::Notice(DELETE_FAILED.to_owned()));
            }
        }
    }

    fn apply_patch(&mut self, fx: &mut Effects, patch: &MessagePatch) {
        let active = self.active_channel.as_deref();
        if patch.channel_id.is_some() && patch.channel_id.as_deref() != active {
            return;
        }
        if self.position_of(&patch.id).is_none() {
            self.warm_patch(fx, patch);
        }
        self.patch_thread_copy(patch);
        let Some(at) = self.position_of(&patch.id) else {
            return;
        };
        let before = [self.message_row_at(at), self.message_row_at(at + 1)];
        if let Some(log) = &mut self.messages {
            log.patch(patch);
        }
        self.emit_message_changes(fx, at, before);
        self.persist_messages(fx);
    }

    fn remember_author(&mut self, message: &Message) {
        if let Some(author) = &message.author {
            self.names
                .insert(author.id.clone(), author.label().to_owned());
        }
    }

    /// Upserts into the open channel (by id, so the POST answer and the
    /// gateway echo of the same message end up as one row). Our own send
    /// coming back takes its pending row's place (chat-reducer.ts). A
    /// channel kept warm takes it at its newest end.
    fn upsert_if_open(&mut self, fx: &mut Effects, message: Message) {
        let nonce = message.nonce.clone().filter(|_| !is_pending(&message));
        if let Some(nonce) = nonce.filter(|n| self.outbox.contains_key(n)) {
            let stand_in = pending_id(&nonce);
            let at = self.position_of(&stand_in);
            // Read while the row still counts as pending, so the diff says so.
            let before = at.map(|at| [self.message_row_at(at), self.message_row_at(at + 1)]);
            self.outbox.remove(&nonce);
            if let (Some(at), Some(before)) = (at, before) {
                let replaced = self
                    .messages
                    .as_mut()
                    .and_then(|log| log.replace(&stand_in, message.clone()));
                if replaced.is_some() {
                    self.emit_message_changes(fx, at, before);
                    self.persist_messages(fx);
                    return;
                }
                // The real row is already here: drop the stand-in.
                self.remove_row(fx, &stand_in);
            }
        }
        let open = self.messages.as_ref();
        let Some(log) = open.filter(|log| log.channel_id == message.channel_id) else {
            return self.warm_upsert(fx, message);
        };
        let before = log
            .position(&message.id)
            .map(|i| [self.message_row_at(i), self.message_row_at(i + 1)]);
        let parent = message.reply_to_id.clone();
        // A jump's window does not reach the end: a new message belongs to
        // a page it has not loaded yet.
        if before.is_none() && log.has_more_after {
            // The row is not loaded, but a loaded parent's count is.
            self.bump_reply_count(fx, parent.as_deref(), 1);
            return;
        }
        let Some(log) = &mut self.messages else {
            return;
        };
        let at = log.upsert(message);
        self.persist_messages(fx);
        match before {
            Some(before) => self.emit_message_changes(fx, at, before),
            None => {
                if let Some(row) = self.message_row_at(at) {
                    fx.messages(ViewDiff::Insert {
                        at,
                        rows: vec![row],
                    });
                }
                self.bump_reply_count(fx, parent.as_deref(), 1);
            }
        }
    }

    // Gateway

    /// (Re)subscribes the gateway to what is on screen.
    fn sync_subscriptions(&self, fx: &mut Effects) {
        // Every server (chat-gateway.ts): presence, member and profile
        // events fan out to a server's subscribers.
        for server in &self.servers {
            let subscribe = ServerSubscribe {
                server_id: server.id.clone(),
            };
            self.gateway_send(fx, frame(GatewayOp::ServerSubscribe, &subscribe));
        }
        if let Some(channel) = &self.active_channel {
            self.gateway_send(
                fx,
                Self::channel_frame(GatewayOp::ChannelSubscribe, channel),
            );
        }
        // No voice presence here: the room is the roster's source of truth
        // (realtime/VOICE_ROSTER.md), so a fresh gateway session needs no
        // op 33 to keep us in anyone's sidebar.
    }

    fn on_gateway(&mut self, fx: &mut Effects, session: SessionId, event: GatewayEvent) {
        let Some(current) = self.session.as_mut().filter(|s| s.id == session) else {
            return;
        };
        // Capture the edge before an HTTP confirmation can arrive offline.
        // A resume replays the gap, but cannot settle an earlier failed refresh.
        {
            let logs = self.messages.iter_mut().chain(self.warm.logs_mut());
            match event {
                GatewayEvent::Closed | GatewayEvent::Reconnecting { .. }
                    if current.gateway.ready =>
                {
                    logs.for_each(|log| log.remember_end(true))
                }
                GatewayEvent::Ready if current.gateway.was_ready => {
                    logs.for_each(|log| log.remember_end(false))
                }
                GatewayEvent::Ready | GatewayEvent::Resumed => {
                    for log in logs {
                        if log
                            .newer_cursor
                            .as_ref()
                            .is_some_and(|edge| edge.on_disconnect)
                        {
                            log.newer_cursor = None;
                        }
                    }
                }
                _ => {}
            }
        }
        match event {
            GatewayEvent::Ready => {
                current.gateway.ready = true;
                // A fresh session: an op 36 of the old one is lost.
                self.calls.initiating = None;
                // A ring still up is sent again, as a new one.
                if let Some(ring) = self.calls.ring.as_mut() {
                    ring.old_session = true;
                }
                let reconnect = std::mem::replace(&mut current.gateway.was_ready, true);
                self.set_connected(fx, true);
                self.set_link(fx, 0, false);
                // A fresh gateway session starts online: say otherwise.
                self.send_status(fx);
                // And with no activity: what we play is restated (the
                // end of this input sends it).
                self.activity_socket_changed();
                self.sync_subscriptions(fx);
                self.expect_voice_rosters(fx);
                self.quiet_voice_joins(fx);
                self.flush_preview_clear(fx);
                // A push registration that failed tries again.
                self.sync_push(fx);
                // Every warm log needs its refetch from here on: events of
                // the old session may be lost.
                self.gateway_generation += 1;
                // A fresh session after a drop (Resume failed or was not
                // possible): events during the gap are lost, so refetch what
                // is on screen, and the shown server's members (the DM list
                // comes with the unread state).
                if reconnect {
                    if let Some(channel) = self.active_channel.clone() {
                        self.refresh_window(fx, &channel);
                    }
                    self.load_unread(fx);
                    if let Some(server) = self.active_server.clone() {
                        self.refetch_members(fx, &server);
                    }
                    self.forget_volatile_caches();
                }
            }
            GatewayEvent::Resumed => {
                current.gateway.ready = true;
                current.gateway.was_ready = true;
                // The Resume replays missed frames before Resumed, so a
                // CALL_RINGING for our op 36 has been taken up by now: one
                // still awaited was lost with the old socket, and waiting on
                // would take up a later call another device of ours places
                // in that DM.
                self.calls.initiating = None;
                // The old socket's activity went with it: restated below.
                self.activity_socket_changed();
                self.set_connected(fx, true);
                self.set_link(fx, 0, false);
                // The server restored the old subscriptions and voice
                // presence; resend the subscriptions anyway, since switches
                // made while offline were not sent (they are idempotent).
                self.sync_subscriptions(fx);
                self.expect_voice_rosters(fx);
                self.quiet_voice_joins(fx);
                self.flush_preview_clear(fx);
            }
            GatewayEvent::Closed => {
                current.gateway.ready = false;
                // A call we started stays ours: a Resume replays its
                // CALL_RINGING if the server took the op 36 (see Resumed).
                self.activity_socket_changed();
                self.set_connected(fx, false);
            }
            GatewayEvent::Reconnecting { attempt, offline } => {
                // Also before the first ready (a launch from the cache with
                // no network): the shell is up, so the strip says why.
                current.gateway.ready = false;
                if self.connected {
                    self.set_connected(fx, false);
                }
                self.set_link(fx, attempt, offline);
            }
            GatewayEvent::SessionExpired => {
                self.forget_user(fx);
                self.end_session(fx, false);
                fx.push(Effect::ClearToken);
                self.set_status(fx, SESSION_ENDED);
            }
            GatewayEvent::PendingDeletion => self.hold_for_deletion(fx),
            GatewayEvent::Dispatch(dispatch) => self.on_dispatch(fx, dispatch),
        }
    }

    fn on_dispatch(&mut self, fx: &mut Effects, dispatch: Dispatch) {
        let active = self.active_channel.clone().unwrap_or_default();
        self.record_page_event(&dispatch);
        let dispatch = self.pending.hear_reaction(dispatch);
        self.panels_dispatch(&dispatch);
        match dispatch {
            Dispatch::MessageCreate(message) => self.on_message_create(fx, *message),
            Dispatch::MessagePatch(patch) => {
                // Also when no copy of the row is loaded.
                if let Some(edit) = self.pending.edit_of(&patch.id) {
                    take_patch(&mut edit.saved, &patch);
                }
                if patch.channel_id.as_deref() == Some(active.as_str()) {
                    self.apply_patch(fx, &patch);
                } else {
                    self.warm_patch(fx, &patch);
                }
            }
            Dispatch::ReadStateUpdate(read) => self.on_read_state_update(fx, read),
            Dispatch::NotificationCreate(notification) => {
                self.inbox_created(&notification);
                self.sync_extras(fx);
                let known = self.notifications.iter().any(|n| n.id == notification.id);
                if known {
                    return;
                }
                fx.view(ViewUpdate::Sound(Sound::Notification));
                let message_id = notification.message_id.as_deref().unwrap_or_default();
                let channel_id = notification.channel_id.as_deref().unwrap_or_default();
                if !self.toasted.contains(message_id)
                    && shell::should_notify(
                        channel_id,
                        self.active_channel.as_deref(),
                        self.focused,
                    )
                {
                    let toast = shell::notification_toast(&notification);
                    self.toasted.note(&toast.message_id);
                    self.emit_toast(fx, toast);
                }
                if !notification.is_read {
                    self.notifications.push(*notification);
                    if self.focused && self.at_bottom {
                        self.read_seen_mentions(fx, false);
                    }
                    self.sync_badges(fx);
                }
            }
            Dispatch::NotificationsRead(read) => {
                self.inbox_read(read.ids.as_deref().filter(|_| !read.all));
                match read.ids {
                    Some(ids) if !read.all => self.notifications.retain(|n| !ids.contains(&n.id)),
                    _ => self.notifications.clear(),
                }
                self.sync_badges(fx);
            }
            Dispatch::NotificationsClear => {
                self.inbox_cleared();
                self.notifications.clear();
                self.sync_badges(fx);
            }
            Dispatch::ReactionAdd(event) => self.on_reaction_event(fx, &event, true),
            Dispatch::ReactionRemove(event) => self.on_reaction_event(fx, &event, false),
            Dispatch::MessageDelete(delete) => {
                self.pending.drop_waiting_edit(&delete.id);
                let reactions = self.pending.reactions.values_mut();
                for change in reactions.filter(|c| c.message_id == delete.id) {
                    change.next = None;
                }
                let here = delete.channel_id.as_deref().is_none_or(|c| c == active);
                let Some(at) = self
                    .messages
                    .as_ref()
                    .filter(|_| here)
                    .and_then(|log| log.position(&delete.id))
                else {
                    return self.warm_delete(fx, delete.channel_id.as_deref(), &delete.id);
                };
                // The row below moves up into `at` and may regroup.
                let below = self.message_row_at(at + 1);
                let removed = self
                    .messages
                    .as_mut()
                    .and_then(|log| log.remove(&delete.id));
                fx.messages(ViewDiff::Remove { at, count: 1 });
                self.emit_message_changes(fx, at, [below, None]);
                let parent = removed.and_then(|(_, message)| message.reply_to_id);
                self.bump_reply_count(fx, parent.as_deref(), -1);
                self.persist_messages(fx);
            }
            Dispatch::TypingStart(typing) => {
                let me = self.me().map(|me| me.id.as_str()).unwrap_or_default();
                // Someone we blocked types unseen.
                let blocked =
                    super::blocks::has_blocked(&self.friends.relationships, &typing.user_id);
                if typing.channel_id == active && typing.user_id != me && !blocked {
                    self.typing_generation += 1;
                    let generation = self.typing_generation;
                    let user_id = typing.user_id;
                    match self.typing.iter_mut().find(|t| t.user_id == user_id) {
                        Some(typer) => typer.generation = generation,
                        None => {
                            let name = self.user_name(&user_id);
                            self.typing.push(Typer {
                                user_id: user_id.clone(),
                                name,
                                generation,
                            });
                        }
                    }
                    self.emit_typing(fx);
                    fx.view(ViewUpdate::TypingPing);
                    fx.push(Effect::Later {
                        delay: TYPING_TIMEOUT,
                        input: Box::new(Input::TypingExpired {
                            user_id,
                            generation,
                        }),
                    });
                }
            }
            Dispatch::GuildUpdate(server) => self.on_guild_update(fx, *server),
            Dispatch::GuildDelete(delete) => self.on_guild_delete(fx, &delete.id),
            Dispatch::ChannelUpdate(update) => self.on_channel_update(fx, *update),
            Dispatch::ChannelDelete(delete) => self.on_channel_delete(fx, delete),
            Dispatch::ServersChanged => {
                if self.signed_in().is_some() {
                    self.pending.servers = self.http(fx, ApiRequest::Servers);
                }
            }
            Dispatch::VoiceChannelStates(states) => {
                // The whole picture: no check pending is needed.
                self.voice_roster_check += 1;
                self.voice_confirmed.clear();
                let mut started = std::collections::HashMap::new();
                for (id, members) in &states.voice_states {
                    let at = earliest_start(
                        states.voice_started_at.get(id),
                        self.voice_started_at.get(id).copied(),
                        members,
                    );
                    if let Some(at) = at {
                        started.insert(id.clone(), at);
                    }
                }
                self.voice_started_at = started;
                let next: std::collections::HashMap<String, Vec<Occupant>> = states
                    .voice_states
                    .into_iter()
                    .filter(|(_, members)| !members.is_empty())
                    .map(|(id, members)| {
                        let occupants = self.occupants_from(&id, members);
                        (id, occupants)
                    })
                    .collect();
                // A snapshot: the join cards up lose whoever left.
                for channel in self.voice_joins.channels() {
                    let prev = self.occupant_ids(&channel);
                    let now = next.get(&channel).cloned().unwrap_or_default();
                    self.voice_join_roster(fx, &channel, &prev, &now, true);
                }
                self.voice_channels = next.into_iter().collect();
                self.sync_voice_channels(fx);
                self.sync_standby(fx);
                self.sync_calls(fx);
            }
            Dispatch::VoiceChannelState(update) => {
                let me = self.me().map(|me| me.id.clone()).unwrap_or_default();
                let sound = {
                    let prev = self
                        .voice_channels
                        .get(&update.channel_id)
                        .into_iter()
                        .flatten()
                        .map(|o| o.user_id.as_str());
                    let next = update.members.iter().map(|m| m.user_id.as_str());
                    shell::voice_presence_sound(prev, next, &me)
                };
                if let Some(sound) = sound {
                    fx.view(ViewUpdate::Sound(sound));
                }
                if update.members.is_empty() {
                    self.voice_started_at.remove(&update.channel_id);
                } else if let Some(at) = earliest_start(
                    update.started_at.as_ref(),
                    self.voice_started_at.get(&update.channel_id).copied(),
                    &update.members,
                ) {
                    self.voice_started_at.insert(update.channel_id.clone(), at);
                }
                self.voice_confirmed.insert(update.channel_id.clone());
                let prev = self.occupant_ids(&update.channel_id);
                if update.members.is_empty() {
                    self.voice_channels.remove(&update.channel_id);
                } else {
                    let occupants = self.occupants_from(&update.channel_id, update.members);
                    self.voice_channels
                        .insert(update.channel_id.clone(), occupants);
                }
                let next = self
                    .voice_channels
                    .get(&update.channel_id)
                    .cloned()
                    .unwrap_or_default();
                self.voice_join_roster(fx, &update.channel_id, &prev, &next, false);
                self.sync_voice_channels(fx);
                self.sync_standby(fx);
                self.sync_calls(fx);
            }
            Dispatch::PresenceUpdate(update) => {
                if update.status == "offline" {
                    self.on_call_peer_offline(fx, &update.user_id);
                }
                let user_id = update.user_id.clone();
                self.on_presence(fx, update);
                // Only the open board's owner and their party change it.
                if self.board_watches(&user_id) {
                    self.sync_board(fx);
                }
            }
            Dispatch::PresenceList(list) => self.on_presence_list(fx, list),
            Dispatch::MemberAdd(add) => self.on_member_add(fx, *add),
            Dispatch::MemberRemove(remove) => self.on_member_remove(fx, remove),
            Dispatch::MemberUpdate(update) => self.on_member_update(fx, update),
            Dispatch::DmCreate(dm) => self.add_dm(fx, *dm),
            Dispatch::MessagePin(message) => {
                let id = message.id.clone();
                self.on_pin_dispatch(fx, &id, true, Some(*message));
            }
            Dispatch::MessageUnpin(unpin) => self.on_pin_dispatch(fx, &unpin.id, false, None),
            Dispatch::ProfileUpdate(update) => {
                self.on_friend_profile(&update);
                self.on_profile_update(fx, &update);
                // A call member's seat wears their new look.
                let in_call = self
                    .voice
                    .as_ref()
                    .is_some_and(|c| c.identities.contains_key(&update.user_id));
                if in_call {
                    self.refresh_voice_identities(true);
                    self.sync_voice_channels(fx);
                }
            }
            Dispatch::RelationshipAdd(relationship) => {
                let user_id = relationship.user.id.clone();
                self.on_relationship_add(*relationship);
                self.stale_relationship_profiles(fx, &user_id);
            }
            Dispatch::RelationshipRemove(remove) => {
                self.on_relationship_remove(&remove.user_id);
                self.stale_relationship_profiles(fx, &remove.user_id);
            }
            Dispatch::CallRing(ring) => self.on_call_ring(fx, ring),
            Dispatch::CallRinging(ringing) => self.on_call_ringing(fx, ringing),
            Dispatch::CallRingStop(stop) => self.on_call_ring_stop(fx, stop),
            Dispatch::BoardUpdate(update) => self.on_board(
                fx,
                super::board::BoardCommand::Updated {
                    user_id: update.user_id,
                    version: update.version,
                    data: update.data,
                },
            ),
            Dispatch::NotifySettings(setting) => self.on_notify_setting(fx, setting),
        }
    }

    /// As on the web (#562), read someone else's message only at the
    /// focused end of the visible chat. Our own send still marks it read
    /// while away. Incoming messages while unfocused extend the divider.
    fn on_message_create(&mut self, fx: &mut Effects, mut message: Message) {
        self.remember_author(&message);
        let channel = message.channel_id.clone();
        if self.find_channel(&channel).is_none()
            && self.dm(&channel).is_none()
            && self.pending.dms.is_none()
        {
            self.pending.dms = self.http(fx, ApiRequest::Dms);
        }
        let at = message.created_at.clone();
        let mine = self.me().is_some_and(|me| me.id == message.author_id);
        // The other person wrote in a DM whose "who can DM you" setting
        // refused us: the server now lets us reply, so the composer opens.
        if !mine
            && self.friends.dm_refusals.get(&channel) == Some(&super::blocks::DmBlock::NotAccepting)
        {
            self.friends.dm_refusals.remove(&channel);
            self.emit_active_dm(fx);
        }
        // Typers are the open channel's: a post elsewhere leaves them.
        let here = self.active_channel.as_deref() == Some(channel.as_str());
        if here && self.typing.iter().any(|t| t.user_id == message.author_id) {
            self.typing.retain(|t| t.user_id != message.author_id);
            self.emit_typing(fx);
        }
        self.bump_last_message(&channel, &at);
        let open = self
            .messages
            .as_ref()
            .is_some_and(|log| log.channel_id == channel && log.get(&message.id).is_none());
        // useChatArea.ts: a knock for someone else's message in the open
        // channel, focused or not, unless it is muted or set to nothing.
        if open
            && !mine
            && !notification_levels::silences_channel_sounds(self.notify_effective(&channel))
        {
            fx.view(ViewUpdate::Sound(Sound::Message));
        }
        // chat-gateway.ts: a server message that does not mention you
        // toasts unless you are looking at its channel; mentions toast
        // through their notification.
        let targets_me = self
            .me()
            .is_some_and(|me| shell::targets_user(&message, me));
        // A plain message notifies only where the level is all and it is
        // not muted (notification-levels.ts `shouldNotify`).
        if self.dm(&channel).is_none()
            && !mine
            && !targets_me
            && notification_levels::should_notify(self.notify_effective(&channel), false)
            && shell::should_notify(&channel, self.active_channel.as_deref(), self.focused)
        {
            let (name, server) = self
                .channel_and_server(&channel)
                .map_or((None, None), |(name, server)| (Some(name), server));
            let mut toast = shell::message_toast(&message, name, server);
            toast.server_id = self.server_of(&channel).unwrap_or_default();
            self.toasted.note(&toast.message_id);
            self.emit_toast(fx, toast);
        }
        // Across a refresh gap the badge can advance immediately, but
        // the divider belongs to the first unread row we page back in.
        if open
            && !mine
            && !self.focused
            && !self.messages.as_ref().is_some_and(|log| log.refresh_gap)
        {
            match self.divider.as_mut().filter(|d| !d.locked) {
                Some(divider) => {
                    divider.count += 1;
                    divider.banner = true;
                    self.emit_unread(fx);
                }
                None => {
                    let divider = Divider {
                        message_id: message.id.clone(),
                        count: 1,
                        banner: true,
                        locked: false,
                    };
                    self.set_divider(fx, Some(divider));
                }
            }
        }
        // A reply sent from the thread can be edited there before its echo.
        if let Some(known) = self.thread_message(&message.id) {
            keep_newer_text(&mut message, known);
        }
        self.upsert_if_open(fx, message);
        if here && !mine {
            self.on_seen(fx, false);
        } else if mine {
            self.on_own_message(fx, &channel, &at);
        }
        self.sync_badges(fx);
    }

    /// Our message is on the server: it reads the open channel up to itself,
    /// and ends a Mark unread. The POST answer and the echo both say so, and
    /// the echo can come again: only the first one acts.
    fn on_own_message(&mut self, fx: &mut Effects, channel: &str, at: &str) {
        let known = self.own_sent.get(channel);
        if known.is_some_and(|sent| !is_after(at, sent)) {
            return;
        }
        self.own_sent.insert(channel.to_owned(), at.to_owned());
        let here = self.active_channel.as_deref() == Some(channel);
        if here && !self.detached() && !self.restoring() && self.chat_on_screen() {
            self.bump_last_message(channel, at);
            self.mark_read(fx, channel, Some(at));
            // Something newer than our message keeps its banner.
            if !self.has_unread(channel) {
                self.drop_banner(fx, true);
            }
        }
    }

    // Read states, notifications, members

    fn on_read_states(&mut self, fx: &mut Effects, result: Result<ApiResponse, ApiError>) {
        let states = match result {
            Ok(ApiResponse::ReadStates(states)) => states,
            Ok(_) => return,
            Err(error) => return self.fail(fx, &error),
        };
        // Marks made while it was in flight are newer: keep the later one.
        for read in states.read_states {
            let mut newer = self
                .read_states
                .get(&read.channel_id)
                .is_none_or(|mine| is_after(&read.last_read_at, mine));
            if let Some(flight) = self.pending.marks.get_mut(&read.channel_id) {
                newer &= !flight.unread_waits();
                if flight
                    .saved
                    .as_ref()
                    .is_none_or(|s| is_after(&read.last_read_at, s))
                {
                    flight.saved = Some(read.last_read_at.clone());
                }
            }
            if newer {
                self.read_states.insert(read.channel_id, read.last_read_at);
            }
        }
        for last in states.last_messages {
            self.bump_last_message(&last.channel_id, &last.last_message_at);
        }
        self.place_divider(fx);
        self.sync_badges(fx);
        self.on_seen(fx, false);
    }

    fn on_notifications(&mut self, fx: &mut Effects, result: Result<ApiResponse, ApiError>) {
        let list = match result {
            Ok(ApiResponse::Notifications(list)) => list,
            Ok(_) => return,
            Err(error) => return self.fail(fx, &error),
        };
        // Live ones that arrived meanwhile stay.
        let live = std::mem::take(&mut self.notifications);
        self.notifications = list.into_iter().filter(|n| !n.is_read).collect();
        for n in live {
            if !self.notifications.iter().any(|known| known.id == n.id) {
                self.notifications.push(n);
            }
        }
        if self.focused
            && self.at_bottom
            && self.pending.page.is_none()
            && self.pending.read_states.is_none()
            && !self.detached()
        {
            self.read_seen_mentions(fx, false);
        }
        self.sync_badges(fx);
    }

    fn on_members(
        &mut self,
        fx: &mut Effects,
        server_id: String,
        result: Result<ApiResponse, ApiError>,
    ) {
        let members = match result {
            Ok(ApiResponse::Members(members)) => members,
            Ok(_) => return,
            Err(error) => {
                self.fail(fx, &error);
                // The ask is over: a card holding a row for the roles lets go.
                self.emit_profile(fx);
                return;
            }
        };
        for member in &members {
            let user = &member.user;
            self.names
                .entry(user.id.clone())
                .or_insert_with(|| user.label().to_owned());
        }
        // Author names take their role colour once the members are known.
        let before = self.message_rows();
        self.members.insert(server_id, members);
        let rows = self.message_rows();
        for diff in view::ordered_diff(&before, &rows) {
            fx.messages(diff);
        }
        // Whoever voice listed before this list landed now has a picture.
        let listed = self.resolve_pending_avatars();
        self.refresh_voice_identities(true);
        if listed || self.voice.is_some() {
            self.sync_voice_channels(fx);
        }
        self.sync_members(fx);
        self.emit_profile(fx);
    }

    /// Another server's tree: kept for its unread pill (and shown if it is
    /// the tree on screen).
    fn on_tree(
        &mut self,
        fx: &mut Effects,
        server_id: String,
        result: Result<ApiResponse, ApiError>,
    ) {
        let response = match result {
            Ok(ApiResponse::Channels(response)) => response,
            Ok(_) => return,
            Err(error) if error.is_unauthorized() => return self.fail(fx, &error),
            Err(_) => return,
        };
        let list = ServerChannels::new(response);
        self.forget_lost_channels(&server_id, &list);
        let tree = list.to_response();
        self.persist(
            fx,
            CacheWrite::Channels {
                server_id: server_id.clone(),
                tree,
            },
        );
        self.channels.insert(server_id, list);
        self.sync_badges(fx);
    }

    fn on_marked(
        &mut self,
        fx: &mut Effects,
        id: RequestId,
        (channel, mark): (String, String),
        result: Result<ApiResponse, ApiError>,
    ) {
        match result {
            Ok(_) => self.mark_settled(fx, id, channel, Some(mark)),
            Err(error) if error.is_unauthorized() => self.fail(fx, &error),
            Err(_) => self.mark_settled(fx, id, channel, None),
        }
    }

    // Voice

    fn join_voice(&mut self, fx: &mut Effects, channel_id: String) {
        if self
            .voice
            .as_ref()
            .is_some_and(|c| c.channel_id == channel_id)
        {
            return;
        }
        let Some(server_id) = self.active_server.clone() else {
            return;
        };
        self.start_voice(fx, server_id, channel_id, None, None);
    }

    /// Joins a voice channel (or, with `room_slug`, a DM call's room),
    /// leaving any other call first; a standby held for it is promoted.
    fn start_voice(
        &mut self,
        fx: &mut Effects,
        server_id: String,
        channel_id: String,
        room_slug: Option<String>,
        move_grant: Option<String>,
    ) {
        let promoted = self.standby.take_if(|s| {
            s.channel_id == channel_id
                && s.server_id == server_id
                && room_slug.is_none()
                && move_grant.is_none()
        });
        self.leave_call(fx);
        if let Some(stale) = self.standby.take() {
            fx.push(Effect::Voice {
                call: stale.id,
                command: VoiceCommand::Leave,
            });
        }
        let Some((session, me)) = self.signed_in() else {
            return;
        };
        let dm = room_slug.is_some();
        let target = VoiceTarget {
            server_id: server_id.clone(),
            me_id: me.id.clone(),
            channel_id: channel_id.clone(),
            me_name: me.label().to_owned(),
            me_username: me.username.clone(),
            room_slug,
            move_grant: move_grant.clone(),
            standby: false,
        };
        let token = session.token.clone();
        self.voice_error.clear();
        let call = match promoted {
            Some(standby) => {
                fx.push(Effect::Voice {
                    call: standby.id,
                    command: VoiceCommand::Promote,
                });
                standby.id
            }
            None => {
                let call = CallId(self.next_id());
                fx.push(Effect::VoiceStart {
                    call,
                    token,
                    target,
                });
                call
            }
        };
        // The kept mic and deafen apply from the start.
        let prefs = self.voice_prefs;
        if prefs.muted {
            fx.push(Effect::Voice {
                call,
                command: VoiceCommand::SetMuted(true),
            });
        }
        if prefs.deafened {
            fx.push(Effect::Voice {
                call,
                command: VoiceCommand::SetDeafened(true),
            });
        }
        self.voice = Some(VoiceCall {
            id: call,
            server_id,
            channel_id,
            status: "Connecting".into(),
            roster: Vec::new(),
            identities: Default::default(),
            muted: prefs.muted,
            deafened: prefs.deafened,
            joined: false,
            watched: Default::default(),
            camera_wanted: false,
            camera: false,
            camera_error: String::new(),
            share_wanted: None,
            share: None,
            share_error: String::new(),
            share_preview: None,
            share_preview_clear: false,
            dm,
            move_grant,
            spatial: String::new(),
            room: None,
        });
        self.emit_voice(fx);
    }

    /// Leaves the call if it is in `server_id`, which this account lost. A DM
    /// or room call has no server.
    fn leave_voice_in(&mut self, fx: &mut Effects, server_id: &str) {
        if self
            .voice
            .as_ref()
            .is_some_and(|call| call.server_id == server_id)
        {
            self.leave_voice(fx);
        }
    }

    /// A user leave (STATE_MACHINE.md "Teardown"): a joined call plays the
    /// leave sound and sends the presence leave (op 34); one the room never
    /// answered just goes.
    fn leave_voice(&mut self, fx: &mut Effects) {
        self.leave_call(fx);
        self.sync_standby(fx);
        self.sync_calls(fx);
    }

    /// [`Self::leave_voice`] without re-deciding the standby (a join is
    /// about to start).
    fn leave_call(&mut self, fx: &mut Effects) {
        // The leave sound goes before the leave (auto-soundboard.ts).
        if let (Some(frame), Some(call)) = (self.apps_leave_frame(), self.voice.as_ref()) {
            fx.push(Effect::Voice {
                call: call.id,
                command: VoiceCommand::SendApp(frame),
            });
        }
        if let Some(call) = self.voice.take() {
            self.apps_call_ended(fx);
            self.calls_call_ended();
            if call.dm {
                self.dm_call_left(fx, &call.channel_id);
            }
            // A DM call plays its own end tone (DMCallRegion `handleLeave`).
            if call.joined && !call.dm {
                fx.view(ViewUpdate::Sound(Sound::Disconnect));
            }
            fx.push(Effect::Voice {
                call: call.id,
                command: VoiceCommand::Leave,
            });
            if call.joined && call.room.is_none() {
                self.gateway_send(fx, Self::voice_leave_frame(&call.channel_id));
            }
        }
        self.emit_voice(fx);
    }

    /// Joins a meeting room (RoomPageClient.tsx): signed in or not, under
    /// the name given, as the server's public room guest. Not a channel:
    /// no presence on the gateway, no standby, no apps.
    fn join_room(&mut self, fx: &mut Effects, slug: &str, name: &str) {
        let (Some(name), true) = (
            crate::rooms::guest_name(name),
            crate::rooms::is_room_slug(slug),
        ) else {
            return;
        };
        if self
            .voice
            .as_ref()
            .is_some_and(|c| c.room.as_deref() == Some(slug))
        {
            return;
        }
        self.leave_call(fx);
        if let Some(stale) = self.standby.take() {
            fx.push(Effect::Voice {
                call: stale.id,
                command: VoiceCommand::Leave,
            });
        }
        // A guest's admission carries no session; a signed-in user's room
        // admission does not use it either (the server admits both alike).
        let token = self
            .signed_in()
            .map_or_else(|| Token::new(""), |(session, _)| session.token.clone());
        let target = VoiceTarget {
            me_name: name.clone(),
            me_username: name,
            room_slug: Some(slug.to_owned()),
            ..VoiceTarget::default()
        };
        self.voice_error.clear();
        let call = CallId(self.next_id());
        fx.push(Effect::VoiceStart {
            call,
            token,
            target,
        });
        let prefs = self.voice_prefs;
        if prefs.muted {
            fx.push(Effect::Voice {
                call,
                command: VoiceCommand::SetMuted(true),
            });
        }
        if prefs.deafened {
            fx.push(Effect::Voice {
                call,
                command: VoiceCommand::SetDeafened(true),
            });
        }
        self.voice = Some(VoiceCall {
            id: call,
            server_id: String::new(),
            channel_id: super::state::room_channel(slug),
            status: "Connecting".into(),
            roster: Vec::new(),
            identities: Default::default(),
            muted: prefs.muted,
            deafened: prefs.deafened,
            joined: false,
            watched: Default::default(),
            camera_wanted: false,
            camera: false,
            camera_error: String::new(),
            share_wanted: None,
            share: None,
            share_error: String::new(),
            share_preview: None,
            share_preview_clear: false,
            dm: false,
            move_grant: None,
            spatial: String::new(),
            room: Some(slug.to_owned()),
        });
        self.emit_voice(fx);
    }

    /// Watches a share (or stops): the call pulls it and says so (op 106).
    fn watch_stream(&mut self, fx: &mut Effects, participant_id: String, watch: bool) {
        let Some(call) = self.voice.as_mut() else {
            return;
        };
        let changed = if watch {
            call.watched.insert(participant_id.clone())
        } else {
            call.watched.remove(&participant_id)
        };
        if changed {
            fx.push(Effect::Voice {
                call: call.id,
                command: VoiceCommand::Watch {
                    participant_id,
                    watch,
                },
            });
            self.sync_roster(fx);
        }
    }

    /// A share command in the call (SCREEN_SHARE.md: commands only change
    /// what is wanted; the call takes the steps). `change` updates the
    /// call's wanted share and names the command, if any.
    fn voice_share(
        &mut self,
        fx: &mut Effects,
        change: impl FnOnce(&mut VoiceCall) -> Option<VoiceCommand>,
    ) {
        let Some(call) = self.voice.as_mut() else {
            return;
        };
        let Some(command) = change(call) else {
            return;
        };
        fx.push(Effect::Voice {
            call: call.id,
            command,
        });
        self.emit_voice(fx);
    }

    /// The camera toggle: the call pushes it (or resumes its kept track),
    /// and reports back when it is on. A capture failure turns it off with
    /// the reason; a new toggle clears it.
    fn set_voice_camera(&mut self, fx: &mut Effects, on: bool, error: Option<String>) {
        let Some(call) = self.voice.as_mut() else {
            return;
        };
        let reason = error.unwrap_or_default();
        if call.camera_wanted == on && call.camera_error == reason {
            return;
        }
        call.camera_wanted = on;
        call.camera_error = reason;
        fx.push(Effect::Voice {
            call: call.id,
            command: VoiceCommand::SetCamera(on),
        });
        self.emit_voice(fx);
    }

    /// New mic and deafen: kept, stored, sent to the call and, once it is
    /// up, to the gateway.
    fn set_voice_prefs(&mut self, fx: &mut Effects, prefs: VoicePrefs) {
        if prefs == self.voice_prefs {
            return;
        }
        self.voice_prefs = prefs;
        self.persist(fx, CacheWrite::Voice(prefs));
        if let Some(call) = &mut self.voice {
            if call.muted != prefs.muted {
                call.muted = prefs.muted;
                fx.push(Effect::Voice {
                    call: call.id,
                    command: VoiceCommand::SetMuted(prefs.muted),
                });
            }
            if call.deafened != prefs.deafened {
                call.deafened = prefs.deafened;
                fx.push(Effect::Voice {
                    call: call.id,
                    command: VoiceCommand::SetDeafened(prefs.deafened),
                });
            }
        }
        self.emit_voice(fx);
    }

    /// Our share's still to the global gateway (useVoiceChannel.ts
    /// `pushStreamPreviewUpdate`): op 15 `stream_preview_url`, only when it
    /// changed, only while the share is live and the call joined; `None`
    /// clears one that was sent. A frame the gateway is not up for is not
    /// counted as sent, so the next still goes out.
    /// The `null` a share that ended while the gateway was down still owes.
    fn flush_preview_clear(&mut self, fx: &mut Effects) {
        let Some(call) = self.voice.as_mut().filter(|c| c.share_preview_clear) else {
            return;
        };
        call.share_preview_clear = false;
        let update = StreamPreviewUpdate {
            stream_preview_url: None,
        };
        self.gateway_send(fx, frame(GatewayOp::VoiceStateUpdate, &update));
    }

    fn send_share_preview(&mut self, fx: &mut Effects, url: Option<String>) {
        let ready = self.session.as_ref().is_some_and(|s| s.gateway.ready);
        // A meeting room's share is not the account's: no still on the
        // gateway (the room refuses it on its own socket too).
        let Some(call) = self.voice.as_mut().filter(|c| c.room.is_none()) else {
            return;
        };
        let url = url.filter(|url| call.joined && call.share.is_some() && view::is_still_url(url));
        if url.is_none() && !ready {
            // Ended while the gateway is down: forget the still now and
            // clear it once the gateway is back (Ready / Resumed).
            if call.share_preview.take().is_some() {
                call.share_preview_clear = true;
            }
            return;
        }
        if url == call.share_preview || !ready {
            return;
        }
        call.share_preview_clear = false;
        call.share_preview.clone_from(&url);
        let update = StreamPreviewUpdate {
            stream_preview_url: url,
        };
        self.gateway_send(fx, frame(GatewayOp::VoiceStateUpdate, &update));
    }

    fn on_voice(&mut self, fx: &mut Effects, call: CallId, update: VoiceUpdate) {
        if self.standby.as_ref().is_some_and(|s| s.id == call) {
            // Hidden until promoted: only its end matters.
            if matches!(update, VoiceUpdate::Ended(_)) {
                self.standby = None;
                fx.push(Effect::VoiceForget(call));
            }
            return;
        }
        let Some(current) = self.voice.as_mut().filter(|c| c.id == call) else {
            return;
        };
        match update {
            VoiceUpdate::Status(status) => current.status = status,
            VoiceUpdate::Roster(roster) => {
                current.roster = roster;
                self.refresh_voice_identities(false);
            }
            VoiceUpdate::Spatial(map) => current.spatial = map,
            VoiceUpdate::Camera { on, error } => {
                current.camera = on;
                if let Some(error) = error {
                    current.camera_wanted = false;
                    current.camera_error = error;
                }
            }
            VoiceUpdate::ShareStarted(share) => {
                fx.view(ViewUpdate::Sound(Sound::ScreenShareStart));
                current.share = Some(share);
            }
            VoiceUpdate::ShareUpdated(share) => current.share = Some(share),
            VoiceUpdate::SharePreview(url) => return self.send_share_preview(fx, Some(url)),
            VoiceUpdate::ShareEnded { stop_sound, error } => {
                if stop_sound {
                    fx.view(ViewUpdate::Sound(Sound::ScreenShareStop));
                }
                current.share = None;
                current.share_wanted = None;
                current.share_error = error.unwrap_or_default();
                self.send_share_preview(fx, None);
            }
            VoiceUpdate::Connected => {
                // `joined`: the connect sound and one presence join (op 33),
                // as the web sends once the room join completes. Mute and
                // deafen go on the room socket only (VOICE_ROSTER.md).
                // A DM call plays the call connect tone from its ring stop.
                if !std::mem::replace(&mut current.joined, true) && !current.dm {
                    fx.view(ViewUpdate::Sound(Sound::Connect));
                }
                let dm = current.dm;
                let join = Self::voice_join_frame(current).filter(|_| current.room.is_none());
                // The grant did its job (both tickets and this join).
                current.move_grant = None;
                self.gateway_send(fx, join);
                if dm {
                    self.dm_call_joined(fx);
                }
            }
            VoiceUpdate::Rejoined => {
                let join = Self::voice_join_frame(current).filter(|_| current.room.is_none());
                self.gateway_send(fx, join);
            }
            VoiceUpdate::Watched(watched) => current.watched = watched.into_iter().collect(),
            VoiceUpdate::PeerShareEnded(participant_id) => {
                return self.share_ended(fx, call, &participant_id);
            }
            VoiceUpdate::VoiceReady { participant_id } => {
                return self.on_apps_voice_ready(fx, participant_id);
            }
            VoiceUpdate::App { event, now_ms } => {
                return self.on_app_event(fx, *event, now_ms);
            }
            VoiceUpdate::Moved(moved) => return self.on_moved(fx, moved),
            VoiceUpdate::Stats(stats) => return self.on_call_stats(fx, *stats),
            VoiceUpdate::InboundStalled(stalled) => {
                return self.on_call_stalls(fx, Some(stalled), None);
            }
            VoiceUpdate::MicStalled(stalled) => {
                return self.on_call_stalls(fx, None, Some(stalled))
            }
            VoiceUpdate::Reset => {
                // The room lost our session (its object reset) and made a
                // new participant the old media cannot serve. A joined
                // channel call carries on as a fresh join of the same
                // channel: no leave sound, no presence leave, and the room
                // hands the seat over (one session per user). A DM call or
                // one never joined just ends.
                if !current.joined || current.dm || current.room.is_some() {
                    let reason = super::CALL_RESET.to_owned();
                    return self.on_voice(fx, call, VoiceUpdate::Ended(Some(reason)));
                }
                let Some(ended) = self.voice.take() else {
                    return;
                };
                self.apps_call_ended(fx);
                self.calls_call_ended();
                fx.push(Effect::VoiceForget(ended.id));
                return self.start_voice(fx, ended.server_id, ended.channel_id, None, None);
            }
            VoiceUpdate::Ended(error) => {
                let ended_room = current.room.is_some();
                // A forced end: the leave sound and presence leave only if
                // the room had said Ready.
                if let Some(ended) = self.voice.take() {
                    self.apps_call_ended(fx);
                    self.calls_call_ended();
                    if ended.joined {
                        if !ended.dm {
                            fx.view(ViewUpdate::Sound(Sound::Disconnect));
                        }
                        if ended.room.is_none() {
                            self.gateway_send(fx, Self::voice_leave_frame(&ended.channel_id));
                        }
                    }
                    fx.push(Effect::VoiceForget(ended.id));
                    if ended.dm {
                        self.dm_call_ended(fx);
                    }
                    self.sync_standby(fx);
                }
                if let Some(error) = error {
                    self.voice_error = if ended_room {
                        room_error_copy(&error)
                    } else {
                        join_error_copy(&error)
                    };
                    self.set_status(fx, format!("Left the call: {error}"));
                }
            }
        }
        self.emit_voice(fx);
    }
}

/// What the voice view says when a call ends with an error. The raw text
/// stays in the session status (and the log); users get one plain line.
fn join_error_copy(error: &str) -> String {
    let lower = error.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));
    if has(&["somewhere else", "moved to another", "was reset"]) {
        // Already written for people (yap-voice close reasons).
        return error.to_owned();
    }
    // A DM call room refused over a block (socket-admission.ts
    // BLOCK_CALL_COPY), or a block ended the call (endCallsBetween).
    if has(&["unblock to call"]) {
        return "You blocked this user. Unblock to call.".to_owned();
    }
    if has(&["can't call this user"]) {
        return super::blocks::CALL_BLOCKED.to_owned();
    }
    if has(&["this call has ended"]) {
        return "This call has ended.".to_owned();
    }
    if has(&["403", "forbidden", "connect_denied"]) {
        return "You can't join this channel.".to_owned();
    }
    if has(&["media connection"]) {
        // yap-voice's "Media connection failed / ended": the peer
        // connection (ICE) gave up, the web's "Call lost" detail
        // (ConnectionBanner.tsx callConnectionIssue).
        return "Couldn't reconnect to the call.".to_owned();
    }
    if has(&[
        "error sending request",
        "connect",
        "timed out",
        "timeout",
        "dns",
        "network",
    ]) {
        return "Couldn't reach Yap. Check your connection and try again.".to_owned();
    }
    "Couldn't join the call. Try again.".to_owned()
}

/// [`join_error_copy`] for a meeting room (`crate::rooms`).
fn room_error_copy(error: &str) -> String {
    let lower = error.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));
    if has(&["429", "rate limit"]) {
        // The server admits 12 room joins an hour per network.
        return "Too many meeting joins from this network. Wait a while, then try again."
            .to_owned();
    }
    if has(&["403", "forbidden"]) {
        return "You can't join this meeting.".to_owned();
    }
    match join_error_copy(error).as_str() {
        "Couldn't join the call. Try again." => "Couldn't join the meeting. Try again.".to_owned(),
        "Couldn't reconnect to the call." => "Lost the connection to the meeting.".to_owned(),
        other => other.to_owned(),
    }
}

fn unexpected(response: &ApiResponse) -> ApiError {
    ApiError::Decode(format!("unexpected response: {response:?}"))
}

/// The server could not be reached or could not answer (no network, a
/// refused connection, 429, 5xx): a launch keeps its session and retries
/// (DesktopLogin.tsx `validateDesktopSession` "unreachable").
fn unreachable(error: &ApiError) -> bool {
    match error {
        ApiError::Network(_) => true,
        ApiError::Http { status, .. } => *status == 429 || *status >= 500,
        ApiError::Unauthorized
        | ApiError::Decode(_)
        | ApiError::Deletion(_)
        | ApiError::Blocked { .. } => false,
    }
}

/// The wait before launch retry `retries` (from 1): 1, 2, 4, 8, 16, then
/// every 30 s.
fn boot_backoff(retries: u32) -> Duration {
    Duration::from_secs((1u64 << retries.saturating_sub(1).min(5)).min(30))
}

/// The call's start for the sidebar clock (chat-reducer.ts
/// SET_VOICE_CHANNEL_STATES): the earliest of what the server sent, what
/// we had and the first member's join, ignoring anything not positive.
fn earliest_start(
    sent: Option<&serde_json::Value>,
    had: Option<i64>,
    members: &[yap_protocol::payload::VoiceChannelMember],
) -> Option<i64> {
    let ms = |v: &serde_json::Value| {
        v.as_f64()
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n as i64)
    };
    let joined = members
        .iter()
        .filter_map(|m| m.joined_at.as_ref().and_then(ms))
        .min();
    [sent.and_then(ms), had.filter(|n| *n > 0), joined]
        .into_iter()
        .flatten()
        .min()
}

#[cfg(test)]
mod join_error_tests {
    use super::join_error_copy;

    #[test]
    fn a_call_refused_over_a_block_should_say_so() {
        // ApiError::Blocked shows the server's sentence, no status.
        assert_eq!(
            join_error_copy("call admission: You can't call this user."),
            "You can't call this user."
        );
        assert_eq!(
            join_error_copy("call admission: You blocked this user. Unblock to call."),
            "You blocked this user. Unblock to call."
        );
        assert_eq!(
            join_error_copy("room closed: This call has ended."),
            "This call has ended."
        );
        // Other refusals keep their copy.
        assert_eq!(
            join_error_copy("call admission: HTTP 403: CONNECT_DENIED"),
            "You can't join this channel."
        );
    }
}
