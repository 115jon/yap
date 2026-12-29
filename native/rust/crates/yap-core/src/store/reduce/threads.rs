//! Threads, pins and jumps (`store/threads.rs`): the thread panel's load,
//! replies and live rows (ThreadSidebar.tsx), pin and unpin with the pins
//! list (chat-actions.ts `pinMessage`, `loadPins`; chat-reducer.ts
//! `PIN_MESSAGE`), reply counts (chat-reducer.ts `APPEND_MESSAGE`,
//! `DELETE_MESSAGE`), and jump to message with its detached window
//! (useChatArea.ts `handleJumpToMessage`, `handleLoadAfter`,
//! `handleJumpToPresent`).

use std::cmp::Reverse;

use yap_protocol::rest::{Message, MessagePatch};

use super::{is_pending, keep_newer_text, take_patch, Effects, HttpReason};

/// The notice when a jump targets a channel the client does not know.
const CHANNEL_UNAVAILABLE: &str = "That channel isn't available";
use crate::admin::{has_any_permission, member_permissions, perm};
use crate::api::ApiError;
use crate::settings::describe_api_error;
use crate::store::state::{pending_id, Cursor, MessageLog, Outgoing, State, SCROLL_BOTTOM};
use crate::store::threads::{PanelOp, PanelsView, ThreadListRow, ThreadListState, ThreadState};
use crate::store::time::{parse_rfc3339, relative_time};
use crate::store::view::{self, Load, MessageRow, RowContext, ViewDiff, ViewUpdate};
use crate::store::{
    ApiRequest, ApiResponse, Dispatch, PinsCommand, RequestId, ThreadCommand, ThreadRequest,
    ThreadResponse,
};

fn by_time(message: &Message) -> Option<i64> {
    parse_rfc3339(&message.created_at)
}

/// Applies an update to a copy outside a log; whether it took it.
fn patch_one(message: &mut Message, patch: &MessagePatch) -> bool {
    let mut one = MessageLog::new(&message.channel_id);
    one.upsert(message.clone());
    let taken = one.patch(patch).is_some();
    if let Some(patched) = one.get(&patch.id).filter(|_| taken) {
        message.clone_from(patched);
    }
    taken
}

impl State {
    /// The open channel's list does not reach the newest message (a jump's
    /// window): nothing is marked read and live messages are not appended
    /// until it does (useChatArea.ts `isDetached`).
    /// A saved position's window is loading over the newest page: what
    /// the list reports meanwhile is about a page about to be replaced
    /// (the web shows nothing until it lands).
    pub(super) fn restoring(&self) -> bool {
        self.panels
            .pending
            .values()
            .any(|op| matches!(op, PanelOp::Around { restore: true, .. }))
    }

    pub(super) fn detached(&self) -> bool {
        self.messages.as_ref().is_some_and(|log| log.has_more_after)
    }

    /// Pin and unpin are offered (useChatArea.ts `canPin`: Manage
    /// messages, Manage channels, Manage server or Administrator from the
    /// user's server roles). In a DM the server allows any participant
    /// (pins.ts checks only server channels); the web's `canPin` there
    /// reads whatever server members are loaded, so the native client
    /// follows the server.
    fn can_pin(&self) -> bool {
        let Some(channel) = self.active_channel.as_deref() else {
            return false;
        };
        if self.dm(channel).is_some() {
            return true;
        }
        let (Some(server), Some(me)) = (self.active_server.as_deref(), self.me()) else {
            return false;
        };
        let mask = perm::MANAGE_MESSAGES | perm::MANAGE_CHANNELS | perm::MANAGE_SERVER;
        self.members
            .get(server)
            .and_then(|list| list.iter().find(|m| m.user.id == me.id))
            .is_some_and(|member| has_any_permission(member_permissions(member), mask))
    }

    fn panel_request(&mut self, fx: &mut Effects, request: ThreadRequest, op: PanelOp) {
        if let Some(id) = self.http(fx, ApiRequest::Threads(request)) {
            self.panels.pending.insert(id, op);
        }
    }

    // Commands

    pub(super) fn on_thread(&mut self, fx: &mut Effects, command: ThreadCommand) {
        if self.signed_in().is_none() {
            return;
        }
        match command {
            ThreadCommand::Open(root_id) => self.open_thread(fx, root_id),
            ThreadCommand::Close => {
                self.panels.thread = ThreadState::default();
                self.forget_thread_requests();
                self.panels.thread_dirty = true;
            }
            ThreadCommand::Send {
                content,
                nonce,
                sent_at,
            } => self.send_thread_reply(fx, content.trim(), nonce, sent_at),
            ThreadCommand::List { now_ms } => self.load_thread_list(fx, now_ms),
        }
    }

    /// MemberList.tsx `loadTabData` for "threads": afresh each time the
    /// tab shows; a newer ask replaces one in flight.
    fn load_thread_list(&mut self, fx: &mut Effects, now_ms: i64) {
        let Some(channel_id) = self.active_channel.clone() else {
            return;
        };
        self.panels
            .pending
            .retain(|_, op| !matches!(op, PanelOp::ChannelThreads { .. }));
        self.panels.threads = ThreadListState {
            channel_id: channel_id.clone(),
            now_ms,
            load: Load::Loading,
        };
        let request = ThreadRequest::ChannelThreads {
            channel_id: channel_id.clone(),
        };
        self.panel_request(fx, request, PanelOp::ChannelThreads { channel_id });
    }

    fn on_thread_list(&mut self, channel_id: &str, result: Result<ThreadResponse, ApiError>) {
        let list = &mut self.panels.threads;
        if list.channel_id != channel_id {
            return;
        }
        list.load = match result {
            Ok(ThreadResponse::ChannelThreads(threads)) => Load::Ready(threads),
            Ok(_) => Load::Ready(Vec::new()),
            Err(error) => Load::Failed(describe_api_error(&error, "load threads")),
        };
    }

