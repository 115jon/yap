//! Home and DMs, presence and status, the member panel and the user popout
//! (chat-gateway.ts, chat-actions.ts, MemberList.tsx, UserProfilePopover.tsx).

use std::borrow::Cow;

use yap_protocol::payload::{
    GuildMemberAdd, GuildMemberRemove, GuildMemberUpdate, PresenceList, PresenceStatus,
    PresenceUpdateEvent, ServerSubscribe, UserProfileUpdate,
};
use yap_protocol::rest::{DmChannel, Member, User};
use yap_protocol::GatewayOp;

use super::{frame, Effects};
use crate::api::ApiError;
use crate::store::state::{live_status, Presence, State};
use crate::store::view::{self, DmBadge, DmView, MemberContext, ProfileView, ViewUpdate};
use crate::store::{ApiRequest, ApiResponse, CacheWrite, RequestId};

/// What `/api/presence` and op 26 accept; `offline` is Invisible.
const STATUSES: [&str; 4] = ["online", "idle", "dnd", "offline"];

const DM_FAILED: &str = "Couldn't open the conversation. Try again.";

fn status_frame(status: &str) -> Option<yap_protocol::Frame> {
    let presence = PresenceStatus {
        status: status.to_owned(),
    };
    frame(GatewayOp::PresenceUpdate, &presence)
}

impl State {
    /// Sign-out: no DMs, presence or popout carry over to the next user.
    pub(super) fn clear_social(&mut self, fx: &mut Effects) {
        self.dms.clear();
        self.presence = Presence::default();
        self.clear_activity();
        self.profile = None;
        self.profile_mutuals = None;
        self.profile_error = None;
        self.profile_cache.clear();
        // The last card is kept on close (see `emit_profile`); a sign-out
        // is the one place it blanks.
        if self.view.profile != ProfileView::default() {
            self.view.profile = ProfileView::default();
            fx.view(ViewUpdate::Profile(Box::default()));
        }
        if std::mem::replace(&mut self.home, false) {
            fx.view(ViewUpdate::Home(false));
        }
        self.sync_dms(fx);
        self.sync_members(fx);
        self.emit_active_dm(fx);
    }

    /// Presence, members or DMs changed: every list that shows them.
    fn sync_social(&mut self, fx: &mut Effects) {
        self.sync_dms(fx);
        self.sync_members(fx);
        self.emit_profile(fx);
    }

    // Projections

    pub(super) fn sync_dms(&mut self, fx: &mut Effects) {
        let (rows, unread) = view::dm_rows(&self.dms, &self.api_base, &self.presence, |id| {
            let muted = self.channel_notify_muted(id);
            DmBadge {
                unread: self.is_unread(id) && !muted,
                has_unread: self.has_unread(id) && !muted,
                mentions: self.dm_mentions(id),
                notifications: self.dm_notifications(id),
                muted,
                preview: self.preview_of(id),
            }
        });
        for diff in view::ordered_diff(&self.view.dms, &rows) {
            fx.view(ViewUpdate::Dms(diff));
        }
        self.view.dms = rows;
        if unread != self.view.dm_unread {
            self.view.dm_unread = unread;
            fx.view(ViewUpdate::DmUnread(unread));
        }
    }

    /// The open DM, if a DM is open.
    pub(super) fn active_dm(&self) -> Option<&DmChannel> {
        self.active_channel.as_deref().and_then(|id| self.dm(id))
    }

    /// Who the member panel lists, and the server owner: the shown server's
    /// members, or in a DM the two of you (ChatArea.tsx `computedMembers`).
    fn panel_members(&self) -> (Cow<'_, [Member]>, Option<&str>) {
        if self.home {
            return match (self.active_dm(), self.me()) {
                (Some(dm), Some(me)) => {
                    let pair = [me, &dm.recipient].map(|user| Member {
                        user: user.clone(),
                        roles: Vec::new(),
                        joined_at: None,
                    });
                    (Cow::Owned(pair.to_vec()), None)
                }
                _ => (Cow::Borrowed(&[]), None),
            };
        }
        let Some(server) = self.active_server.as_deref() else {
            return (Cow::Borrowed(&[]), None);
        };
        let owner = self
            .servers
            .iter()
            .find(|s| s.id == server)
            .and_then(|s| s.owner_id.as_deref());
        let members = self
            .members
            .get(server)
            .map_or(Cow::Borrowed(&[][..]), |list| {
                Cow::Borrowed(list.as_slice())
            });
        (members, owner)
    }

    /// The voice channel you are in: the call's, else where the gateway
    /// lists you (MemberList.tsx `findCallChannelId`).
    pub(super) fn call_channel(&self) -> Option<&str> {
        if let Some(call) = &self.voice {
            return Some(&call.channel_id);
        }
        let me = self.me()?.id.as_str();
        self.voice_channels
            .iter()
            .find(|(_, list)| list.iter().any(|o| o.user_id == me))
            .map(|(id, _)| id.as_str())
    }

