//! What changes the state: user intents, effect results, gateway and voice events.

use serde_json::Value;
use yap_protocol::opcode::{GatewayCloseCode, GatewayOp};
use yap_protocol::payload::{
    CallRing, CallRingStop, CallRinging, ChannelDeleteEvent, ChannelUpdateEvent, GuildDelete,
    GuildMemberAdd, GuildMemberRemove, GuildMemberUpdate, MessageDeleteEvent, MessageUnpinEvent,
    NotificationsRead, PresenceList, PresenceUpdateEvent, ReactionEvent, RelationshipRemove,
    TypingStartEvent, UserProfileUpdate, VoiceChannelStateUpdate, VoiceChannelStates,
};
use yap_protocol::rest::{
    DmChannel, Message, MessagePatch, Notification, ReadState, Relationship, Server,
};

use yap_cache::Snapshot;

use super::{ApiResponse, CallId, RequestId, SessionId, SignInId, VoiceUpdate};
use crate::api::{ApiError, Token};

/// What the UI asks for.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    Start,
    /// The connection strip's Retry / Retry now (ConnectionBanner.tsx
    /// `wake`): the gateway tries again at once instead of after its backoff.
    RetryGateway,
    /// The window is on screen (`false`: minimised or hidden to the tray).
    WindowShown(bool),
    /// A phone app went to the background (`true`) or came back. After
    /// [`super::reduce::SUSPEND_GRACE`] in the background the gateway
    /// closes (the phone's pushes take over); in front again it reconnects
    /// at once, and its Ready refetches what is on screen. The desktop
    /// never sends it: a hidden window keeps its gateway.
    Suspend(bool),
    /// This device's push token for whoever is signed in
    /// (`POST /api/push-tokens`, as the Expo app sends it): registered once
    /// the session's `me` is known, and again for each account signed in
    /// later. `platform` is `android` or `ios`; `format` `native` asks for
    /// the data-only pushes the app draws itself; `app_variant` names the
    /// build. A new token (rotation) replaces the old one.
    RegisterPush {
        token: String,
        platform: String,
        format: Option<String>,
        app_variant: Option<String>,
    },
    /// Forget the token on the server (`DELETE /api/push-tokens`) and stop
    /// registering it: the device gets no more pushes. [`Command::SignOut`]
    /// unregisters by itself first (while the session can still ask), and
    /// keeps the token for the next account.
    UnregisterPush,
    StartSignIn,
    CancelSignIn,
    UseToken(String),
    SignOut,
    SelectServer(String),
    /// Home: the DM list instead of a server, no conversation open.
    SelectHome,
    /// The rail's Home key (useChatPageLogic.ts `handleSelectServer("@me")`):
    /// the DM opened last, when it is still in the list, else Home.
    SelectHomeLast,
    /// Alt+Up/Down (native only): the previous or next text channel in the
    /// sidebar's order (the DM list at Home), wrapping; `unread`: only
    /// unread ones.
    NavigateChannel {
        forward: bool,
        unread: bool,
    },
    /// Ctrl+Alt+Up/Down: the previous or next server in the rail, Home
    /// first, wrapping.
    NavigateServer {
        forward: bool,
    },
    /// A text channel, a voice channel's view, or a DM.
    SelectChannel(String),
    /// Opens the DM with a user, creating it when there is none.
    OpenDm(String),
    /// The pointer rests on a channel row (or the switcher highlights it):
    /// fetch its newest page into the warm cache, unless it is warm and
    /// fresh. Never changes what is on screen.
    PrefetchChannel(String),
    /// Opens a channel or DM by id from anywhere, switching servers first
    /// when it is in another one (a toast click). `server_id` is the toast's
    /// hint, used when no loaded tree has the channel.
    OpenChannel {
        channel_id: String,
        server_id: Option<String>,
    },
    /// A toast's inline Reply (desktop-toasts.ts `notification-reply`):
    /// posts `content` to `channel_id` as a reply to `message_id`, whether
    /// the channel is open or not. Stamped like [`Command::Send`].
    ToastReply {
        channel_id: String,
        message_id: String,
        content: String,
        nonce: String,
        sent_at: String,
    },
    /// A toast's Mark as read (`notification-mark-read`): the channel and
    /// its unread notifications are read, open or not.
    ToastMarkRead(String),
    /// What a Windows toast's click or button asked for: `command` runs only
    /// while `account`, the one the toast was shown for, is signed in.
    FromToast {
        account: String,
        command: Box<Command>,
    },
    /// The server rail menu's Mark as read (ServerList.tsx, ChatPageClient
    /// `onMarkServerRead`): every channel of the server with messages after
    /// its read mark is read, and the server's unread notifications too.
    MarkServerRead(String),
    /// The chosen status (`online`, `idle`, `dnd`, `offline` = invisible)
    /// and custom status (`None` clears it).
    SetStatus {
        status: String,
        custom_status: Option<String>,
    },
    /// Opens a user's popout; `None` closes it.
    ShowProfile(Option<String>),
    /// The pointer rests on what opens a user's popout: fetch their profile
    /// now, so the card opens with its banner and effect at once.
    PrefetchProfile(String),
    /// Closes the popout if it still shows this user (a closing card must
    /// not empty the one that opened after it).
    HideProfile(String),
    /// Post to the open channel. The UI stamps the nonce and the local send
    /// time (the store has no clock or randomness), so the pending row can
    /// show at once and the echo can find it.
    Send {
        content: String,
        reply_to_id: Option<String>,
        nonce: String,
        sent_at: String,
    },
    /// Post a failed send again, with the same nonce.
    RetrySend(String),
    /// Drop a failed send's row.
    DiscardSend(String),
    EditMessage {
        message_id: String,
        content: String,
    },
    DeleteMessage(String),
    /// The composer has text (the UI throttles this to every 3 s).
    Typing,
    /// The composer's text after a pause (or a paste): links in it that are
    /// complete are resolved early (prefetch.rs).
    PrefetchEmbeds {
        text: String,
        pasted: bool,
    },
    /// The message list is scrolled near its top: load the page before.
    LoadOlder,
    /// Whether the message list is at its newest end.
    SetAtBottom(bool),
    /// The top-most message on screen while the list is scrolled up: the
    /// channel reopens there (useChatArea.ts `SET_SCROLL_POSITION`).
    ScrollAt(String),
    /// The open voice channel's text chat beside its view
    /// (useChatPageLogic.ts `SET_VOICE_TEXT`).
    ShowVoiceChat(bool),
    /// The top-most message on screen (reported with the end): its
    /// mentions and everything below it have been seen.
    SeenFrom(String),
    /// Whether the window has focus.
    SetFocused(bool),
    /// Mark the open channel read and drop its "New" divider.
    MarkRead,
    /// The channel menu's Mark as read (ChannelSidebar.tsx
    /// `markChannelRead`): that channel, open or not.
    MarkChannelRead(String),
    /// A category label's click: collapse it, or expand it again
    /// (ChannelSidebar.tsx `TOGGLE_CATEGORY`).
    ToggleCategory(String),
    /// Adds the user's reaction, or removes it when it is there.
    ToggleReaction {
        message_id: String,
        emoji: String,
    },
    /// Files for the open channel's composer tray; each starts uploading.
    AddUploads(Vec<UploadFile>),
    /// Cancels an upload, or removes its tile.
    RemoveUpload(String),
    /// "Remove the big ones": every too-big card in the open channel's tray.
    RemoveOversizedUploads,
    RetryUpload(String),
    /// Marks a finished upload as sensitive (or not).
    SetUploadSensitive {
        local_id: String,
        nsfw: bool,
    },
    /// A new GIF picker query (empty: trending) for a media type, from
    /// `klipy` or `tenor`.
    GifSearch {
        query: String,
        media_type: String,
        provider: String,
    },
    /// The picker opened: the feeds kept from its last open are dropped.
    GifReset,
    /// The picker's start screen: the categories and the Trending tile.
    GifStart {
        media_type: String,
        provider: String,
    },
    /// The picker shows the saved favourites of a media type.
    GifFavorites {
        media_type: String,
    },
    /// Search terms for what is typed (two characters or more).
    GifTerms {
        query: String,
        provider: String,
    },
    /// A tile's star (its row id): saves or removes that item.
    GifTileFavorite(String),
    /// The next page of the GIF picker.
    GifMore,
    /// Sends a GIF picker tile (its row id) to the open channel at once.
    SendGif {
        gif_id: String,
        reply_to_id: Option<String>,
        nonce: String,
        sent_at: String,
    },
    /// Saves a file to `dest` (chosen by the UI); `open` it afterwards.
    Download {
        url: String,
        dest: String,
        open: bool,
    },
    /// The `@` query in the composer, or `None` when no suggestion list is open.
    MentionQuery(Option<String>),
    /// A typed `@name` under the pointer in the composer (its tooltip), or
    /// `None` when the pointer left it.
    MentionHover(Option<String>),
    JoinVoice(String),
    /// The user flipped "Voice channel joins" (the account's setting, on by
    /// default): shown at once, saved with `PATCH /api/update-profile`,
    /// put back if the save fails.
    SetVoiceJoinNotify(bool),
    /// This device kept the setting locally before the account had it and
    /// turned it off, and the signed-in account has not had that yet (the
    /// shell keeps track per user). Written to the account once (when the
    /// account says on), then the shell hears
    /// [`ViewUpdate::VoiceJoinSynced`](super::ViewUpdate). Sign-out drops it.
    VoiceJoinMigrate {
        /// The account the shell asks for; ignored unless it is the
        /// signed-in one (a stale ask from the last account).
        user_id: String,
    },
    /// A voice join card's click, or the shell saying it closed: the next
    /// join to that channel starts a new card.
    VoiceJoinCard {
        channel_id: String,
        server_id: String,
        action: super::VoiceJoinAction,
    },
    /// Joins a meeting room (`crate::rooms`) under `name`, signed in or
    /// not, leaving any other call first. Left with [`Command::LeaveVoice`].
    JoinRoom {
        slug: String,
        name: String,
    },
    LeaveVoice,
    SetVoiceMuted(bool),
    /// Deafen (or not). Like mute, it is kept between calls.
    SetVoiceDeafened(bool),
    /// Flips mute from what is kept now (a hotkey, which cannot see the
    /// view): [`Command::SetVoiceMuted`] with the other value.
    ToggleVoiceMuted,
    /// Flips deafen the same way.
    ToggleVoiceDeafened,
    /// Watch (or stop watching) a participant's share in the call.
    WatchStream {
        participant_id: String,
        watch: bool,
    },
    /// Watch stream was clicked for someone sharing in `channel_id`: their
    /// share goes on stage once its tile exists ([`VoiceView::awaited_share`]).
    /// An empty `user_id` gives the click up, or says it was taken.
    AwaitShare {
        channel_id: String,
        user_id: String,
    },
    /// Our camera on or off in the call (useVoiceChannel.ts `toggleCamera`).
    SetVoiceCamera(bool),
    /// The camera capture failed before it could go out: off, with the
    /// reason (`missing`, `busy` or `unknown`).
    VoiceCameraFailed(String),
    /// Share a source in the call (the picker's Go live).
    StartVoiceShare(super::VoiceShare),
    /// Stop sharing.
    StopVoiceShare,
    /// The share's audio on or off.
    SetVoiceShareAudio(bool),
    /// The share's quality preset.
    SetVoiceShareQuality(String),
    /// The spatial panel's edit: the room's new state, as JSON.
    SetVoiceSpatial(String),
    /// Settings → Account: the email and sign-in methods from Kova.
    LoadAccount,
    /// Settings → Sessions.
    LoadSessions,
    /// Settings → Yap Loud: whether billing is on (the Upgrade key).
    LoadBilling,
    /// Settings → Privacy: the shared message links.
    LoadShares,
    /// Revoke a shared message link.
    RevokeShare(String),
    /// Settings → Account → Display name (empty clears it).
    SaveDisplayName(String),
    /// The profile editor's Save.
    SaveProfile(Box<ProfileDraft>),
    /// The media filter level (`high`, `medium`, `low`, `off`).
    SetMediaFilter(String),
    /// Settings → Privacy → "Share my activity".
    SetShareActivity(bool),
    /// Settings → Privacy → "Who can DM you" (`everyone`,
    /// `friends_and_servers`, `nobody`; [`crate::dm_permission`]).
    SetDmPermission(String),
    /// What local game detection sees now (`None`: no game, detection off
    /// or the game hidden). Sent to the gateway only when it changes.
    SetGameActivity(Option<Box<yap_protocol::game_activity::GameActivity>>),
    /// Save the theme to the account (useAppearanceTheme `persistAppearance`):
    /// `sync` off clears the saved theme.
    SaveTheme {
        theme: Option<String>,
        sync: bool,
    },
    /// Server settings, channel settings and the tree's management.
    Admin(super::AdminCommand),
    /// Shows a message (useChatArea.ts `handleJumpToMessage`): its channel
    /// opens first when another one is open (as `OpenChannel`); a loaded
    /// message is highlighted, anything else replaces the list with the
    /// window around it (`around=`), detached from the newest end.
    JumpToMessage {
        channel_id: String,
        message_id: String,
    },
    /// The detached list is near its end: load the page after it
    /// (`handleLoadAfter`).
    LoadNewer,
    /// "Jump to present": the newest page again (`handleJumpToPresent`).
    JumpToPresent,
    /// The thread panel.
    Thread(super::ThreadCommand),
    /// The pins panel, and pinning.
    Pins(super::PinsCommand),
    /// Message search (the search panel).
    Search(super::SearchCommand),
    /// Friends and relationships.
    Friends(super::FriendsCommand),
    /// Create a server, the invite landing and links into the app.
    Invites(super::InviteCommand),
    /// The soundboard, Listen Together and activities.
    Apps(super::apps::AppsCommand),
    /// The collectibles shop and pickers.
    Shop(super::shop::ShopCommand),
    /// The full profile's board column.
    Board(super::board::BoardCommand),
    /// A TikTok or Instagram card asks for its media.
    Embeds(super::embeds::EmbedsCommand),
    /// The GIF and clip favourites' stars.
    Favorites(super::favorites::FavoritesCommand),
    /// Notification levels and mutes (a server's, channel's or DM's menu).
    Notify(super::notify::NotifyCommand),
    /// The account's camera backgrounds.
    Backgrounds(super::backgrounds::BackgroundsCommand),
    /// Clear one of our messages' link previews (the embed's x).
    RemoveEmbeds(String),
    /// The inbox, who reacted, the details tabs and the other extras.
    Extras(super::extras::ExtrasCommand),
    /// Delete account, and the restore screen.
    Deletion(super::deletion::DeletionCommand),
    /// DM calls, moves, stickers and the voice details.
    Calls(super::calls::CallsCommand),
    /// The site announcement banner.
    Site(super::site::SiteCommand),
    /// Settings › Connections (the Steam link).
    Connections(super::connections::ConnectionsCommand),
    /// The app is quitting: leave the call (its sockets close cleanly).
    Quit,
}