    fn forget_thread_requests(&mut self) {
        self.panels
            .pending
            .retain(|_, op| !matches!(op, PanelOp::Thread { .. } | PanelOp::ThreadSend { .. }));
    }

    /// ThreadSidebar.tsx `fetchThread`: the root and its replies, afresh.
    fn open_thread(&mut self, fx: &mut Effects, root_id: String) {
        let Some(channel_id) = self.active_channel.clone() else {
            return;
        };
        if root_id.is_empty() || root_id.starts_with("pending-") {
            return;
        }
        self.forget_thread_requests();
        self.panels.thread = ThreadState {
            root_id: root_id.clone(),
            channel_id: channel_id.clone(),
            log: MessageLog::new(&channel_id),
            load: Load::Loading,
        };
        self.panels.thread_dirty = true;
        let request = ThreadRequest::Thread {
            channel_id: channel_id.clone(),
            message_id: root_id.clone(),
        };
        self.panel_request(
            fx,
            request,
            PanelOp::Thread {
                channel_id,
                root_id,
            },
        );
    }

    /// A reply from the thread's composer: a pending row in the thread at
    /// once, then the post (ThreadSidebar.tsx sends `{content,
    /// reply_to_id}`; the nonce rides along so the echo finds the row).
    fn send_thread_reply(
        &mut self,
        fx: &mut Effects,
        content: &str,
        nonce: String,
        sent_at: String,
    ) {
        let thread = &self.panels.thread;
        if thread.root_id.is_empty() || content.is_empty() || nonce.is_empty() {
            return;
        }
        let id = pending_id(&nonce);
        if thread.log.get(&id).is_some() {
            return;
        }
        let Some((_, me)) = self.signed_in() else {
            return;
        };
        let me = me.clone();
        let channel_id = thread.channel_id.clone();
        let root_id = thread.root_id.clone();
        self.panels.thread.log.upsert(Message {
            id,
            channel_id: channel_id.clone(),
            author_id: me.id.clone(),
            author: Some(me.into()),
            content: content.to_owned(),
            reply_to_id: Some(root_id.clone()),
            reply_to: None,
            is_pinned: false,
            created_at: sent_at,
            updated_at: None,
            attachments: Vec::new(),
            reactions: Vec::new(),
            embeds: Vec::new(),
            nonce: Some(nonce.clone()),
            content_revision: None,
            kind: None,
            call: None,
            reply_count: 0,
        });
        self.panels.thread_dirty = true;
        let request = ApiRequest::SendMessage {
            channel_id,
            content: content.to_owned(),
            reply_to_id: Some(root_id),
            nonce: nonce.clone(),
            attachment_ids: Vec::new(),
            nsfw_attachment_ids: Vec::new(),
        };
        if let Some(id) = self.http(fx, request) {
            self.panels
                .pending
                .insert(id, PanelOp::ThreadSend { nonce });
        }
    }

    pub(super) fn on_pins(&mut self, fx: &mut Effects, command: PinsCommand) {
        if self.signed_in().is_none() {
            return;
        }
        match command {
            PinsCommand::Open => self.load_pins(fx),
            PinsCommand::SetPinned { message_id, pinned } => {
                self.set_pinned(fx, &message_id, pinned);
            }
        }
    }

    /// chat-actions.ts `loadPins`: once per channel (`pinsLoadedFor`).
    fn load_pins(&mut self, fx: &mut Effects) {
        let Some(channel_id) = self.active_channel.clone() else {
            return;
        };
        let panels = &mut self.panels;
        let pins = &mut panels.pins;
        if pins.channel_id == channel_id && !matches!(pins.load, Load::Idle) {
            return;
        }
        // The list shown so far is kept for a return; a kept one for this
        // channel shows at once while it is asked for again.
        if let Load::Ready(list) = std::mem::take(&mut pins.load) {
            if !pins.channel_id.is_empty() {
                panels.pins_cache.put(pins.channel_id.clone(), list);
            }
        }
        pins.channel_id.clone_from(&channel_id);
        pins.load = match panels.pins_cache.take(&channel_id) {
            Some(list) => Load::Ready(list),
            None => Load::Loading,
        };
        self.panels.pins_dirty = true;
        self.panels
            .pending
            .retain(|_, op| !matches!(op, PanelOp::Pins { .. }));
        let request = ThreadRequest::Pins {
            channel_id: channel_id.clone(),
        };
        self.panel_request(fx, request, PanelOp::Pins { channel_id });
    }

    /// A message by id: the open channel's list, the thread, or the pins.
    fn panel_message(&self, id: &str) -> Option<&Message> {
        self.messages
            .as_ref()
            .and_then(|log| log.get(id))
            .or_else(|| self.panels.thread.log.get(id))
            .or_else(|| {
                self.panels
                    .pins
                    .load
                    .ready()
                    .and_then(|list| list.iter().find(|m| m.id == id))
            })
    }

    /// Pin or unpin at once, then on the server; a refusal puts it back.
    fn set_pinned(&mut self, fx: &mut Effects, message_id: &str, pinned: bool) {
        if !self.can_pin() {
            return;
        }
        let Some(message) = self
            .panel_message(message_id)
            .filter(|m| !is_pending(m) && m.is_pinned != pinned)
            .cloned()
        else {
            return;
        };
        let request = ThreadRequest::SetPin {
            channel_id: message.channel_id.clone(),
            message_id: message_id.to_owned(),
            pinned,
        };
        self.apply_pin(fx, message_id, pinned, Some(message.clone()));
        let op = PanelOp::SetPin {
            message: Box::new(message),
            pinned,
        };
        self.panel_request(fx, request, op);
    }