    pub(super) fn sync_members(&mut self, fx: &mut Effects) {
        let rows = {
            let (members, owner_id) = self.panel_members();
            let call = self
                .call_channel()
                .map(|id| self.seats(id))
                .unwrap_or_default();
            let ctx = MemberContext {
                api_base: &self.api_base,
                me_id: self.me().map_or("", |me| me.id.as_str()),
                owner_id,
                presence: &self.presence,
                typing: &self.typing,
                call: &call,
            };
            view::member_list_rows(&members, &ctx)
        };
        for diff in view::moving_diff(&self.view.members, &rows) {
            fx.view(ViewUpdate::Members(diff));
        }
        self.view.members = rows;
        let names: Vec<String> = self
            .mention_candidates()
            .iter()
            .map(|u| u.username.to_lowercase())
            .collect();
        let names = serde_json::to_string(&names).unwrap_or_default();
        if names != self.view.mention_names {
            self.view.mention_names.clone_from(&names);
            fx.view(ViewUpdate::MentionNames(names));
        }
    }

    pub(super) fn emit_active_dm(&mut self, fx: &mut Effects) {
        // A refusal holds for the open DM only: leaving it forgets.
        let active = self.active_channel.clone();
        self.friends
            .dm_refusals
            .retain(|channel, _| active.as_deref() == Some(channel.as_str()));
        let dm = self
            .active_dm()
            .map(|dm| {
                let block = crate::store::blocks::dm_composer_block(
                    crate::store::blocks::has_blocked(
                        &self.friends.relationships,
                        &dm.recipient.id,
                    ),
                    self.friends.dm_refusals.get(&dm.id).copied(),
                );
                let avatar = view::avatar_url(
                    &self.api_base,
                    dm.recipient.avatar_url.as_deref(),
                    dm.recipient.avatar_display.as_ref(),
                );
                let deco = if avatar.is_empty() {
                    String::new()
                } else {
                    crate::collectibles::decoration_url(dm.recipient.avatar_display.as_ref())
                };
                DmView {
                    user_id: dm.recipient.id.clone(),
                    username: dm.recipient.username.clone(),
                    avatar,
                    deco,
                    block: block.map(|b| b.as_str().to_owned()).unwrap_or_default(),
                    block_notice: block
                        .map(|b| {
                            let name = dm
                                .recipient
                                .display_name
                                .as_deref()
                                .filter(|name| !name.trim().is_empty())
                                .unwrap_or(&dm.recipient.username);
                            b.notice(name)
                        })
                        .unwrap_or_default(),
                }
            })
            .unwrap_or_default();
        if dm != self.view.dm {
            self.view.dm = dm.clone();
            fx.view(ViewUpdate::ActiveDm(dm));
        }
        // The open DM's call area and header key follow the open DM.
        self.sync_calls(fx);
    }

    /// A user as the lists know them: you, a member of any server, a DM
    /// recipient, or an author in the open channel.
    pub(in crate::store) fn known_user(&self, id: &str) -> Option<&User> {
        if let Some(me) = self.me().filter(|me| me.id == id) {
            return Some(me);
        }
        let active = self
            .active_server
            .as_deref()
            .and_then(|server| self.members.get(server));
        active
            .into_iter()
            .chain(self.members.values())
            .flatten()
            .map(|m| &m.user)
            .chain(self.dms.iter().map(|dm| &dm.recipient))
            .find(|u| u.id == id)
            .or_else(|| {
                self.messages
                    .as_ref()?
                    .iter()
                    .filter_map(|m| m.author.as_deref())
                    .find(|u| u.id == id)
            })
    }