/// What the profile editor saves. Colours are `#RRGGBB` or `None` (Auto);
/// a picked image is a local file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProfileDraft {
    pub pronouns: String,
    pub bio: String,
    /// The custom status when the editor's field was changed from what it
    /// loaded: `None` leaves the account's, `Some("")` clears it.
    pub custom_status: Option<String>,
    pub accent_color: Option<String>,
    pub background_color: Option<String>,
    pub banner_color: Option<String>,
    /// A new avatar (path, content type).
    pub avatar: Option<(String, String)>,
    pub remove_avatar: bool,
    /// A recent avatar to use again (its stored URL), when no new one
    /// was picked.
    pub avatar_url: Option<String>,
    /// A new banner (path, content type).
    pub banner: Option<(String, String)>,
    pub remove_banner: bool,
    /// The frame editor's crop (AvatarFrameEditor.tsx): `None` leaves the
    /// stored one, `Some(None)` saves none.
    pub avatar_crop: Option<Option<crate::settings::AvatarCrop>>,
    /// The display-name style as the views carry it
    /// (`view::name_style`): `None` leaves it, `Some("")` clears it.
    pub name_style: Option<String>,
    /// A new nameplate (path, content type): a picture or a video.
    pub nameplate: Option<(String, String)>,
    /// Delete the uploaded nameplate.
    pub remove_nameplate: bool,
}