    /// `PIN_MESSAGE` (chat-reducer.ts): the flag on every copy, and the
    /// pins list (newest first) when it is the message's channel's.
    fn apply_pin(&mut self, fx: &mut Effects, id: &str, pinned: bool, full: Option<Message>) {
        // A kept list of another channel is stale now.
        let channel = full.as_ref().map(|m| m.channel_id.clone());
        self.panels.pins_cache.retain(|kept, list| {
            channel.as_deref() != Some(kept.as_str()) && list.iter().all(|m| m.id != id)
        });
        if let Some(at) = self.position_of(id) {
            let before = [self.message_row_at(at), None];
            if let Some(message) = self.messages.as_mut().and_then(|log| log.get_mut(id)) {
                message.is_pinned = pinned;
            }
            self.emit_message_changes(fx, at, before);
            self.persist_messages(fx);
        }
        if let Some(message) = self.panels.thread.log.get_mut(id) {
            message.is_pinned = pinned;
            self.panels.thread_dirty = true;
        }
        let candidate = if pinned {
            full.or_else(|| self.panel_message(id).cloned())
        } else {
            None
        };
        let pins = &mut self.panels.pins;
        let Load::Ready(list) = &mut pins.load else {
            return;
        };
        if pinned {
            let Some(mut message) = candidate.filter(|m| m.channel_id == pins.channel_id) else {
                return;
            };
            if list.iter().any(|m| m.id == id) {
                return;
            }
            message.is_pinned = true;
            list.push(message);
            list.sort_by_key(|m| Reverse(by_time(m)));
        } else {
            let before = list.len();
            list.retain(|m| m.id != id);
            if list.len() == before {
                return;
            }
        }
        self.panels.pins_dirty = true;
    }

    /// `MESSAGE_PIN` (the whole message) and `MESSAGE_UNPIN`.
    pub(super) fn on_pin_dispatch(
        &mut self,
        fx: &mut Effects,
        id: &str,
        pinned: bool,
        full: Option<Message>,
    ) {
        self.apply_pin(fx, id, pinned, full);
    }

    // The thread's own copies (a reply the open list has not loaded is
    // edited, deleted and reacted to from the panel all the same)

    /// A message of the open thread, while it belongs to the open channel.
    pub(super) fn thread_message(&self, id: &str) -> Option<&Message> {
        let thread = &self.panels.thread;
        let open = !thread.root_id.is_empty()
            && self.active_channel.as_deref() == Some(thread.channel_id.as_str());
        open.then(|| thread.log.get(id)).flatten()
    }

    /// An edit at once, or its answer, on the thread's copy.
    pub(super) fn patch_thread_copy(&mut self, patch: &MessagePatch) {
        if self.panels.thread.log.patch(patch).is_some() {
            self.panels.thread_dirty = true;
        }
    }

    /// A delete at once: the reply leaves the thread (the root stays, as
    /// for a live delete). `true` when a reply went.
    pub(super) fn drop_thread_copy(&mut self, id: &str) -> bool {
        let thread = &mut self.panels.thread;
        if id == thread.root_id || thread.log.remove(id).is_none() {
            return false;
        }
        self.panels.thread_dirty = true;
        true
    }

    /// A refused delete: a reply of the open thread goes back in by time.
    /// `true` when it went back.
    pub(super) fn put_back_thread_copy(&mut self, message: &Message) -> bool {
        let thread = &mut self.panels.thread;
        let ours = !thread.root_id.is_empty()
            && thread.channel_id == message.channel_id
            && message.reply_to_id.as_deref() == Some(thread.root_id.as_str());
        if !ours || thread.log.get(&message.id).is_some() {
            return false;
        }
        thread.log.insert_sorted(message.clone());
        self.panels.thread_dirty = true;
        true
    }

    /// One reaction change on the thread's copy (the optimistic chip, or
    /// its undo); the gateway echo then finds it there and changes nothing.
    pub(super) fn react_thread_copy(&mut self, id: &str, emoji: &str, user: &str, add: bool) {
        if self.panels.thread.log.react(id, emoji, user, add).is_some() {
            self.panels.thread_dirty = true;
        }
    }

    // Reply counts

    /// A reply came or went: its parent's count moves (chat-reducer.ts
    /// `APPEND_MESSAGE` and `DELETE_MESSAGE`; never below 0).
    pub(super) fn bump_reply_count(&mut self, fx: &mut Effects, parent: Option<&str>, delta: i64) {
        let Some(parent) = parent else {
            return;
        };
        if let Some(at) = self.position_of(parent) {
            let before = [self.message_row_at(at), None];
            if let Some(message) = self.messages.as_mut().and_then(|log| log.get_mut(parent)) {
                message.reply_count = (message.reply_count + delta).max(0);
            }
            self.emit_message_changes(fx, at, before);
        } else if let Some(message) = self.panels.thread.log.get_mut(parent) {
            message.reply_count = (message.reply_count + delta).max(0);
            self.panels.thread_dirty = true;
        }
    }

    // Jumps