    fn profile_view(&self) -> ProfileView {
        let Some((id, full)) = &self.profile else {
            return ProfileView::default();
        };
        let Some(user) = full.as_ref().or_else(|| self.known_user(id)) else {
            // Not in any list: an empty card until the profile answers.
            return ProfileView {
                user_id: id.clone(),
                ..ProfileView::default()
            };
        };
        let member = self
            .active_server
            .as_deref()
            .filter(|_| !self.home)
            .and_then(|server| self.members.get(server))
            .and_then(|list| list.iter().find(|m| &m.user.id == id));
        let roles = member.map_or(&[][..], |m| m.roles.as_slice());
        let me = self.me().map_or("", |me| me.id.as_str());
        let mut view = view::profile_view(user, roles, me, &self.presence, &self.api_base);
        // The shown server's members are on their way: the roles are not
        // known yet, which is not the same as having none.
        view.roles_pending = self
            .active_server
            .as_deref()
            .filter(|_| !self.home)
            .is_some_and(|server| {
                !self.members.contains_key(server)
                    && self.pending.members.values().any(|asked| asked == server)
            });
        // ProfileCard.tsx "Mutual servers": not on your own card.
        view.member_since = member_since_json(user, member);
        view.badges = crate::badges::display_json(user.badges.as_deref(), self.clock_ms());
        if let Some((_, why)) = self.profile_error.as_ref().filter(|(owner, _)| owner == id) {
            view.load_error = why.clone();
        }
        if let Some((_, _, friends)) = self
            .profile_mutuals
            .as_ref()
            .filter(|(owner, _, f)| owner == id && !view.me && f.count > 0)
        {
            let items: Vec<serde_json::Value> = friends
                .items
                .iter()
                .map(|f| {
                    let name = f
                        .display_name
                        .as_deref()
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .unwrap_or(&f.username);
                    let avatar = view::avatar_url(&self.api_base, f.avatar_url.as_deref(), f.avatar_display.as_ref());
                    let deco = if avatar.is_empty() {
                        String::new()
                    } else {
                        crate::collectibles::decoration_url(f.avatar_display.as_ref())
                    };
                    serde_json::json!({
                        "id": f.id, "name": name, "avatar": avatar, "deco": deco,
                        "initial": view::initials(name).chars().next().map(String::from).unwrap_or_default(),
                    })
                })
                .collect();
            view.mutual_friends =
                serde_json::json!({ "count": friends.count, "items": items }).to_string();
        }
        if let Some((_, mutuals, _)) = self
            .profile_mutuals
            .as_ref()
            .filter(|(owner, m, _)| owner == id && !view.me && m.count > 0)
        {
            let items: Vec<serde_json::Value> = mutuals
                .items
                .iter()
                .map(|s| {
                    serde_json::json!({
                        "id": s.id, "name": s.name,
                        "icon": view::absolute_url(&self.api_base, s.icon_url.as_deref()),
                        "initial": s.name.chars().next().map(|c| c.to_uppercase().to_string()).unwrap_or_default(),
                    })
                })
                .collect();
            view.mutual_servers =
                serde_json::json!({ "count": mutuals.count, "items": items }).to_string();
        }
        view
    }

    pub(super) fn emit_profile(&mut self, fx: &mut Effects) {
        // Closed: the card keeps what it showed while it animates out, and
        // the next card replaces it in one update (never blank between).
        if self.profile.is_none() {
            return;
        }
        let view = self.profile_view();
        if view != self.view.profile {
            self.view.profile = view.clone();
            fx.view(ViewUpdate::Profile(Box::new(view)));
            // The board's live plates follow the same presence.
            if self.board.user_id.is_some() {
                self.sync_board(fx);
            }
        }
    }

    /// The `@` candidates: the shown server's members, or the two of you.
    pub(super) fn mention_candidates(&self) -> Vec<&User> {
        if self.home {
            return match (self.me(), self.active_dm()) {
                (Some(me), Some(dm)) => vec![me, &dm.recipient],
                _ => Vec::new(),
            };
        }
        self.active_server
            .as_ref()
            .and_then(|server| self.members.get(server))
            .map(|list| list.iter().map(|m| &m.user).collect())
            .unwrap_or_default()
    }

    // Home and DMs

    fn enter_home(&mut self, fx: &mut Effects) {
        self.close_voice_panel(fx);
        if !std::mem::replace(&mut self.home, true) {
            fx.view(ViewUpdate::Home(true));
        }
    }

    pub(super) fn leave_home(&mut self, fx: &mut Effects) {
        if std::mem::replace(&mut self.home, false) {
            fx.view(ViewUpdate::Home(false));
        }
    }

    /// Home with no conversation open (the web's `/chat/@me`).
    pub(super) fn select_home(&mut self, fx: &mut Effects) {
        if self.signed_in().is_none() {
            return;
        }
        self.enter_home(fx);
        if let Some(previous) = self.active_channel.clone() {
            self.gateway_send(
                fx,
                Self::channel_frame(GatewayOp::ChannelUnsubscribe, &previous),
            );
        }
        if self.active_channel.is_some() || self.messages.is_some() {
            self.clear_channel(fx);
        }
        self.sync_badges(fx);
        self.sync_members(fx);
    }

    pub(super) fn select_dm(&mut self, fx: &mut Effects, id: &str) {
        let Some(dm) = self.dm(id) else {
            return;
        };
        let name = match dm.recipient.label() {
            "" => dm.name.clone(),
            label => label.to_owned(),
        };
        self.enter_home(fx);
        self.open_text(fx, id, name);
    }

    /// "Message" on a profile: the DM with them, created when there is none
    /// (chat-actions.ts `openDm`).
    pub(super) fn open_dm(&mut self, fx: &mut Effects, user_id: &str) {
        let Some((_, me)) = self.signed_in() else {
            return;
        };
        if user_id.is_empty() || me.id == user_id {
            return;
        }
        let known = self
            .dms
            .iter()
            .find(|dm| dm.recipient.id == user_id)
            .map(|dm| dm.id.clone());
        if let Some(id) = known {
            return self.select_dm(fx, &id);
        }
        let request = ApiRequest::OpenDm {
            user_id: user_id.to_owned(),
        };
        self.pending.open_dm = self.http(fx, request).map(|id| (id, user_id.to_owned()));
    }