/// A file the user picked, pasted or dropped, as the UI read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UploadFile {
    pub local_id: String,
    pub path: String,
    pub name: String,
    pub size: u64,
    pub content_type: String,
}

/// Everything [`super::reduce`] consumes.
#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    User(Command),
    /// A command stamped with the wall clock it was given at (epoch ms):
    /// what decides whether a warm channel needs its refetch.
    UserAt {
        command: Command,
        now_ms: i64,
    },
    /// A channel's newest window read from disk (`Effect::LoadWindow`),
    /// oldest first; empty when there was none.
    WindowLoaded {
        channel_id: String,
        messages: Vec<Message>,
    },
    /// The stored session, if there is one.
    TokenLoaded(Option<Token>),
    /// The last session's snapshot, if the cache has one.
    SnapshotLoaded(Option<Box<Snapshot>>),
    /// The catalog kept on disk (as served) and when it was fetched.
    CatalogLoaded(Option<(serde_json::Value, i64)>),
    Http {
        id: RequestId,
        result: Result<ApiResponse, ApiError>,
    },
    SignIn {
        attempt: SignInId,
        event: SignInEvent,
    },
    Gateway {
        session: SessionId,
        event: GatewayEvent,
    },
    Voice {
        call: CallId,
        update: VoiceUpdate,
    },
    /// An upload's bytes sent so far.
    UploadProgress {
        id: RequestId,
        sent: u64,
    },
    /// The local player's report.
    Audio(super::apps::AudioEvent),
    /// One typer's timeout; only the newest event of theirs clears them.
    TypingExpired {
        user_id: String,
        generation: u64,
    },
    /// A while after a gateway Ready or Resumed: rosters nobody resent are
    /// empty now. Only the newest check counts.
    VoiceRosterCheck {
        generation: u64,
    },
    /// The quiet after a gateway Ready or Resumed is over: joins announce
    /// again. Only the newest counts.
    VoiceJoinQuietEnd {
        generation: u64,
    },
    /// The window has been hidden for [`super::reduce::STANDBY_HIDDEN_GRACE`].
    /// Only the newest hide counts.
    StandbyHidden {
        generation: u64,
    },
    /// A launch without a cached view could not reach `me` (no network, the
    /// server down): ask again, if this session is still booting.
    BootRetry {
        session: SessionId,
    },
    /// The app has been in the background for
    /// [`super::reduce::SUSPEND_GRACE`]. Only the newest suspend counts.
    SuspendElapsed {
        generation: u64,
    },
    /// The site announcement is due again
    /// ([`crate::site_config::REFRESH`] after the last answer). Only the
    /// newest timer counts.
    SiteRefresh {
        generation: u64,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum SignInEvent {
    DeviceCode { user_code: String, url: String },
    Approved(Token),
    Failed(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum GatewayEvent {
    /// Ready (op 2): a fresh session. After a drop, events in the gap are
    /// lost, so what is on screen is refetched.
    Ready,
    /// Resumed (op 9): the server replayed what was missed and kept the
    /// subscriptions, so nothing is refetched.
    Resumed,
    /// The socket dropped; the gateway reconnects on its own.
    Closed,
    /// A connect failed or the socket dropped, and retry `attempt` (from 1
    /// since the last ready) is scheduled. `offline`: the last try never
    /// left the device (no network), as `navigator.onLine` would say.
    Reconnecting {
        attempt: u32,
        offline: bool,
    },
    /// A ticket fetch got a 401.
    SessionExpired,
    /// A ticket fetch got 403 `ACCOUNT_PENDING_DELETION`.
    PendingDeletion,
    /// The rate limit dropped our op 36 (CallInitiate).
    CallRateLimited,
    Dispatch(Dispatch),
}

impl GatewayEvent {
    /// What an Error frame (op 18) means to the store; most mean nothing.
    pub fn of_error(data: &Value) -> Option<Self> {
        let is = |key: &str, value: u16| data[key].as_u64() == Some(value.into());
        (is("code", GatewayCloseCode::RateLimited.into())
            && is("op", GatewayOp::CallInitiate.into()))
        .then_some(Self::CallRateLimited)
    }
}

/// The gateway dispatches the store handles, decoded.
#[derive(Debug, Clone, PartialEq)]
pub enum Dispatch {
    MessageCreate(Box<Message>),
    /// A partial update: only the fields present changed.
    MessagePatch(MessagePatch),
    MessageDelete(MessageDeleteEvent),
    ReactionAdd(ReactionEvent),
    ReactionRemove(ReactionEvent),
    TypingStart(TypingStartEvent),
    ReadStateUpdate(ReadState),
    NotificationCreate(Box<Notification>),
    NotificationsRead(NotificationsRead),
    /// Every notification was cleared.
    NotificationsClear,
    /// The server list changed (`USER_SERVERS_UPDATE`, or a `GUILD_UPDATE`
    /// whose body does not decode).
    ServersChanged,
    /// A server's settings changed: the server as stored now.
    GuildUpdate(Box<Server>),
    GuildDelete(GuildDelete),
    /// A channel was created or changed, or the tree must be refetched.
    ChannelUpdate(Box<ChannelUpdateEvent>),
    ChannelDelete(ChannelDeleteEvent),
    /// Who is in each voice channel (after a subscribe): replaces them all.
    VoiceChannelStates(VoiceChannelStates),
    /// One voice channel's roster changed.
    VoiceChannelState(VoiceChannelStateUpdate),
    PresenceUpdate(PresenceUpdateEvent),
    /// Everyone connected (after a channel subscribe).
    PresenceList(PresenceList),
    MemberAdd(Box<GuildMemberAdd>),
    MemberRemove(GuildMemberRemove),
    MemberUpdate(GuildMemberUpdate),
    DmCreate(Box<DmChannel>),
    ProfileUpdate(Box<UserProfileUpdate>),
    /// A message was pinned: the whole message (pins.ts).
    MessagePin(Box<Message>),
    MessageUnpin(MessageUnpinEvent),
    /// A relationship was made or changed (`RELATIONSHIP_ADD`).
    RelationshipAdd(Box<Relationship>),
    RelationshipRemove(RelationshipRemove),
    /// Someone calls us (`CALL_RING`).
    CallRing(CallRing),
    /// Our call rings on their side (`CALL_RINGING`).
    CallRinging(CallRinging),
    /// A ring is over (`CALL_RING_STOP`).
    CallRingStop(CallRingStop),
    /// A profile board was saved (`PROFILE_BOARD_UPDATE`).
    BoardUpdate(yap_protocol::profile_board::BoardUpdate),
    /// A notification level or mute changed, on any of the user's devices
    /// (`NOTIFICATION_SETTINGS_UPDATE`): the setting as stored now.
    NotifySettings(crate::notification_levels::NotificationSetting),
}

impl Dispatch {
    /// Decodes one dispatch. `None` for events the store ignores or bodies
    /// that do not decode.
    pub fn decode(event: &str, data: Value) -> Option<Self> {
        Some(match event {
            "MESSAGE_CREATE" => Self::MessageCreate(Box::new(serde_json::from_value(data).ok()?)),
            "MESSAGE_UPDATE" => Self::MessagePatch(serde_json::from_value(data).ok()?),
            "MESSAGE_DELETE" => Self::MessageDelete(serde_json::from_value(data).ok()?),
            "REACTION_ADD" => Self::ReactionAdd(serde_json::from_value(data).ok()?),
            "REACTION_REMOVE" => Self::ReactionRemove(serde_json::from_value(data).ok()?),
            "TYPING_START" => Self::TypingStart(serde_json::from_value(data).ok()?),
            "READ_STATE_UPDATE" => Self::ReadStateUpdate(serde_json::from_value(data).ok()?),
            "NOTIFICATION_CREATE" => {
                Self::NotificationCreate(Box::new(serde_json::from_value(data).ok()?))
            }
            "NOTIFICATIONS_READ" => Self::NotificationsRead(serde_json::from_value(data).ok()?),
            "NOTIFICATIONS_CLEAR" => Self::NotificationsClear,
            "USER_SERVERS_UPDATE" => Self::ServersChanged,
            "GUILD_UPDATE" => match serde_json::from_value::<Server>(data) {
                Ok(server) => Self::GuildUpdate(Box::new(server)),
                Err(_) => Self::ServersChanged,
            },
            "GUILD_DELETE" => Self::GuildDelete(serde_json::from_value(data).ok()?),
            "CHANNEL_UPDATE" => Self::ChannelUpdate(Box::new(serde_json::from_value(data).ok()?)),
            "CHANNEL_DELETE" => Self::ChannelDelete(serde_json::from_value(data).ok()?),
            "VOICE_CHANNEL_STATES" => Self::VoiceChannelStates(serde_json::from_value(data).ok()?),
            "VOICE_CHANNEL_STATE_UPDATE" => {
                Self::VoiceChannelState(serde_json::from_value(data).ok()?)
            }
            "PRESENCE_UPDATE" => Self::PresenceUpdate(serde_json::from_value(data).ok()?),
            "PRESENCE_LIST" => Self::PresenceList(serde_json::from_value(data).ok()?),
            "GUILD_MEMBER_ADD" => Self::MemberAdd(Box::new(serde_json::from_value(data).ok()?)),
            "GUILD_MEMBER_REMOVE" => Self::MemberRemove(serde_json::from_value(data).ok()?),
            "GUILD_MEMBER_UPDATE" => Self::MemberUpdate(serde_json::from_value(data).ok()?),
            "DM_CHANNEL_CREATE" => Self::DmCreate(Box::new(serde_json::from_value(data).ok()?)),
            "USER_PROFILE_UPDATE" => {
                Self::ProfileUpdate(Box::new(serde_json::from_value(data).ok()?))
            }
            "MESSAGE_PIN" => Self::MessagePin(Box::new(serde_json::from_value(data).ok()?)),
            "MESSAGE_UNPIN" => Self::MessageUnpin(serde_json::from_value(data).ok()?),
            "RELATIONSHIP_ADD" => {
                Self::RelationshipAdd(Box::new(serde_json::from_value(data).ok()?))
            }
            "RELATIONSHIP_REMOVE" => Self::RelationshipRemove(serde_json::from_value(data).ok()?),
            "CALL_RING" => Self::CallRing(serde_json::from_value(data).ok()?),
            "CALL_RINGING" => Self::CallRinging(serde_json::from_value(data).ok()?),
            "CALL_RING_STOP" => Self::CallRingStop(serde_json::from_value(data).ok()?),
            "PROFILE_BOARD_UPDATE" => Self::BoardUpdate(serde_json::from_value(data).ok()?),
            "NOTIFICATION_SETTINGS_UPDATE" => {
                Self::NotifySettings(serde_json::from_value(data).ok()?)
            }
            _ => return None,
        })
    }
}