    /// `handleJumpToMessage`: the channel first (as a toast click opens
    /// it), then the message.
    pub(super) fn jump_to_message(&mut self, fx: &mut Effects, channel_id: &str, message_id: &str) {
        if self.signed_in().is_none() || channel_id.is_empty() || message_id.is_empty() {
            return;
        }
        if self.active_channel.as_deref() == Some(channel_id) {
            self.panels.jump.wanted = None;
            // A voice channel's chat opens beside its view.
            if self.voice_view.as_deref() == Some(channel_id) && !self.voice_chat {
                self.show_voice_chat(fx, true);
            }
            return self.show_message(fx, channel_id, message_id);
        }
        // A channel this client has never listed cannot be opened.
        if self.dm(channel_id).is_none() && self.server_of(channel_id).is_none() {
            self.panels.jump.wanted = None;
            return fx.view(ViewUpdate::Notice(CHANNEL_UNAVAILABLE.to_owned()));
        }
        // Its first page answers once it is open; the jump goes on from there.
        self.panels.jump.wanted = Some((channel_id.to_owned(), message_id.to_owned()));
        self.open_channel(fx, channel_id, None);
        let opening = self.active_channel.as_deref() == Some(channel_id)
            || self.wanted_channel.as_deref() == Some(channel_id);
        if !opening {
            self.panels.jump.wanted = None;
        }
    }

    /// A loaded message is highlighted; anything else loads its window.
    /// The channel reopens there (`SET_SCROLL_POSITION`, `SET_JUMP_ANCHOR`).
    fn show_message(&mut self, fx: &mut Effects, channel_id: &str, message_id: &str) {
        self.reset_reader(fx);
        self.set_scroll_position(fx, channel_id, message_id);
        self.jump_anchors.insert(channel_id.to_owned());
        let loaded = self
            .messages
            .as_ref()
            .is_some_and(|log| log.channel_id == channel_id && log.get(message_id).is_some());
        if loaded {
            fx.view(ViewUpdate::JumpTo(message_id.to_owned()));
            return self.read_message_notifications(fx, message_id);
        }
        self.load_around(fx, channel_id, message_id, false);
    }

    /// The window around a message replaces the list (a jump, or a saved
    /// position that is not in the newest page).
    pub(super) fn load_around(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        message_id: &str,
        restore: bool,
    ) {
        self.cancel_window();
        let request = ThreadRequest::Around {
            channel_id: channel_id.to_owned(),
            message_id: message_id.to_owned(),
        };
        let op = PanelOp::Around {
            channel_id: channel_id.to_owned(),
            message_id: message_id.to_owned(),
            restore,
        };
        self.panel_request(fx, request, op);
    }

    /// A channel's page answered: a jump that waited for it goes on.
    pub(super) fn after_page_jump(&mut self, fx: &mut Effects, channel_id: &str) {
        if let Some((channel, message)) = self.panels.jump.wanted.take() {
            if channel == channel_id {
                self.show_message(fx, &channel, &message);
            }
        }
    }