    pub(super) fn on_dm_opened(
        &mut self,
        fx: &mut Effects,
        _user_id: &str,
        result: Result<ApiResponse, ApiError>,
    ) {
        match result {
            Ok(ApiResponse::Dm(dm)) => {
                let id = dm.id.clone();
                self.add_dm(fx, *dm);
                self.select_dm(fx, &id);
            }
            Err(error) if error.is_unauthorized() => self.fail(fx, &error),
            // A block either way, or their "who can DM you" setting: the
            // server's sentence says why ("Alex isn't accepting messages
            // from you.").
            Err(error) if crate::store::blocks::block_sentence(&error).is_some() => {
                let sentence = crate::store::blocks::block_sentence(&error).unwrap_or(DM_FAILED);
                fx.view(ViewUpdate::Notice(sentence.to_owned()));
            }
            Ok(_) | Err(_) => fx.view(ViewUpdate::Notice(DM_FAILED.to_owned())),
        }
    }

    pub(super) fn on_dms(&mut self, fx: &mut Effects, result: Result<ApiResponse, ApiError>) {
        let dms = match result {
            Ok(ApiResponse::Dms(dms)) => dms,
            Err(error) if error.is_unauthorized() => return self.fail(fx, &error),
            // The list stays as it was; the next reconnect asks again.
            Ok(_) | Err(_) => return,
        };
        for dm in &dms {
            self.remember_user(&dm.recipient);
        }
        self.dms = dms;
        self.forget_lost_dms();
        self.sync_social(fx);
        self.emit_active_dm(fx);
        self.load_dm_previews(fx);
        // A DM asked for before the list was in (Command::OpenChannel).
        if let Some(id) = self.wanted_dm.take() {
            if self.dm(&id).is_some() {
                self.select_dm(fx, &id);
            }
        }
    }

    /// A DM someone opened (`DM_CHANNEL_CREATE`) or we did: on top.
    pub(super) fn add_dm(&mut self, fx: &mut Effects, dm: DmChannel) {
        if self.dm(&dm.id).is_some() {
            return;
        }
        self.remember_user(&dm.recipient);
        self.dms.insert(0, dm);
        self.sync_dms(fx);
    }

    fn remember_user(&mut self, user: &User) {
        self.names
            .entry(user.id.clone())
            .or_insert_with(|| user.label().to_owned());
    }

    // Status and presence

    /// The status picker: stored over REST (and broadcast to the servers),
    /// and on the gateway so this session's presence follows at once. The
    /// write, or `None` when nothing changed.
    pub(super) fn set_presence(
        &mut self,
        fx: &mut Effects,
        status: &str,
        custom: Option<String>,
    ) -> Option<RequestId> {
        if !STATUSES.contains(&status) {
            return None;
        }
        let custom = custom
            .map(|c| c.trim().to_owned())
            .filter(|c| !c.is_empty());
        let me = self.session.as_mut().and_then(|s| s.me.as_mut())?;
        let status_changed = me.status.as_deref() != Some(status);
        if !status_changed && me.custom_status == custom {
            return None;
        }
        me.status = Some(status.to_owned());
        me.custom_status.clone_from(&custom);
        let me = me.clone();
        fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
        self.persist(fx, CacheWrite::Me(Box::new(me.clone())));
        self.apply_presence(&me.id, status, Some(custom.clone()));
        let request = ApiRequest::SetPresence {
            status: status.to_owned(),
            custom_status: custom,
        };
        let id = self.http(fx, request);
        // Until it lands, a `/me` can come back from before it.
        self.pending.presence.extend(id);
        if status_changed {
            self.gateway_send(fx, status_frame(status));
        }
        self.sync_social(fx);
        id
    }

    /// A status write landed. One that failed leaves the account showing a
    /// status the server does not have: read it back.
    pub(super) fn on_presence_saved(&mut self, fx: &mut Effects, id: RequestId, ok: bool) {
        if !self.pending.presence.remove(&id) {
            return;
        }
        self.pending.presence_settled = self.next_id;
        if !ok {
            // A `/me` already out predates it: ask again.
            self.pending.me = None;
            self.refresh_me(fx);
        }
    }

    /// A `/me` asked for as `id` that may predate our own status write
    /// keeps the status we set (`on_me`); one asked after they all landed
    /// is the account as it is.
    pub(super) fn keep_own_status(&self, id: RequestId, me: &mut User) {
        let predates = !self.pending.presence.is_empty() || id.0 <= self.pending.presence_settled;
        let own = self.me().filter(|own| own.id == me.id);
        if let (true, Some(own)) = (predates, own) {
            me.status.clone_from(&own.status);
            me.custom_status.clone_from(&own.custom_status);
        }
    }