    /// useChatArea.ts `markNotificationsForMessage`: its unread
    /// notifications are read once it is shown.
    fn read_message_notifications(&mut self, fx: &mut Effects, message_id: &str) {
        let ids: Vec<String> = self
            .notifications
            .iter()
            .filter(|n| n.message_id.as_deref() == Some(message_id))
            .map(|n| n.id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        self.notifications.retain(|n| !ids.contains(&n.id));
        let _ = self.http(fx, ApiRequest::MarkNotificationsRead { ids });
        self.sync_badges(fx);
    }

    fn cancel_window(&mut self) {
        use PanelOp::{Around, Newer, Refresh};
        self.panels
            .pending
            .retain(|_, op| !matches!(op, Around { .. } | Refresh | Newer { .. }));
        self.panels.jump.newer_loading = false;
    }

    pub(super) fn reset_reader(&mut self, fx: &mut Effects) {
        self.panels.jump.top = None;
        let refreshing = self.refreshing_rows();
        self.cancel_window();
        if refreshing {
            self.emit_history(fx);
        }
    }

    pub(super) fn refreshing_rows(&self) -> bool {
        let pending = &self.panels.pending;
        pending.values().any(|op| *op == PanelOp::Refresh)
    }

    fn reader(&self) -> Option<&str> {
        let log = self.messages.as_ref()?;
        let sent = |id: &&String| log.get(id).is_some_and(|row| !is_pending(row));
        if !self.at_bottom && self.panels.jump.top.as_deref() != Some(SCROLL_BOTTOM) {
            let top = self.panels.jump.top.as_ref().filter(sent);
            let saved = self.scroll_positions.get(&log.channel_id).filter(sent);
            if let Some(row) = top.or(saved) {
                return Some(row);
            }
        }
        log.newest_sent().map(|row| row.id.as_str())
    }

    pub(super) fn refresh_window(&mut self, fx: &mut Effects, channel: &str) {
        // An answer from before Ready can miss the gap. Repeat a jump or
        // restore with its original target, even over an attached list.
        let jump = self.panels.pending.values().find_map(|op| match op {
            PanelOp::Around {
                channel_id,
                message_id,
                restore,
            } if channel_id == channel => Some((message_id.clone(), *restore)),
            _ => None,
        });
        if jump.is_none() && !self.detached() {
            return self.load_page_for(fx, channel, HttpReason::Revalidate, false);
        }
        self.cancel_window();
        self.pending.older = None;
        if let Some((id, mut restore)) = jump {
            if self.pending.page.take().is_some() {
                restore |= self.messages.as_ref().is_some_and(MessageLog::is_empty);
                fx.view(ViewUpdate::PageLoading(restore));
            }
            self.load_around(fx, channel, &id, restore);
        } else if self.pending.page.is_some() {
            // Jump to present, or the fallback from a failed restore.
            self.load_page(fx, channel);
        } else if let Some(row) = self.reader() {
            let request = ThreadRequest::Around {
                channel_id: channel.into(),
                message_id: row.into(),
            };
            self.panel_request(fx, request, PanelOp::Refresh);
        }
        self.emit_history(fx);
    }

    /// Replace the window, keeping sends in flight. Only an explicit
    /// target may move the reader or highlight a message.
    fn on_around(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        target: Option<&str>,
        restore: bool,
        result: Result<ThreadResponse, ApiError>,
        events: Vec<Dispatch>,
    ) {
        if self.active_channel.as_deref() != Some(channel_id) {
            return;
        }
        // An ordinary failed jump leaves the list alone. Opening a saved
        // position (including a jump) held the newest page back: forget
        // the position before asking for that page again.
        let window = match result {
            Ok(ThreadResponse::Window {
                messages,
                has_more_before,
                has_more_after,
            }) if !messages.is_empty() => Some((messages, has_more_before, has_more_after)),
            _ => None,
        };
        let Some((messages, has_more_before, has_more_after)) = window else {
            if restore && self.messages.as_ref().is_some_and(|log| log.is_empty()) {
                self.jump_anchors.remove(channel_id);
                self.persist(
                    fx,
                    crate::store::CacheWrite::Scroll {
                        channel_id: channel_id.to_owned(),
                        message_id: String::new(),
                    },
                );
                self.scroll_positions.remove(channel_id);
                self.load_page(fx, channel_id);
            }
            return;
        };
        // A refresh follows the reader, who may have moved since Ready.
        let before = if target.is_none() {
            let reader = self.reader();
            let Some(row) = messages.iter().find(|m| Some(m.id.as_str()) == reader) else {
                return;
            };
            self.panels.jump.top = Some(row.id.clone());
            self.message_rows()
        } else {
            self.reset_reader(fx);
            fx.view(ViewUpdate::PageLoading(false));
            Vec::new()
        };
        let mut log = MessageLog::new(channel_id);
        log.has_more_before = has_more_before;
        log.has_more_after = has_more_after;
        if has_more_after {
            log.newer_cursor = messages.last().map(Cursor::at);
        }
        for message in messages {
            self.remember_author(&message);
            log.upsert(message);
        }
        if !has_more_after && !self.connected {
            log.remember_end(true);
        }
        log.merge_events(events, self.messages.as_ref(), 0);
        if target.is_none() {
            self.at_bottom &= log.newest_sent().map(|m| &m.id) == self.panels.jump.top.as_ref();
        }
        let mut outgoing: Vec<&Outgoing> = self
            .outbox
            .values()
            .filter(|o| o.message.channel_id == channel_id)
            .collect();
        outgoing.sort_by_key(|o| (&o.message.created_at, self.position_of(&o.message.id)));
        for o in outgoing {
            if log.get(&o.message.id).is_none() {
                log.upsert(o.message.clone());
            }
        }
        self.messages = Some(log);
        let Some(message_id) = target else {
            for diff in view::moving_diff(&before, &self.message_rows()) {
                fx.messages(diff);
            }
            self.place_divider(fx);
            self.emit_history(fx);
            return self.on_seen(fx, false);
        };
        // A newest page or an older one still in flight is for the list
        // this replaced.
        self.pending.page = None;
        self.pending.older = None;
        self.at_bottom = false;
        if restore && !self.jump_anchors.contains(channel_id) {
            // Centred, not highlighted (useChatArea.ts "restore saved id via
            // around load").
            fx.view(ViewUpdate::ScrollRestore(message_id.to_owned()));
            fx.messages(ViewDiff::Reset(self.message_rows()));
            return self.emit_history(fx);
        }
        fx.view(ViewUpdate::ScrollRestore(String::new()));
        fx.messages(ViewDiff::Reset(self.message_rows()));
        self.emit_history(fx);
        fx.view(ViewUpdate::JumpTo(message_id.to_owned()));
        self.read_message_notifications(fx, message_id);
    }

    /// `handleLoadAfter`: the page after the window's newest message.
    pub(super) fn load_newer(&mut self, fx: &mut Effects) {
        if self.panels.jump.newer_loading || self.pending.page.is_some() || self.refreshing_rows() {
            return;
        }
        let Some(log) = self.messages.as_ref().filter(|log| log.has_more_after) else {
            return;
        };
        let Some(last) = &log.newer_cursor else {
            return;
        };
        let channel_id = log.channel_id.clone();
        let request = ThreadRequest::After {
            channel_id: channel_id.clone(),
            after: format!("{}|{}", last.at, last.id),
        };
        self.panels.jump.newer_loading = true;
        self.panel_request(fx, request, PanelOp::Newer { channel_id });
    }

    /// `APPEND_MESSAGES_AFTER`; the list is attached again once the server
    /// has nothing newer.
    fn on_newer(
        &mut self,
        fx: &mut Effects,
        channel_id: &str,
        result: Result<ThreadResponse, ApiError>,
        events: Vec<Dispatch>,
    ) {
        self.panels.jump.newer_loading = false;
        // Near the end again retries.
        let Ok(ThreadResponse::Window {
            messages,
            has_more_after,
            ..
        }) = result
        else {
            return;
        };
        if self
            .messages
            .as_ref()
            .is_none_or(|log| log.channel_id != channel_id || !log.has_more_after)
        {
            return;
        }
        for message in &messages {
            self.remember_author(message);
        }
        let before = self.message_rows();
        let Some(log) = self.messages.as_mut() else {
            return;
        };
        // A page can advance even when every row already arrived as an echo.
        let next = messages.last().map(Cursor::at);
        log.has_more_after = has_more_after && next.is_some() && next != log.newer_cursor;
        let refresh_gap = log.refresh_gap;
        log.refresh_gap &= log.has_more_after;
        log.newer_cursor = if log.has_more_after {
            next
        } else if !self.connected {
            next.or_else(|| log.newer_cursor.take())
                .map(|cursor| Cursor {
                    on_disconnect: true,
                    ..cursor
                })
        } else {
            None
        };
        // Reconcile the incoming page alone. Existing rows have already
        // seen these events and may have newer optimistic changes.
        let messages = if events.is_empty() {
            messages
        } else {
            let mut page = MessageLog::new(channel_id);
            page.has_more_after = log.has_more_after;
            for message in messages {
                page.upsert(message);
            }
            page.merge_events(events, Some(log), 0);
            page.into_rows()
        };
        for message in messages {
            if log.get(&message.id).is_none() {
                log.insert_sorted(message);
            }
        }
        if let Some(newest) = log.iter().rev().find(|m| !is_pending(m)) {
            let at = newest.created_at.clone();
            self.bump_last_message(channel_id, &at);
        }
        if self.page_status {
            self.set_status(fx, "");
        }
        let rows = self.message_rows();
        for diff in view::ordered_diff(&before, &rows) {
            fx.messages(diff);
        }
        if refresh_gap {
            // The old edge was visible. New rows need their own end report.
            if rows.len() > before.len() {
                self.at_bottom = false;
            }
            self.sync_gap_divider(fx);
            self.sync_badges(fx);
        }
        self.on_seen(fx, false);
    }

    /// `handleJumpToPresent`: read up to the newest message, drop the
    /// divider and load the newest page in place of the window.
    pub(super) fn jump_to_present(&mut self, fx: &mut Effects) {
        let Some(channel) = self.active_channel.clone() else {
            return;
        };
        if !self.detached() || self.pending.page.is_some() {
            return;
        }
        self.reset_reader(fx);
        self.jump_anchors.remove(&channel);
        self.set_scroll_position(fx, &channel, SCROLL_BOTTOM);
        self.mark_read(fx, &channel, None);
        self.set_divider(fx, None);
        self.load_page(fx, &channel);
    }

    // HTTP

    /// Answers for this sub-store; `true` when the id was one of its own.
    pub(super) fn route_thread_http(
        &mut self,
        fx: &mut Effects,
        id: RequestId,
        result: &mut Option<Result<ApiResponse, ApiError>>,
    ) -> bool {
        let Some(op) = self.panels.pending.remove(&id) else {
            return false;
        };
        if op == PanelOp::Refresh {
            self.emit_history(fx);
        }
        let Some(result) = result.take() else {
            return true;
        };
        if let Err(error) = &result {
            if error.is_unauthorized() {
                self.fail(fx, error);
                return true;
            }
        }
        if let PanelOp::ThreadSend { nonce } = &op {
            self.on_thread_sent(nonce, result);
            return true;
        }
        let result = result.and_then(|response| match response {
            ApiResponse::Threads(response) => Ok(response),
            other => Err(ApiError::Decode(format!("unexpected response: {other:?}"))),
        });
        let events = self.pending.page_events.remove(&id).unwrap_or_default();
        match op {
            PanelOp::Thread {
                channel_id,
                root_id,
            } => self.on_thread_loaded(&channel_id, &root_id, result, &events),
            PanelOp::Pins { channel_id } => {
                self.on_pins_loaded(&channel_id, result, &events);
            }
            PanelOp::ChannelThreads { channel_id } => self.on_thread_list(&channel_id, result),
            PanelOp::SetPin { message, pinned } => {
                if result.is_err() {
                    let id = message.id.clone();
                    // An unpin that failed goes back on the list.
                    let full = (!pinned).then_some(*message);
                    self.apply_pin(fx, &id, !pinned, full);
                }
            }
            PanelOp::Around {
                channel_id,
                message_id,
                restore,
            } => self.on_around(fx, &channel_id, Some(&message_id), restore, result, events),
            PanelOp::Refresh => {
                if let Some(channel) = self.active_channel.clone() {
                    self.on_around(fx, &channel, None, false, result, events);
                }
            }
            PanelOp::Newer { channel_id } => self.on_newer(fx, &channel_id, result, events),
            PanelOp::ThreadSend { .. } => {}
        }
        true
    }

    fn on_thread_loaded(
        &mut self,
        channel_id: &str,
        root_id: &str,
        result: Result<ThreadResponse, ApiError>,
        events: &[Dispatch],
    ) {
        let thread = &mut self.panels.thread;
        if thread.root_id != root_id || thread.channel_id != channel_id {
            return;
        }
        match result {
            Ok(ThreadResponse::Thread { root, replies }) => {
                // Replies posted from the panel meanwhile stay at the end.
                let waiting: Vec<Message> = thread
                    .log
                    .iter()
                    .filter(|m| is_pending(m))
                    .cloned()
                    .collect();
                let mut log = MessageLog::new(channel_id);
                log.upsert(*root);
                for reply in replies {
                    log.upsert(reply);
                }
                // Read before these edits: a reply only the thread shows has
                // no other copy to follow.
                for event in events {
                    if let Dispatch::MessagePatch(patch) = event {
                        log.patch(patch);
                    }
                }
                for message in waiting {
                    log.upsert(message);
                }
                thread.log = log;
                thread.load = Load::Ready(());
            }
            Ok(_) => thread.load = Load::Ready(()),
            Err(error) => {
                thread.load = Load::Failed(describe_api_error(&error, "load this thread"))
            }
        }
        self.panels.thread_dirty = true;
        let State { panels, names, .. } = self;
        for author in panels.thread.log.iter().filter_map(|m| m.author.as_ref()) {
            names.insert(author.id.clone(), author.label().to_owned());
        }
    }

    /// The post's answer: its row takes the pending one's place; a failure
    /// drops the pending row (ThreadSidebar.tsx reverts the optimistic add).
    fn on_thread_sent(&mut self, nonce: &str, result: Result<ApiResponse, ApiError>) {
        let stand_in = pending_id(nonce);
        let log = &mut self.panels.thread.log;
        if log.get(&stand_in).is_none() {
            return;
        }
        match result {
            Ok(ApiResponse::Sent(Some(message))) => {
                if log.replace(&stand_in, *message).is_none() {
                    log.remove(&stand_in);
                }
            }
            // An odd body: the gateway echo still reconciles the row.
            Ok(_) => return,
            Err(_) => {
                log.remove(&stand_in);
            }
        }
        self.panels.thread_dirty = true;
    }

    fn on_pins_loaded(
        &mut self,
        channel_id: &str,
        result: Result<ThreadResponse, ApiError>,
        events: &[Dispatch],
    ) {
        let pins = &mut self.panels.pins;
        if pins.channel_id != channel_id {
            return;
        }
        pins.load = match result {
            Ok(ThreadResponse::Pins(mut list)) => {
                for message in &mut list {
                    message.is_pinned = true;
                    // Read before these edits.
                    for event in events {
                        if let Dispatch::MessagePatch(patch) = event {
                            if patch.id == message.id {
                                take_patch(message, patch);
                            }
                        }
                    }
                }
                Load::Ready(list)
            }
            // A kept list stays when its refetch fails.
            _ if matches!(pins.load, Load::Ready(_)) => return,
            // The web keeps "No pinned messages" and asks again next time.
            _ => {
                pins.channel_id.clear();
                Load::Idle
            }
        };
        self.panels.pins_dirty = true;
    }

    // Gateway

    /// What the thread and the pins take from a dispatch, before the open
    /// channel does (ThreadSidebar.tsx listens for `MESSAGE_CREATE` and
    /// `MESSAGE_DELETE`; edits and reactions reach its rows here too).
    pub(super) fn panels_dispatch(&mut self, dispatch: &Dispatch) {
        let thread = &mut self.panels.thread;
        let open = !thread.root_id.is_empty();
        let mut thread_changed = false;
        let mut pins_changed = false;
        let pins = self.panels.pins.load.ready().is_some();
        match dispatch {
            Dispatch::MessageCreate(message) => {
                let reply = message.reply_to_id.as_deref() == Some(thread.root_id.as_str())
                    && message.channel_id == thread.channel_id;
                if open && reply {
                    let stand_in = message.nonce.as_deref().map(pending_id);
                    let replaced = stand_in
                        .and_then(|id| thread.log.replace(&id, (**message).clone()))
                        .is_some();
                    if !replaced {
                        thread.log.upsert((**message).clone());
                    }
                    thread_changed = true;
                }
            }
            Dispatch::MessagePatch(patch) => {
                thread_changed = thread.log.patch(patch).is_some();
                if let Load::Ready(list) = &mut self.panels.pins.load {
                    if let Some(pin) = list.iter_mut().find(|m| m.id == patch.id) {
                        pins_changed = patch_one(pin, patch);
                    }
                }
                // A refused unpin puts this copy back.
                for op in self.panels.pending.values_mut() {
                    if let PanelOp::SetPin { message, .. } = op {
                        if message.id == patch.id {
                            patch_one(message, patch);
                        }
                    }
                }
            }
            Dispatch::MessageDelete(delete) => {
                // The root stays shown, as the web keeps it.
                if delete.id != thread.root_id {
                    thread_changed = thread.log.remove(&delete.id).is_some();
                }
                if let Load::Ready(list) = &mut self.panels.pins.load {
                    let before = list.len();
                    list.retain(|m| m.id != delete.id);
                    pins_changed = list.len() != before;
                }
                // A refused unpin has nothing to put back.
                self.panels.pending.retain(
                    |_, op| !matches!(op, PanelOp::SetPin { message, .. } if message.id == delete.id),
                );
            }
            Dispatch::ReactionAdd(event) | Dispatch::ReactionRemove(event) => {
                let add = matches!(dispatch, Dispatch::ReactionAdd(_));
                let here = event
                    .channel_id
                    .as_deref()
                    .is_none_or(|c| c == thread.channel_id);
                if here {
                    thread_changed = thread
                        .log
                        .react(&event.message_id, &event.emoji, &event.user_id, add)
                        .is_some();
                }
            }
            _ => {}
        }
        self.panels.thread_dirty |= thread_changed;
        self.panels.pins_dirty |= pins_changed && pins;
    }

    // The view

    fn panel_context(&self) -> RowContext<'_> {
        RowContext {
            divider: None,
            ..self.row_context()
        }
    }