    /// After Ready: a status other than online goes to the new session
    /// (chat-gateway.ts `handleGatewayReady`).
    pub(super) fn send_status(&self, fx: &mut Effects) {
        let status = self
            .me()
            .and_then(|me| me.status.as_deref())
            .filter(|s| *s != "online" && STATUSES.contains(s));
        if let Some(status) = status {
            self.gateway_send(fx, status_frame(status));
        }
    }

    fn apply_presence(&mut self, user_id: &str, status: &str, custom: Option<Option<String>>) {
        match live_status(Some(status)) {
            Some(live) => {
                self.presence.live.insert(user_id.to_owned(), live);
            }
            None => {
                self.presence.live.remove(user_id);
            }
        }
        if let Some(custom) = custom {
            self.presence.custom.insert(user_id.to_owned(), custom);
        }
    }

    pub(super) fn on_presence(&mut self, fx: &mut Effects, update: PresenceUpdateEvent) {
        let PresenceUpdateEvent {
            user_id,
            status,
            custom_status,
            platforms,
            game_activity,
        } = update;
        self.apply_presence_game(&user_id, &status, game_activity.map(|g| g.map(|g| *g)));
        self.presence.reported.insert(user_id.clone());
        if let Some(platforms) = platforms {
            self.presence.platforms.insert(user_id.clone(), platforms);
        }
        self.apply_presence(&user_id, &status, custom_status.clone());
        // Our own status changed on another device: the account row follows.
        let me = self
            .session
            .as_mut()
            .and_then(|s| s.me.as_mut())
            .filter(|me| me.id == user_id && STATUSES.contains(&status.as_str()));
        if let Some(me) = me {
            let before = me.clone();
            me.status = Some(status);
            if let Some(custom) = custom_status {
                me.custom_status = custom;
            }
            if *me != before {
                let me = me.clone();
                fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
                self.persist(fx, CacheWrite::Me(Box::new(me)));
            }
        }
        self.sync_social(fx);
    }

    /// Everyone connected: anyone missing is offline from now on.
    pub(super) fn on_presence_list(&mut self, fx: &mut Effects, list: PresenceList) {
        self.apply_presence_list_games(&list);
        self.presence.listed = true;
        self.presence.live.clear();
        match list.users {
            Some(users) => {
                self.presence.platforms.clear();
                for user in users {
                    self.presence
                        .platforms
                        .insert(user.user_id.clone(), user.platforms.unwrap_or_default());
                    let status = user.status.as_deref().unwrap_or("online");
                    self.apply_presence(&user.user_id, status, user.custom_status);
                }
            }
            None => {
                for id in list.user_ids {
                    self.presence.live.insert(id, "online");
                }
            }
        }
        // Ours is what we chose: the list can predate our op 26.
        if let Some((id, status)) = self
            .me()
            .map(|me| (me.id.clone(), me.status.clone().unwrap_or_default()))
        {
            self.apply_presence(&id, &status, None);
        }
        self.sync_social(fx);
    }

    // Members

    pub(super) fn on_member_add(&mut self, fx: &mut Effects, add: GuildMemberAdd) {
        let GuildMemberAdd {
            server_id,
            user,
            roles,
        } = add;
        // The servers you share with them may have changed: theirs alone,
        // unless it is you (then every card's mutual servers).
        if self.me().is_some_and(|me| me.id == user.id) {
            self.stale_profiles(fx, true);
        } else {
            self.stale_profile(fx, &user.id);
        }
        if self.me().is_some_and(|me| me.id == user.id) {
            // Joined elsewhere: its events, then the server list.
            let subscribe = ServerSubscribe {
                server_id: server_id.clone(),
            };
            self.gateway_send(fx, frame(GatewayOp::ServerSubscribe, &subscribe));
            self.pending.servers = self.http(fx, ApiRequest::Servers);
        }
        self.remember_user(&user);
        // A member who just joined is online (chat-gateway.ts `USER_ONLINE`).
        if self.presence.listed && !self.presence.live.contains_key(&user.id) {
            self.presence.live.insert(user.id.clone(), "online");
        }
        if let Some(list) = self.members.get_mut(&server_id) {
            match list.iter().position(|m| m.user.id == user.id) {
                // An update keeps when they joined.
                Some(i) => {
                    let joined_at = list[i].joined_at.take();
                    list[i] = Member {
                        user,
                        roles,
                        joined_at,
                    };
                }
                None => list.push(Member {
                    user,
                    roles,
                    joined_at: None,
                }),
            }
        }
        self.sync_social(fx);
    }