    /// The thread as ThreadSidebar.tsx draws it: the root with its header,
    /// then the replies grouped by author within five minutes; no reply
    /// quotes (`hideReplyConnector`).
    fn thread_rows(&self) -> Vec<MessageRow> {
        let ctx = self.panel_context();
        let log = &self.panels.thread.log;
        let mut previous: Option<&Message> = None;
        log.iter()
            .enumerate()
            .map(|(i, message)| {
                let bare = Message {
                    reply_to: None,
                    ..message.clone()
                };
                let mut row = view::message_row(&bare, None, &ctx);
                row.grouped = i > 1
                    && previous.is_some_and(|p| {
                        p.author_id == message.author_id
                            && matches!(
                                (by_time(p), by_time(message)),
                                (Some(a), Some(b)) if b - a <= view::GROUP_WINDOW_MS
                            )
                    });
                row.pending = is_pending(message);
                previous = Some(message);
                row
            })
            .collect()
    }

    fn pin_rows(&self) -> Vec<MessageRow> {
        let ctx = self.panel_context();
        self.panels
            .pins
            .load
            .ready()
            .map(|list| {
                list.iter()
                    .map(|m| view::message_row(m, None, &ctx))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The Threads tab's rows (MemberList.tsx `ThreadsTabContent`).
    fn thread_list_rows(&self) -> Vec<ThreadListRow> {
        let list = &self.panels.threads;
        let Some(threads) = list.load.ready() else {
            return Vec::new();
        };
        threads
            .iter()
            .map(|thread| {
                let author = thread.author.label();
                ThreadListRow {
                    id: thread.id.clone(),
                    author: author.to_owned(),
                    initials: view::initials(author),
                    avatar: view::avatar_url(
                        &self.api_base,
                        thread.author.avatar_url.as_deref(),
                        thread.author.avatar_display.as_ref(),
                    ),
                    content: thread.content.clone(),
                    replies: thread.reply_count,
                    last_reply: parse_rfc3339(&thread.last_reply_at)
                        .map(|at| relative_time(at, list.now_ms, self.local_offset))
                        .unwrap_or_default(),
                }
            })
            .collect()
    }

    fn panels_view(&self) -> PanelsView {
        let thread = &self.panels.thread;
        let pins = &self.panels.pins;
        let list = &self.panels.threads;
        PanelsView {
            can_pin: self.can_pin(),
            thread_root_id: thread.root_id.clone(),
            thread_loading: thread.load.is_loading(),
            thread_error: thread.load.error().to_owned(),
            thread_replies: i64::try_from(thread.log.len().saturating_sub(1)).unwrap_or(i64::MAX),
            pins_loading: pins.load.is_loading(),
            pins_count: pins
                .load
                .ready()
                .map_or(0, |l| i64::try_from(l.len()).unwrap_or(i64::MAX)),
            threads_loading: list.load.is_loading(),
            threads_error: list.load.error().to_owned(),
            threads: self.thread_list_rows(),
        }
    }

    /// The thread's and the pins' copies of messages the open channel has
    /// follow it (edits, reactions and pins made there).
    fn follow_open_channel(&mut self) {
        let Some(log) = &self.messages else {
            return;
        };
        let panels = &mut self.panels;
        if !panels.thread.root_id.is_empty() && log.channel_id == panels.thread.channel_id {
            let newer: Vec<Message> = panels
                .thread
                .log
                .iter()
                .filter_map(|m| {
                    let mut open = log.get(&m.id).filter(|open| *open != m)?.clone();
                    keep_newer_text(&mut open, m);
                    (open != *m).then_some(open)
                })
                .collect();
            panels.thread_dirty |= !newer.is_empty();
            for message in newer {
                panels.thread.log.upsert(message);
            }
        }
        if let Load::Ready(list) = &mut panels.pins.load {
            if log.channel_id == panels.pins.channel_id {
                for pin in list.iter_mut() {
                    let open = log.get(&pin.id).filter(|m| m.is_pinned && *m != pin);
                    if let Some(mut open) = open.cloned() {
                        keep_newer_text(&mut open, pin);
                        if open != *pin {
                            *pin = open;
                            panels.pins_dirty = true;
                        }
                    }
                }
            }
        }
    }

    /// Emits what changed: the thread's and the pins' rows, the panels'
    /// scalars and the detached list's state. Runs after every input.
    pub(super) fn sync_panels(&mut self, fx: &mut Effects) {
        self.follow_open_channel();
        if std::mem::take(&mut self.panels.thread_dirty) {
            let rows = self.thread_rows();
            for diff in view::ordered_diff(&self.panels.thread_rows, &rows) {
                fx.view(ViewUpdate::ThreadMessages(Box::new(diff)));
            }
            self.panels.thread_rows = rows;
            // Who reacted can be open over a reply only the thread has.
            if self.extras.reactions.is_some() {
                self.sync_extras(fx);
            }
        }
        if std::mem::take(&mut self.panels.pins_dirty) {
            let rows = self.pin_rows();
            for diff in view::ordered_diff(&self.panels.pin_rows, &rows) {
                fx.view(ViewUpdate::PinnedMessages(Box::new(diff)));
            }
            self.panels.pin_rows = rows;
        }
        let view = self.panels_view();
        if view != self.panels.view {
            self.panels.view = view.clone();
            fx.view(ViewUpdate::Panels(Box::new(view)));
        }
        let newer = (
            self.panels.jump.newer_loading || self.refreshing_rows(),
            self.detached(),
        );
        if newer != self.panels.newer {
            self.panels.newer = newer;
            fx.view(ViewUpdate::Newer {
                loading: newer.0,
                more: newer.1,
            });
        }
    }

    /// Sign-out: nothing of the last session's panels stays.
    pub(super) fn clear_panels(&mut self) {
        let panels = &mut self.panels;
        panels.thread = ThreadState::default();
        panels.pins = Default::default();
        panels.threads = Default::default();
        panels.jump = Default::default();
        panels.pending.clear();
        panels.thread_dirty = true;
        panels.pins_dirty = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(content: &str, revision: i64) -> Message {
        serde_json::from_value(serde_json::json!({
            "id": "m1", "channel_id": "chan", "author_id": "me", "content": content,
            "is_pinned": false, "created_at": "2026-11-04T12:00:00.000Z",
            "attachments": [], "embeds": [], "content_revision": revision,
        }))
        .expect("a message")
    }

    /// Otherwise the thread's rows are built again after every input.
    #[test]
    fn a_thread_copy_newer_than_the_list_counts_as_unchanged() {
        let mut state = State::new("https://api.fixture.invalid");
        let mut list = MessageLog::new("chan");
        list.upsert(copy("old", 0));
        state.messages = Some(list);
        state.panels.thread = ThreadState {
            root_id: "m1".into(),
            channel_id: "chan".into(),
            log: MessageLog::new("chan"),
            load: Load::Ready(()),
        };
        state.panels.thread.log.upsert(copy("new", 1));
        state.follow_open_channel();
        assert!(!state.panels.thread_dirty);
        // A newer text in the list still reaches the thread.
        state.messages.as_mut().unwrap().upsert(copy("newest", 2));
        state.follow_open_channel();
        assert!(state.panels.thread_dirty);
        assert_eq!(state.panels.thread.log.get("m1").unwrap().content, "newest");
    }
}