    pub(super) fn on_member_remove(&mut self, fx: &mut Effects, remove: GuildMemberRemove) {
        let GuildMemberRemove { server_id, user_id } = remove;
        if self.me().is_some_and(|me| me.id == user_id) {
            self.stale_profiles(fx, true);
        } else {
            self.stale_profile(fx, &user_id);
        }
        if self.me().is_some_and(|me| me.id == user_id) {
            // Kicked, banned or left elsewhere: out of its voice channel,
            // then the server list (which moves off the server if shown).
            let in_call = self.voice.as_ref().is_some_and(|call| {
                self.channels
                    .get(&server_id)
                    .is_some_and(|tree| tree.get(&call.channel_id).is_some())
            });
            if in_call {
                self.leave_voice(fx);
            }
            self.members.remove(&server_id);
            self.pending.servers = self.http(fx, ApiRequest::Servers);
        } else if let Some(list) = self.members.get_mut(&server_id) {
            list.retain(|m| m.user.id != user_id);
        }
        self.sync_social(fx);
    }

    pub(super) fn on_member_update(&mut self, fx: &mut Effects, update: GuildMemberUpdate) {
        let member = self
            .members
            .get_mut(&update.server_id)
            .and_then(|list| list.iter_mut().find(|m| m.user.id == update.user_id));
        if let Some(member) = member {
            member.roles = update.roles.unwrap_or_default();
        }
        self.sync_social(fx);
    }

    /// A user changed their profile: every copy of them follows.
    pub(super) fn on_profile_update(&mut self, fx: &mut Effects, update: &UserProfileUpdate) {
        let id = update.user_id.as_str();
        let members = self.members.values_mut().flatten().map(|m| &mut m.user);
        let recipients = self.dms.iter_mut().map(|dm| &mut dm.recipient);
        for user in members.chain(recipients).filter(|u| u.id == id) {
            update.apply(user);
        }
        if let Some((_, Some(full))) = self.profile.as_mut().filter(|(user, _)| user == id) {
            update.apply(full);
        }
        if let Some(entry) = self.profile_cache.get_mut(id) {
            update.apply(&mut entry.user);
        }
        let me = self
            .session
            .as_mut()
            .and_then(|s| s.me.as_mut())
            .filter(|me| me.id == id);
        if let Some(me) = me {
            update.apply(me);
            let me = me.clone();
            fx.view(ViewUpdate::Me(view::me(&me, &self.api_base)));
            self.persist(fx, CacheWrite::Me(Box::new(me)));
        }
        if let Some(user) = self.known_user(id) {
            let name = user.label().to_owned();
            self.names.insert(id.to_owned(), name);
        }
        // Their messages in the open channel wear the new look at once
        // (the web reads authors from the member list).
        let authored: Vec<(usize, String)> = self
            .messages
            .as_ref()
            .map(|log| {
                log.iter()
                    .enumerate()
                    .filter(|(_, m)| m.author_id == id)
                    .map(|(i, m)| (i, m.id.clone()))
                    .collect()
            })
            .unwrap_or_default();
        if !authored.is_empty() {
            let indices: Vec<usize> = authored.iter().map(|(i, _)| *i).collect();
            self.touch_rows(fx, &indices, |state| {
                let Some(log) = state.messages.as_mut() else {
                    return;
                };
                for (_, message_id) in &authored {
                    if let Some(author) = log.get_mut(message_id).and_then(|m| m.author.as_mut()) {
                        update.apply(std::sync::Arc::make_mut(author));
                    }
                }
            });
        }
        self.sync_social(fx);
        self.sync_roster(fx);
        self.sync_shop(fx);
    }

    // The popout

    /// How long a fetched profile is current: a reopen inside it asks
    /// nothing, after it the card paints from the cache and refreshes.
    const PROFILE_FRESH_MS: i64 = 60_000;
    /// Profiles kept for the session, least recently used out first.
    const PROFILES_KEPT: usize = 200;

    /// Opens a user's popout (and fetches their full profile), or closes it.
    pub(super) fn show_profile(&mut self, fx: &mut Effects, user_id: Option<String>) {
        self.profile_error = None;
        let Some(id) = user_id.filter(|id| !id.is_empty()) else {
            // Closed: the card stays as it was until the next one opens.
            self.profile = None;
            self.profile_mutuals = None;
            return;
        };
        // A profile fetched before (an earlier open, or a hover's prefetch)
        // shows at once, mutual servers and friends with it.
        let tick = self.profile_tick + 1;
        let cached = self.profile_cache.get_mut(&id).map(|entry| {
            entry.used = tick;
            (
                entry.user.clone(),
                entry.mutuals.clone(),
                entry.friends.clone(),
            )
        });
        if cached.is_some() {
            self.profile_tick = tick;
        }
        let fresh = self.profile_fresh(&id);
        match cached {
            Some((user, mutuals, friends)) => {
                self.profile_mutuals = Some((id.clone(), mutuals, friends));
                self.profile = Some((id.clone(), Some(user)));
            }
            None => {
                self.profile_mutuals = None;
                self.profile = Some((id.clone(), None));
            }
        }
        if !fresh {
            self.fetch_profile(fx, &id);
        }
        self.emit_profile(fx);
    }

    /// The epoch a fetch for `id` asked now carries: that of the newest
    /// change that covers them.
    fn profile_epoch_of(&self, id: &str) -> u64 {
        self.profile_marks
            .get(id)
            .copied()
            .unwrap_or(0)
            .max(self.profile_all)
    }

    /// The cache holds `id` and it is still current.
    fn profile_fresh(&self, id: &str) -> bool {
        self.profile_cache.get(id).is_some_and(|entry| {
            entry.epoch >= self.profile_epoch_of(id)
                && self.clock_ms() - entry.at_ms < Self::PROFILE_FRESH_MS
        })
    }

    /// The epoch of the ask for `id` that is out, if one is.
    fn profile_in_flight(&self, id: &str) -> Option<u64> {
        self.pending
            .profile_prefetch
            .values()
            .filter(|(asked, _)| asked == id)
            .map(|(_, epoch)| *epoch)
            .max()
    }

    /// Asks for `id`'s profile, unless that is you. One ask per user is out
    /// at a time: an ask that is current is joined; one that a later change
    /// has outdated is joined too, and one follow-up goes out when it
    /// answers however many changes land meanwhile.
    fn fetch_profile(&mut self, fx: &mut Effects, id: &str) {
        if id.is_empty() || self.me().is_some_and(|me| me.id == id) {
            return;
        }
        let epoch = self.profile_epoch_of(id);
        match self.profile_in_flight(id) {
            Some(asked) if asked >= epoch => return,
            Some(_) => {
                self.profile_dirty.insert(id.to_owned());
                return;
            }
            None => {}
        }
        let request = ApiRequest::Profile {
            user_id: id.to_owned(),
        };
        if let Some(request_id) = self.http(fx, request) {
            self.pending
                .profile_prefetch
                .insert(request_id, (id.to_owned(), epoch));
        }
    }

    /// The ask that was out answered after a newer change: ask again, unless
    /// what it brought already covers the change.
    fn refetch_outdated_profile(&mut self, fx: &mut Effects, id: &str) {
        let current = self
            .profile_cache
            .get(id)
            .is_some_and(|entry| entry.epoch >= self.profile_epoch_of(id));
        if !current {
            self.fetch_profile(fx, id);
        }
    }

    /// What every cached profile holds may have changed (you joined or
    /// left a server): they still paint but refetch on use, and the open
    /// card refetches now when `refetch_open`.
    pub(super) fn stale_profiles(&mut self, fx: &mut Effects, refetch_open: bool) {
        self.profile_epoch += 1;
        self.profile_all = self.profile_epoch;
        // The mark for everyone covers the marks for single users.
        self.profile_marks.clear();
        if refetch_open {
            if let Some(id) = self.profile.as_ref().map(|(id, _)| id.clone()) {
                self.fetch_profile(fx, &id);
            }
        }
    }

    /// What `id`'s cached profile holds may have changed (they joined or
    /// left a server): theirs alone is stale, and their card refetches now
    /// when it is the open one. Nobody else's does.
    pub(super) fn stale_profile(&mut self, fx: &mut Effects, id: &str) {
        let open = self.profile.as_ref().is_some_and(|(open, _)| open == id);
        if !open && !self.profile_cache.contains_key(id) && self.profile_in_flight(id).is_none() {
            // Nothing of theirs is held: the next ask is a fresh one.
            return;
        }
        self.profile_epoch += 1;
        self.profile_marks.insert(id.to_owned(), self.profile_epoch);
        if self.profile_marks.len() > 2 * Self::PROFILES_KEPT {
            let open = self.profile.as_ref().map(|(open, _)| open.as_str());
            let (cache, asks) = (&self.profile_cache, &self.pending.profile_prefetch);
            self.profile_marks.retain(|user, _| {
                Some(user.as_str()) == open
                    || cache.contains_key(user)
                    || asks.values().any(|(asked, _)| asked == user)
            });
        }
        if open {
            self.fetch_profile(fx, id);
        }
    }

    /// A relationship with `id` changed: theirs, and everyone's mutual
    /// friends with it. Only their card refetches, if it is the open one;
    /// the others refetch when they are next used.
    pub(super) fn stale_relationship_profiles(&mut self, fx: &mut Effects, id: &str) {
        self.stale_profiles(fx, false);
        if self.profile.as_ref().is_some_and(|(open, _)| open == id) {
            self.fetch_profile(fx, id);
        }
    }

    /// A profile fetch answered (a show, a hover's prefetch or a refresh).
    pub(super) fn on_profile_fetch(
        &mut self,
        fx: &mut Effects,
        user_id: &str,
        epoch: u64,
        result: Result<ApiResponse, ApiError>,
    ) {
        // Only the card for this user cares how it went.
        let open = self.profile.as_ref().is_some_and(|(id, _)| id == user_id);
        // A change landed while this was out: its follow-up goes out below.
        let outdated = self.profile_dirty.remove(user_id);
        match result {
            Ok(ApiResponse::Profile(user, mutuals, friends)) => {
                self.cache_profile(&user, &mutuals, &friends, epoch);
                if let Some((_, full)) = self.profile.as_mut().filter(|(id, _)| id == user_id) {
                    // An older answer never replaces a newer one.
                    if let Some(entry) = self.profile_cache.get(user_id) {
                        *full = Some(entry.user.clone());
                        self.profile_mutuals = Some((
                            user_id.to_owned(),
                            entry.mutuals.clone(),
                            entry.friends.clone(),
                        ));
                    }
                    self.profile_error = None;
                }
                self.emit_profile(fx);
                if outdated {
                    self.refetch_outdated_profile(fx, user_id);
                }
            }
            Err(error) if error.is_unauthorized() && open => self.fail(fx, &error),
            // The card keeps what the lists knew; the full profile says why
            // the rest is missing and offers Try again. A hover's prefetch
            // and a refresh behind a painted card fail silently.
            Err(error) => {
                // Before the retry check below: the card is not failed
                // while the follow-up is on its way.
                if outdated {
                    self.refetch_outdated_profile(fx, user_id);
                }
                let missing = self
                    .profile
                    .as_ref()
                    .is_some_and(|(id, full)| id == user_id && full.is_none());
                let retrying = self
                    .pending
                    .profile_prefetch
                    .values()
                    .any(|(id, _)| id == user_id);
                if missing && !retrying {
                    let name = self
                        .known_user(user_id)
                        .map(|u| u.label().to_owned())
                        .unwrap_or_else(|| "this user".to_owned());
                    let why =
                        super::media::describe_error(&error, &format!("load {name}'s profile"));
                    self.profile_error = Some((user_id.to_owned(), why));
                    self.emit_profile(fx);
                }
            }
            Ok(_) => {}
        }
    }

    /// Keeps a fetched profile (the newest ask wins), dropping the least
    /// recently used when the cache is full.
    fn cache_profile(
        &mut self,
        user: &User,
        mutuals: &yap_protocol::rest::MutualServers,
        friends: &yap_protocol::rest::MutualFriends,
        epoch: u64,
    ) {
        if self
            .profile_cache
            .get(&user.id)
            .is_some_and(|entry| entry.epoch > epoch)
        {
            return;
        }
        if self.profile_cache.len() >= Self::PROFILES_KEPT
            && !self.profile_cache.contains_key(&user.id)
        {
            let oldest = self
                .profile_cache
                .iter()
                .min_by_key(|(_, entry)| entry.used)
                .map(|(id, _)| id.clone());
            if let Some(oldest) = oldest {
                self.profile_cache.remove(&oldest);
            }
        }
        self.profile_tick += 1;
        self.profile_cache.insert(
            user.id.clone(),
            super::super::state::ProfileEntry {
                user: user.clone(),
                mutuals: mutuals.clone(),
                friends: friends.clone(),
                at_ms: self.clock_ms(),
                used: self.profile_tick,
                epoch,
            },
        );
    }

    /// The pointer rests on a name or avatar that opens a popout: its
    /// profile is fetched once, so the card opens with its banner.
    pub(super) fn prefetch_profile(&mut self, fx: &mut Effects, user_id: String) {
        if user_id.is_empty() || self.profile_fresh(&user_id) {
            return;
        }
        self.fetch_profile(fx, &user_id);
    }
}

/// resolveProfileReferenceDate: the join date in the shown server, else the
/// account's creation, as `{label, value}` JSON with the date as
/// `Nov 5, 2026` in UTC; empty without either.
pub(super) fn member_since_json(
    user: &yap_protocol::rest::User,
    member: Option<&yap_protocol::rest::Member>,
) -> String {
    let date = |v: &serde_json::Value| match v {
        serde_json::Value::String(s) => crate::store::time::parse_rfc3339(s),
        serde_json::Value::Number(n) => n.as_f64().filter(|n| *n > 0.0).map(|n| n as i64),
        _ => None,
    };
    let since = member
        .and_then(|m| m.joined_at.as_ref())
        .and_then(date)
        .map(|ms| ("Member Since", ms))
        .or_else(|| {
            user.created_at
                .as_deref()
                .and_then(crate::store::time::parse_rfc3339)
                .map(|ms| ("Account Created", ms))
        });
    since.map_or_else(String::new, |(label, ms)| {
        let value = crate::store::time::local_date(ms, crate::store::time::LocalOffset::UTC, false);
        serde_json::json!({ "label": label, "value": value }).to_string()
    })
}
