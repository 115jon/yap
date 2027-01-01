//! The effect runner and the store actor.
//!
//! One task (the actor) owns [`State`]. It takes [`Input`]s from a single
//! channel, runs [`reduce`], and hands each [`Effect`] to the [`Runner`].
//! The runner never awaits I/O itself: HTTP calls, sign-in, keyring access,
//! the gateway and voice calls run as their own tasks and report back as
//! inputs, so a slow request no longer holds up dispatches or other commands.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tokio::runtime::Runtime;
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinHandle;
use yap_cache::{Cache, Snapshot};

use crate::api::{Api, Token, Unsupported};
use crate::auth::{self, TokenStore};
use crate::config;
use crate::fixture::Fixture;
use crate::store::{
    reduce, ApiResponse, CallId, Command, Dispatch, Effect, GatewayEvent, HttpReason, Input,
    LocalOffset, RequestId, SessionId, SignInEvent, SignInId, State, ViewUpdate, VoiceCommand,
    VoiceMember, VoiceTarget, VoiceUpdate,
};
use yap_protocol::rest::UploadedFile;

/// Where [`ViewUpdate`]s go, one batch at a time, in order (the bridge
/// queues each batch onto the Qt thread).
pub type Sink = Box<dyn Fn(Vec<ViewUpdate>) + Send + Sync>;

/// Inputs reduced back to back before the view batch is flushed. Bounds the
/// latency of a burst; an idle store flushes after every input.
const MAX_INPUTS_PER_BATCH: usize = 64;

/// How long a session's revoke waits for the requests it asked for on its
/// way out (the push token's DELETE; the Expo app bounds it alike).
const SIGN_OUT_WAIT: Duration = Duration::from_secs(3);

/// Waits for each task in turn (their results are reported elsewhere).
async fn wait_all(tasks: Vec<JoinHandle<()>>) {
    for task in tasks {
        let _ = task.await;
    }
}

/// HTTP requests in flight at once; more wait for a slot.
const MAX_HTTP_IN_FLIGHT: usize = 8;

/// A prefetch is dropped (answered as busy at once) while more requests
/// than this hold a slot: it must never delay what the user asked for.
const PREFETCH_BUSY_ABOVE: usize = 4;

/// `YAP_TRACE_HTTP=1`: one `[http]` line per request, as it answers.
fn trace_http() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("YAP_TRACE_HTTP").is_ok_and(|v| v == "1"))
}

/// `YAP_TRACE_GAMES=1`: each op 43 frame as it goes to the gateway, with
/// the Steam ids replaced by their count.
fn trace_activity(frame: &yap_protocol::Frame) {
    static ON: OnceLock<bool> = OnceLock::new();
    if !*ON.get_or_init(|| std::env::var("YAP_TRACE_GAMES").is_ok_and(|v| v == "1")) {
        return;
    }
    if frame.op != i64::from(yap_protocol::GatewayOp::ActivityUpdate.code()) {
        return;
    }
    let mut d = frame.d.clone();
    if let Some(game) = d
        .get_mut("game_activity")
        .and_then(|a| a.get_mut("game"))
        .and_then(Value::as_object_mut)
    {
        if game.contains_key("account_id") {
            game.insert("account_id".into(), Value::from("<set>"));
        }
        if let Some(party) = game.get("party").and_then(Value::as_array).map(Vec::len) {
            game.insert("party".into(), Value::from(format!("<{party} ids>")));
        }
    }
    eprintln!("[gateway] op 43 {d}");
}

/// The answer to a prefetch the runner dropped.
pub const PREFETCH_BUSY: &str = "prefetch skipped: busy";

/// The snapshot writer commits at most this often.
const CACHE_WRITE_INTERVAL: Duration = Duration::from_millis(500);

/// How long [`shutdown`] waits for the last snapshot write.
const CACHE_SHUTDOWN_WAIT: Duration = Duration::from_secs(1);

/// The snapshot writer, for [`shutdown`]. Set once the cache is opened.
static CACHE_WRITER: OnceLock<yap_cache::Writer> = OnceLock::new();

/// Commits the snapshot writes still pending. Call once on the way out
/// (it waits up to a second); a no-op without a cache.
pub fn shutdown() {
    if let Some(writer) = CACHE_WRITER.get() {
        if !writer.flush(CACHE_SHUTDOWN_WAIT) {
            eprintln!("[cache] last write did not finish before exit");
        }
    }
}

/// Opens the cache and reads the newest snapshot; any failure is "no cache".
fn read_snapshot(path: &std::path::Path) -> (Option<Cache>, Option<Snapshot>) {
    let started = Instant::now();
    let cache = match Cache::open(path) {
        Ok(cache) => cache,
        Err(error) => {
            eprintln!("[cache] {error}; starting without it");
            return (None, None);
        }
    };
    let snapshot = cache.latest().unwrap_or_else(|error| {
        eprintln!("[cache] {error}; ignoring the snapshot");
        None
    });
    let ms = started.elapsed().as_millis();
    eprintln!("[cache] snapshot read in {ms} ms");
    (Some(cache), snapshot)
}

/// When the core was started, for startup timing in the log.
pub fn started_at() -> &'static Instant {
    static STARTED: OnceLock<Instant> = OnceLock::new();
    STARTED.get_or_init(Instant::now)
}

/// The realtime pieces that still live in the app crate (gateway socket and
/// voice calls). They report through the event handles they are given.
pub trait Realtime: Send + 'static {
    /// Starts the gateway for a session. It runs (and reconnects) until the
    /// returned task is aborted; frames sent on `outgoing` go out as text.
    fn spawn_gateway(&self, api: Api, user_id: String, events: GatewayEvents) -> GatewayHandle;

    /// Debug only: the process is offline (`YAP_DEBUG_OFFLINE_SECS`), so
    /// requests fail as on a lost network. The default is never.
    fn offline(&self) -> bool {
        false
    }

    /// Starts one voice call. It runs until `Leave`, until `commands` closes,
    /// or until it fails, and always ends with `VoiceUpdate::Ended`.
    fn spawn_voice(
        &self,
        api: Api,
        http: reqwest::Client,
        target: VoiceTarget,
        commands: UnboundedReceiver<VoiceCommand>,
        events: VoiceEvents,
    );

    /// Starts the local player (soundboard clips, the Listen Together
    /// stream) once; its reports go to `events`. The default has no player.
    fn spawn_audio(&self, http: reqwest::Client, events: AudioEvents) -> AudioHandle {
        let _ = (http, events);
        AudioHandle::none()
    }
}

/// Commands for the local player, each with the session for our media.
pub struct AudioHandle {
    pub commands: Option<UnboundedSender<(Option<Token>, crate::store::apps::AudioCommand)>>,
}

impl AudioHandle {
    pub fn none() -> Self {
        Self { commands: None }
    }
}

/// How the local player reports to the store.
#[derive(Clone)]
pub struct AudioEvents {
    inbox: UnboundedSender<Input>,
}

impl AudioEvents {
    pub fn send(&self, event: crate::store::apps::AudioEvent) {
        let _ = self.inbox.send(Input::Audio(event));
    }
}

pub struct GatewayHandle {
    pub outgoing: UnboundedSender<String>,
    pub task: JoinHandle<()>,
}

/// How the gateway reports to the store; tagged with its session so events
/// from a replaced session are dropped.
#[derive(Clone)]
pub struct GatewayEvents {
    session: SessionId,
    inbox: UnboundedSender<Input>,
}

impl GatewayEvents {
    fn send(&self, event: GatewayEvent) {
        let _ = self.inbox.send(Input::Gateway {
            session: self.session,
            event,
        });
    }

    pub fn ready(&self) {
        self.send(GatewayEvent::Ready);
    }

    pub fn resumed(&self) {
        self.send(GatewayEvent::Resumed);
    }

    pub fn closed(&self) {
        self.send(GatewayEvent::Closed);
    }

    /// Retry `attempt` is scheduled; `offline` when the last try found no
    /// network.
    pub fn reconnecting(&self, attempt: u32, offline: bool) {
        self.send(GatewayEvent::Reconnecting { attempt, offline });
    }

    pub fn session_expired(&self) {
        self.send(GatewayEvent::SessionExpired);
    }

    /// The ticket was refused: the account is waiting for deletion.
    pub fn pending_deletion(&self) {
        self.send(GatewayEvent::PendingDeletion);
    }

    /// Forwards an Error frame if the store handles it.
    pub fn error(&self, data: &Value) {
        if let Some(event) = GatewayEvent::of_error(data) {
            self.send(event);
        }
    }

    /// Decodes a dispatch and forwards it if the store handles it.
    pub fn dispatch(&self, event: &str, data: Value) {
        if let Some(dispatch) = Dispatch::decode(event, data) {
            self.send(GatewayEvent::Dispatch(dispatch));
        }
    }
}

/// How a voice call reports to the store; tagged with its call id.
#[derive(Clone)]
pub struct VoiceEvents {
    call: CallId,
    inbox: UnboundedSender<Input>,
}

impl VoiceEvents {
    pub fn send(&self, update: VoiceUpdate) {
        let _ = self.inbox.send(Input::Voice {
            call: self.call,
            update,
        });
    }
}

enum KeyringOp {
    Load,
    Store(Token),
    Clear,
}

/// Runs keyring calls one at a time, in order, on blocking threads (a clear
/// must never overtake the store that follows it).
async fn keyring_worker(
    store: Arc<dyn TokenStore>,
    mut ops: UnboundedReceiver<KeyringOp>,
    inbox: UnboundedSender<Input>,
) {
    while let Some(op) = ops.recv().await {
        let store = Arc::clone(&store);
        let loaded = tokio::task::spawn_blocking(move || match op {
            KeyringOp::Load => Some(store.load()),
            KeyringOp::Store(token) => {
                store.store(&token);
                None
            }
            KeyringOp::Clear => {
                store.clear();
                None
            }
        })
        .await;
        match loaded {
            Ok(Some(token)) => {
                let _ = inbox.send(Input::TokenLoaded(token));
            }
            Ok(None) => {}
            Err(error) => eprintln!("[keyring] {error}"),
        }
    }
}

/// Executes effects. Owns the handles of everything it started.
pub struct Runner {
    http: reqwest::Client,
    inbox: UnboundedSender<Input>,
    sink: Sink,
    realtime: Box<dyn Realtime>,
    keyring: UnboundedSender<KeyringOp>,
    http_slots: Arc<Semaphore>,
    /// Whether the server was found not to serve `/api/bootstrap`; cleared on
    /// each sign-in and sign-out.
    bootstrap_unsupported: Arc<Unsupported>,
    gateway: Option<GatewayHandle>,
    /// A gateway ticket asked for ahead of the connect (a cold launch), with
    /// the session it is for.
    ticket_prefetch: Option<(Token, crate::api::TicketPrefetch)>,
    calls: HashMap<CallId, UnboundedSender<VoiceCommand>>,
    /// The running device sign-in, and what wakes its poll early.
    sign_in: Option<(JoinHandle<()>, Arc<Notify>)>,
    /// Requests a session asked for on its way out (`HttpReason::SignOut`):
    /// the next `Revoke` waits for them, so the token still works.
    sign_out_requests: Vec<JoinHandle<()>>,
    /// Uploads in flight, so a cancel can stop them (and abort a chunked
    /// one on the server).
    uploads: HashMap<RequestId, UploadTask>,
    /// Where chunked uploads keep their ids for a resume (opened on first
    /// use: the profile's `chunked-uploads.json`).
    resume: Option<Arc<dyn crate::chunked::ResumeStore>>,
    startup_marks: Vec<&'static str>,
    /// View updates since the last flush.
    batch: Vec<ViewUpdate>,
    /// Answers requests locally instead of the network (`YAP_FIXTURE`).
    fixture: Option<Fixture>,
    fixture_serial: u64,
    /// The soak fixture's traffic, from its gateway connect.
    soak: Option<JoinHandle<()>>,
    /// The voice join driver's roster replays.
    voice_join_fixture: Option<JoinHandle<()>>,
    /// The local player, once an `Audio` effect started it.
    audio: Option<AudioHandle>,
    /// Where the snapshot cache lives; `None` runs without one.
    cache_path: Option<PathBuf>,
    /// The writer thread, once `LoadSnapshot` started it.
    cache: Option<yap_cache::Writer>,
    /// A read-only connection for channel windows (opened on first use).
    reader: Arc<std::sync::Mutex<Option<Cache>>>,
    /// The channel switch being timed for `[switch]`, and when it began.
    switch: Option<(String, Instant)>,
    /// When the input being reduced arrived (a switch is timed from there,
    /// so a warm one counts the reduce that built its rows).
    input_at: Instant,
}

impl Runner {
    /// The chunked uploads' saved ids: the profile's file, else (no data
    /// folder) memory, so uploads still work without resume.
    fn resume_store(&mut self) -> Arc<dyn crate::chunked::ResumeStore> {
        Arc::clone(self.resume.get_or_insert_with(|| {
            match crate::chunked::FileResumeStore::for_profile() {
                Some(store) => Arc::new(store),
                None => Arc::new(crate::chunked::MemoryResumeStore::default()),
            }
        }))
    }

    /// Must be called inside a Tokio runtime (it spawns the keyring worker).
    pub fn new(
        http: reqwest::Client,
        inbox: UnboundedSender<Input>,
        sink: Sink,
        realtime: Box<dyn Realtime>,
        tokens: Arc<dyn TokenStore>,
    ) -> Self {
        let (keyring, ops) = mpsc::unbounded_channel();
        tokio::spawn(keyring_worker(tokens, ops, inbox.clone()));
        Self {
            http,
            inbox,
            sink,
            realtime,
            keyring,
            http_slots: Arc::new(Semaphore::new(MAX_HTTP_IN_FLIGHT)),
            bootstrap_unsupported: Arc::new(Unsupported::default()),
            gateway: None,
            ticket_prefetch: None,
            calls: HashMap::new(),
            sign_in: None,
            sign_out_requests: Vec::new(),
            uploads: HashMap::new(),
            resume: None,
            startup_marks: Vec::new(),
            batch: Vec::new(),
            fixture: None,
            fixture_serial: 0,
            soak: None,
            voice_join_fixture: None,
            audio: None,
            cache_path: None,
            cache: None,
            reader: Arc::new(std::sync::Mutex::new(None)),
            switch: None,
            input_at: Instant::now(),
        }
    }

    /// The next effects come from an input taken at `at`.
    pub fn input_taken(&mut self, at: Instant) {
        self.input_at = at;
    }

    /// Keeps the snapshot cache at `path` (`None`: no cache).
    pub fn with_cache(mut self, path: Option<PathBuf>) -> Self {
        self.cache_path = path;
        self
    }

    /// Serves every request from `fixture` and keeps off the keyring, the
    /// gateway and voice.
    pub fn with_fixture(mut self, fixture: Option<Fixture>) -> Self {
        self.fixture = fixture;
        self
    }

    /// Hands the view updates gathered since the last flush to the sink.
    pub fn flush(&mut self) {
        if !self.batch.is_empty() {
            (self.sink)(std::mem::take(&mut self.batch));
        }
    }

    fn send(&self, input: Input) {
        let _ = self.inbox.send(input);
    }

    /// The fixture's side of an effect; `false` when the normal path runs it.
    fn run_fixture(&mut self, fixture: Fixture, effect: &Effect) -> bool {
        match effect {
            Effect::Http { id, request, .. } => {
                self.fixture_serial += 1;
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
                let response = fixture.respond(request, now, self.fixture_serial);
                self.send(Input::Http {
                    id: *id,
                    result: Ok(response),
                });
            }
            Effect::LoadToken => self.send(Input::TokenLoaded(Some(Token::new("fixture")))),
            // The fixture never reads or writes the snapshot cache.
            Effect::LoadSnapshot => self.send(Input::SnapshotLoaded(None)),
            Effect::LoadWindow { channel_id, .. } => self.send(Input::WindowLoaded {
                channel_id: channel_id.clone(),
                messages: Vec::new(),
            }),
            Effect::LoadCatalog => self.send(Input::CatalogLoaded(None)),
            Effect::GatewayConnect { session, .. } => {
                self.send(Input::Gateway {
                    session: *session,
                    event: GatewayEvent::Ready,
                });
                if fixture == Fixture::Soak {
                    if let Some(old) = self.soak.take() {
                        old.abort();
                    }
                    let soak = crate::fixture::soak::run(self.inbox.clone(), *session);
                    self.soak = Some(tokio::spawn(soak));
                }
                if let Some(scenario) = crate::fixture::voice_join::from_env() {
                    if let Some(old) = self.voice_join_fixture.take() {
                        old.abort();
                    }
                    let driver =
                        crate::fixture::voice_join::run(self.inbox.clone(), *session, scenario);
                    self.voice_join_fixture = Some(tokio::spawn(driver));
                }
            }
            Effect::VoiceStart { call, target, .. } => {
                let me = VoiceMember {
                    id: "fixture-me".into(),
                    user_id: String::new(),
                    name: target.me_name.clone(),
                    muted: false,
                    deafened: false,
                    speaking: false,
                    me: true,
                    ..VoiceMember::default()
                };
                for update in [
                    VoiceUpdate::Roster(vec![me]),
                    VoiceUpdate::Connected,
                    VoiceUpdate::Status("Connected".into()),
                ] {
                    self.send(Input::Voice {
                        call: *call,
                        update,
                    });
                }
            }
            Effect::Upload { id, name, .. } => self.send(Input::Http {
                id: *id,
                result: Ok(ApiResponse::Uploaded(UploadedFile {
                    id: format!("att_fixture_upload_{}", id.0),
                    file_url: format!("/api/attachments/fixture/{}/{name}", id.0),
                    file_name: name.clone(),
                    file_size: 0,
                    content_type: None,
                })),
            }),
            Effect::Download { id, .. }
            | Effect::BackgroundUpload { id, .. }
            | Effect::VoiceMediaUpload { id, .. }
            | Effect::ProfileUpload { id, .. }
            | Effect::SoundUpload { id, .. } => self.send(Input::Http {
                id: *id,
                result: Ok(ApiResponse::Done),
            }),
            Effect::CancelUpload(_)
            | Effect::GatewaySend(_)
            | Effect::GatewayDisconnect
            | Effect::PrefetchGatewayTicket { .. }
            | Effect::StoreToken(_)
            | Effect::ClearToken
            | Effect::Revoke(_)
            | Effect::SignInStart(_)
            | Effect::SignInCancel
            | Effect::SignInPollNow
            | Effect::Voice { .. }
            | Effect::VoiceForget(_)
            | Effect::CacheWrite { .. }
            | Effect::CacheClear { .. }
            | Effect::SaveCatalog { .. }
            | Effect::SaveLocal { .. }
            | Effect::RemoveCachedBackground { .. }
            | Effect::Audio { .. } => {}
            Effect::View(_)
            | Effect::Later { .. }
            | Effect::StartupMark(_)
            | Effect::SwitchMark { .. } => return false,
        }
        true
    }

    /// Starts one effect. Never blocks and never awaits. View updates are
    /// held until [`Self::flush`].
    pub fn run(&mut self, effect: Effect) {
        if let Some(fixture) = self.fixture {
            if self.run_fixture(fixture, &effect) {
                return;
            }
        }
        match effect {
            Effect::View(update) => self.batch.push(update),
            Effect::Later { delay, input } => {
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    // A command comes back stamped with the clock it fires
                    // at, as one from the UI is (a timed mute's end).
                    let input = match *input {
                        Input::UserAt { command, .. } => Input::UserAt {
                            command,
                            now_ms: SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX)),
                        },
                        other => other,
                    };
                    let _ = inbox.send(input);
                });
            }
            Effect::Http {
                id,
                token,
                request,
                reason,
            } => {
                let inbox = self.inbox.clone();
                if self.realtime.offline() {
                    let result = Err(crate::api::ApiError::Network("offline (debug)".into()));
                    let _ = inbox.send(Input::Http { id, result });
                    return;
                }
                if let (crate::store::ApiRequest::SiteConfig, Some(tone)) =
                    (&request, crate::faults::switches().announcement.as_deref())
                {
                    let body = crate::site_config::test_config(tone);
                    let _ = inbox.send(Input::Http {
                        id,
                        result: request.decode(body),
                    });
                    return;
                }
                let is_bootstrap = matches!(request, crate::store::ApiRequest::Bootstrap { .. });
                if is_bootstrap
                    && self
                        .bootstrap_unsupported
                        .is_remembered(&config::get().api_base, Instant::now())
                {
                    // Not asked again for a while: the reads go as before.
                    let result = Err(crate::api::ApiError::Http {
                        status: 404,
                        message: "bootstrap not served (remembered)".into(),
                    });
                    let _ = inbox.send(Input::Http { id, result });
                    return;
                }
                let busy = MAX_HTTP_IN_FLIGHT - self.http_slots.available_permits();
                if reason == HttpReason::Prefetch && busy > PREFETCH_BUSY_ABOVE {
                    if trace_http() {
                        eprintln!(
                            "[http] {:?} {} reason=prefetch skipped ({busy} busy)",
                            request.method(),
                            request.path()
                        );
                    }
                    let result = Err(crate::api::ApiError::Network(PREFETCH_BUSY.into()));
                    let _ = inbox.send(Input::Http { id, result });
                    return;
                }
                let api = Api::new(self.http.clone(), token);
                let slots = Arc::clone(&self.http_slots);
                let unsupported = Arc::clone(&self.bootstrap_unsupported);
                let session = unsupported.epoch();
                let task = tokio::spawn(async move {
                    // The semaphore is never closed, so a permit always comes.
                    let _permit = slots.acquire_owned().await;
                    let started = Instant::now();
                    let (method, path, body) = (request.method(), request.path(), request.body());
                    let traced = trace_http()
                        .then(|| format!("{} {path}", format!("{method:?}").to_uppercase()));
                    let body = if let Some(url) = request.public_url() {
                        api.get_public(&url).await
                    } else if request.on_kova() {
                        api.call_kova(method, &path, &body).await
                    } else {
                        api.call_with(method, &path, &body, &request.headers())
                            .await
                    };
                    let result = body.and_then(|body| request.decode(body));
                    if is_bootstrap && result.as_ref().is_err_and(|e| e.is_bootstrap_unsupported())
                    {
                        unsupported.remember(&config::get().api_base, session, Instant::now());
                    }
                    if let Some(line) = traced {
                        let outcome = match &result {
                            Ok(_) => "ok".to_owned(),
                            Err(error) => format!("failed ({error})"),
                        };
                        eprintln!(
                            "[http] {line} reason={} {} ms {outcome}",
                            reason.as_str(),
                            started.elapsed().as_millis()
                        );
                    }
                    let _ = inbox.send(Input::Http { id, result });
                });
                if reason == HttpReason::SignOut {
                    self.sign_out_requests.retain(|task| !task.is_finished());
                    self.sign_out_requests.push(task);
                }
            }
            Effect::LoadWindow {
                user_id,
                channel_id,
            } => self.load_window(user_id, channel_id),
            Effect::SwitchMark {
                channel_id,
                source,
                rows,
            } => match source {
                None => self.switch = Some((channel_id, self.input_at)),
                Some(source) => {
                    if let Some((_, at)) = self.switch.take_if(|(id, _)| *id == channel_id) {
                        let ms = at.elapsed().as_secs_f64() * 1000.0;
                        eprintln!(
                            "[switch] {channel_id} {} rows={rows} {ms:.1} ms",
                            source.as_str()
                        );
                    }
                }
            },
            Effect::GatewayConnect {
                session,
                token,
                user_id,
            } => {
                self.disconnect_gateway();
                let mut api = Api::new(self.http.clone(), token.clone());
                // The ticket asked for with `me` is single use: only this
                // session's is handed on (the `Api` drops it if it is stale
                // by the time the first attempt asks).
                if let Some((for_token, prefetch)) = self.ticket_prefetch.take() {
                    if for_token == token {
                        api = api.with_first_ticket(prefetch);
                    } else {
                        prefetch.abort();
                    }
                }
                let events = GatewayEvents {
                    session,
                    inbox: self.inbox.clone(),
                };
                self.gateway = Some(self.realtime.spawn_gateway(api, user_id, events));
            }
            Effect::GatewaySend(frame) => {
                trace_activity(&frame);
                if let Some(gateway) = &self.gateway {
                    let _ = gateway.outgoing.send(frame.encode());
                }
            }
            Effect::PrefetchGatewayTicket { token } => {
                self.drop_ticket_prefetch();
                let prefetch = Api::new(self.http.clone(), token.clone()).prefetch_gateway_ticket();
                self.ticket_prefetch = Some((token, prefetch));
            }
            Effect::GatewayDisconnect => {
                self.disconnect_gateway();
                self.drop_ticket_prefetch();
            }
            Effect::LoadToken => self.keyring(KeyringOp::Load),
            Effect::LoadSnapshot => self.load_snapshot(),
            Effect::LoadCatalog => {
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let read = tokio::task::spawn_blocking(|| {
                        yap_cache::catalog::default_path()
                            .and_then(|path| yap_cache::catalog::load(&path))
                    })
                    .await
                    .ok()
                    .flatten();
                    let _ = inbox.send(Input::CatalogLoaded(
                        read.map(|stored| (stored.catalog, stored.fetched_at_ms)),
                    ));
                });
            }
            Effect::SaveCatalog { catalog } => {
                // Stamped as the response lands, not with the clock of the
                // page that asked.
                let fetched_at_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
                tokio::task::spawn_blocking(move || {
                    let Some(path) = yap_cache::catalog::default_path() else {
                        return;
                    };
                    let stored = yap_cache::catalog::StoredCatalog {
                        fetched_at_ms,
                        catalog,
                    };
                    if let Err(error) = yap_cache::catalog::save(&path, &stored) {
                        eprintln!("[cache] catalog: {error}");
                    }
                });
            }
            Effect::CacheWrite { user_id, write } => {
                if let Some(cache) = &self.cache {
                    cache.write(&user_id, write);
                }
            }
            Effect::CacheClear { user_id } => {
                if let Some(cache) = &self.cache {
                    cache.clear(&user_id);
                }
            }
            Effect::StoreToken(token) => {
                // A new session asks the server about the bundle afresh.
                self.bootstrap_unsupported.reset();
                self.keyring(KeyringOp::Store(token));
            }
            Effect::ClearToken => {
                self.drop_ticket_prefetch();
                self.bootstrap_unsupported.reset();
                self.keyring(KeyringOp::Clear);
            }
            Effect::Revoke(token) => {
                self.bootstrap_unsupported.reset();
                let http = self.http.clone();
                let before = std::mem::take(&mut self.sign_out_requests);
                tokio::spawn(async move {
                    // Bounded: offline, the sign-out still revokes.
                    let wait = wait_all(before);
                    let _ = tokio::time::timeout(SIGN_OUT_WAIT, wait).await;
                    auth::revoke(&http, &token).await;
                });
            }
            Effect::SignInStart(attempt) => {
                self.cancel_sign_in();
                let nudge = Arc::new(Notify::new());
                let task = tokio::spawn(sign_in(
                    self.http.clone(),
                    attempt,
                    self.inbox.clone(),
                    nudge.clone(),
                ));
                self.sign_in = Some((task, nudge));
            }
            Effect::SignInCancel => self.cancel_sign_in(),
            Effect::SignInPollNow => {
                if let Some((_, nudge)) = &self.sign_in {
                    nudge.notify_one();
                }
            }
            Effect::VoiceStart {
                call,
                token,
                target,
            } => {
                let (commands, rx) = mpsc::unbounded_channel();
                self.calls.insert(call, commands);
                let events = VoiceEvents {
                    call,
                    inbox: self.inbox.clone(),
                };
                let api = Api::new(self.http.clone(), token);
                self.realtime
                    .spawn_voice(api, self.http.clone(), target, rx, events);
            }
            Effect::Voice { call, command } => {
                let leave = command == VoiceCommand::Leave;
                if let Some(commands) = self.calls.get(&call) {
                    let _ = commands.send(command);
                }
                if leave {
                    self.calls.remove(&call);
                }
            }
            Effect::VoiceForget(call) => {
                self.calls.remove(&call);
            }
            Effect::Upload {
                id,
                token,
                channel_id,
                path,
                name,
                content_type,
                limit,
            } => {
                self.uploads.retain(|_, task| !task.handle.is_finished());
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                let chunk = Arc::new(ChunkState::default());
                let resume = self.resume_store();
                let job = UploadJob {
                    api,
                    channel_id,
                    path: PathBuf::from(path),
                    name,
                    content_type,
                    limit,
                    id,
                };
                let state = Arc::clone(&chunk);
                let task = tokio::spawn(async move {
                    let path = job.path.clone();
                    let pasted = is_pasted_copy(&path).then(|| path.clone());
                    let result = upload_attachment(job, resume, state, &inbox).await;
                    // A pasted picture is a temp copy; a failed upload keeps
                    // it for the retry (startup prunes what is left).
                    if let (Some(copy), true) = (pasted, result.is_ok()) {
                        let _ = tokio::fs::remove_file(copy).await;
                    }
                    let result = result.and_then(|body| {
                        serde_json::from_value(body)
                            .map(ApiResponse::Uploaded)
                            .map_err(|e| crate::api::ApiError::Decode(format!("upload: {e}")))
                    });
                    let _ = inbox.send(Input::Http { id, result });
                });
                self.uploads.insert(
                    id,
                    UploadTask {
                        handle: task,
                        chunk,
                    },
                );
            }
            Effect::CancelUpload(id) => {
                if let Some(task) = self.uploads.remove(&id) {
                    task.handle.abort();
                    // A chunked upload under way: forget its saved id and
                    // abort it on the server (multipart-upload.ts on abort).
                    let known = lock(&task.chunk.session).take();
                    if let Some((transport, key, upload_id)) = known {
                        let store = self.resume_store();
                        tokio::spawn(async move {
                            crate::chunked::cancel(
                                transport.as_ref(),
                                store.as_ref(),
                                &key,
                                &upload_id,
                            )
                            .await;
                        });
                    }
                }
            }
            Effect::Download {
                id,
                token,
                url,
                dest,
            } => {
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let result = download(&api, &url, dest).await.map(|()| ApiResponse::Done);
                    let _ = inbox.send(Input::Http { id, result });
                });
            }
            Effect::BackgroundUpload {
                id,
                token,
                path,
                content_type,
            } => {
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let result =
                        background_upload(&api, path, content_type)
                            .await
                            .and_then(|body| {
                                crate::store::backgrounds::decode_asset(body).map(|asset| {
                                    ApiResponse::Backgrounds(
                                        crate::store::backgrounds::BackgroundsResponse::Uploaded(
                                            asset,
                                        ),
                                    )
                                })
                            });
                    let _ = inbox.send(Input::Http { id, result });
                });
            }
            Effect::VoiceMediaUpload {
                id,
                token,
                channel_id,
                path,
                content_type,
                width,
                height,
                voice_session,
            } => {
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let upload = VoiceMediaUpload {
                        channel_id,
                        path,
                        content_type,
                        width,
                        height,
                        voice_session,
                    };
                    let result = voice_media_upload(&api, upload).await.and_then(|mut body| {
                        let item = body.get_mut("item").map(serde_json::Value::take);
                        serde_json::from_value(item.unwrap_or_default())
                            .map(|asset| {
                                ApiResponse::Extras(
                                    crate::store::extras::ExtrasResponse::VoiceMediaAdded(asset),
                                )
                            })
                            .map_err(|e| crate::api::ApiError::Decode(format!("media: {e}")))
                    });
                    let _ = inbox.send(Input::Http { id, result });
                });
            }
            Effect::ProfileUpload {
                id,
                token,
                asset,
                path,
                content_type,
            } => {
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let icon = asset == crate::store::ProfileAsset::ServerIcon;
                    let result = profile_upload(&api, asset, path, content_type).await.map(
                        |body| match body.get("url").and_then(Value::as_str) {
                            // The server icon's URL goes into the settings save.
                            Some(url) if icon => ApiResponse::Admin(
                                crate::store::AdminResponse::IconUrl(url.to_owned()),
                            ),
                            _ => ApiResponse::Done,
                        },
                    );
                    let _ = inbox.send(Input::Http { id, result });
                });
            }
            Effect::SoundUpload {
                id,
                token,
                channel_id,
                path,
                name,
                content_type,
                fields,
            } => {
                let api = Api::new(self.http.clone(), token);
                let inbox = self.inbox.clone();
                tokio::spawn(async move {
                    let target = format!("/api/channels/{channel_id}/messages/upload");
                    let result = sound_upload(&api, &target, path, name, content_type, fields)
                        .await
                        .and_then(|body| {
                            serde_json::from_value(body)
                                .map(ApiResponse::Uploaded)
                                .map_err(|e| crate::api::ApiError::Decode(format!("upload: {e}")))
                        });
                    let _ = inbox.send(Input::Http { id, result });
                });
            }
            Effect::SaveLocal { file, contents } => {
                tokio::task::spawn_blocking(move || {
                    let Some(dir) = yap_cache::settings::app_dir() else {
                        return;
                    };
                    if let Err(error) = yap_cache::settings::save_app_file(&dir, file, &contents) {
                        eprintln!("[apps] save {file}: {error}");
                    }
                });
            }
            Effect::RemoveCachedBackground { id } => {
                tokio::task::spawn_blocking(move || {
                    let Some(path) = yap_cache::settings::app_dir()
                        .and_then(|dir| crate::store::backgrounds::cached_path(&dir, &id))
                    else {
                        return;
                    };
                    match std::fs::remove_file(&path) {
                        Ok(()) => {}
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => eprintln!("[camera] remove background {id}: {error}"),
                    }
                });
            }
            Effect::Audio { token, command } => {
                if self.audio.is_none() {
                    let events = AudioEvents {
                        inbox: self.inbox.clone(),
                    };
                    self.audio = Some(self.realtime.spawn_audio(self.http.clone(), events));
                }
                if let Some(commands) = self.audio.as_ref().and_then(|a| a.commands.as_ref()) {
                    let _ = commands.send((token, command));
                }
            }
            Effect::StartupMark(mark) => {
                if !self.startup_marks.contains(&mark) {
                    self.startup_marks.push(mark);
                    let ms = started_at().elapsed().as_millis();
                    eprintln!("[startup] {mark} after {ms} ms");
                }
            }
        }
    }

    /// Starts the writer thread and reads the snapshot on a blocking thread;
    /// always answers with `Input::SnapshotLoaded`.
    fn load_snapshot(&mut self) {
        let Some(path) = self.cache_path.clone() else {
            return self.send(Input::SnapshotLoaded(None));
        };
        let writer = match yap_cache::Writer::spawn(CACHE_WRITE_INTERVAL) {
            Ok(writer) => writer,
            Err(error) => {
                eprintln!("[cache] writer thread: {error}");
                return self.send(Input::SnapshotLoaded(None));
            }
        };
        let _ = CACHE_WRITER.set(writer.clone());
        self.cache = Some(writer.clone());
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let read = tokio::task::spawn_blocking(move || {
                let (cache, snapshot) = read_snapshot(&path);
                writer.attach(cache);
                snapshot
            })
            .await;
            // A failed read is no snapshot; the launch must not wait forever.
            let snapshot = read.unwrap_or_else(|error| {
                eprintln!("[cache] {error}");
                None
            });
            let _ = inbox.send(Input::SnapshotLoaded(snapshot.map(Box::new)));
        });
    }

    /// Reads a channel's newest window kept on disk through a read-only
    /// connection (WAL: the writer never blocks it); always answers with
    /// `Input::WindowLoaded`, empty without a cache or a window.
    fn load_window(&mut self, user_id: String, channel_id: String) {
        let inbox = self.inbox.clone();
        let Some(path) = self.cache_path.clone().filter(|_| self.cache.is_some()) else {
            let _ = inbox.send(Input::WindowLoaded {
                channel_id,
                messages: Vec::new(),
            });
            return;
        };
        let reader = Arc::clone(&self.reader);
        tokio::task::spawn_blocking(move || {
            let started = Instant::now();
            let messages = {
                let mut slot = reader
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if slot.is_none() {
                    *slot = Cache::open_read_only(&path).ok();
                }
                slot.as_ref()
                    .and_then(|cache| cache.window(&user_id, &channel_id).ok())
                    .unwrap_or_default()
            };
            if trace_http() {
                eprintln!(
                    "[cache] window {channel_id} rows={} {} ms",
                    messages.len(),
                    started.elapsed().as_millis()
                );
            }
            let _ = inbox.send(Input::WindowLoaded {
                channel_id,
                messages,
            });
        });
    }

    fn keyring(&self, op: KeyringOp) {
        let _ = self.keyring.send(op);
    }

    fn disconnect_gateway(&mut self) {
        if let Some(gateway) = self.gateway.take() {
            gateway.task.abort();
        }
    }

    fn drop_ticket_prefetch(&mut self) {
        if let Some((_, prefetch)) = self.ticket_prefetch.take() {
            prefetch.abort();
        }
    }

    fn cancel_sign_in(&mut self) {
        if let Some((task, _)) = self.sign_in.take() {
            task.abort();
        }
    }
}

/// A picture pasted from the clipboard, which the shell saved under
/// `Yap.Data/cache/paste/` (`Yap.Data/profiles/<name>/cache/paste/` for a
/// named profile; cpp/mediashell.cpp), or the same under `YapNative` while a
/// run reads the data folder from before the rename. Nothing else is
/// deleted.
fn is_pasted_copy(path: &Path) -> bool {
    let parts: Vec<_> = path.components().rev().skip(1).take(5).collect();
    let is_app = |c: &std::path::Component| {
        c.as_os_str() == yap_cache::profile::DATA_DIR
            || c.as_os_str() == yap_cache::profile::LEGACY_DATA_DIR
    };
    match parts.as_slice() {
        [paste, cache, rest @ ..]
            if paste.as_os_str() == "paste" && cache.as_os_str() == "cache" =>
        {
            match rest {
                [app, ..] if is_app(app) => true,
                [name, profiles, app, ..] => {
                    profiles.as_os_str() == "profiles"
                        && is_app(app)
                        && name
                            .as_os_str()
                            .to_str()
                            .is_some_and(yap_cache::profile::is_valid)
                }
                _ => false,
            }
        }
        _ => false,
    }
}

/// Chunks an upload is streamed in; progress is reported per chunk.
const UPLOAD_CHUNK: usize = 64 * 1024;

/// One attachment upload in flight.
struct UploadTask {
    handle: JoinHandle<()>,
    chunk: Arc<ChunkState>,
}

/// What a cancel needs to abort a chunked upload on the server: its
/// transport, resume key and id, once the engine has one.
type ChunkSession = (Arc<dyn crate::chunked::Transport>, String, String);

#[derive(Default)]
struct ChunkState {
    session: std::sync::Mutex<Option<ChunkSession>>,
}

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

struct UploadJob {
    api: Api,
    channel_id: String,
    path: PathBuf,
    name: String,
    content_type: String,
    limit: u64,
    id: RequestId,
}

/// Progress reports for a chunked upload are at least this far apart (the
/// last one always goes).
const CHUNKED_PROGRESS_EVERY: Duration = Duration::from_millis(100);

/// An attachment: files of 16 MB and up in parts (resumable, three at a
/// time), smaller ones as one multipart request. Over `limit` it is
/// refused before anything is sent, with the server's own wording.
async fn upload_attachment(
    job: UploadJob,
    resume: Arc<dyn crate::chunked::ResumeStore>,
    state: Arc<ChunkState>,
    inbox: &UnboundedSender<Input>,
) -> Result<Value, crate::api::ApiError> {
    use crate::chunked::{self, ApiTransport, FileInfo, Options};
    let meta = tokio::fs::metadata(&job.path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    let size = meta.len();
    // A big JPEG or PNG goes up re-encoded (src/shrink.rs), as one request
    // from memory; anything it cannot or need not shrink goes on as it is.
    if crate::shrink::is_candidate(&job.content_type, size) {
        check_size(&job.path, job.limit).await?;
        let (path, name, content_type) =
            (job.path.clone(), job.name.clone(), job.content_type.clone());
        let shrunk =
            tokio::task::spawn_blocking(move || crate::shrink::shrink(&path, &name, &content_type))
                .await
                .ok()
                .flatten();
        if let Some(shrunk) = shrunk {
            let target = format!("/api/channels/{}/messages/upload", job.channel_id);
            return upload_bytes(
                &job.api,
                &target,
                shrunk.bytes,
                shrunk.name,
                shrunk.content_type.to_owned(),
                job.id,
                inbox,
            )
            .await;
        }
    }
    if !crate::limits::uses_multipart(size) {
        let cap = job.limit.min(crate::limits::WORKER_UPLOAD_CAP);
        let target = format!("/api/channels/{}/messages/upload", job.channel_id);
        return upload(
            &job.api,
            &target,
            job.path,
            job.name,
            job.content_type,
            job.id,
            cap,
            inbox,
        )
        .await;
    }
    check_size(&job.path, job.limit).await?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0));
    let key = chunked::resume_key(
        &job.channel_id,
        &job.path.to_string_lossy(),
        size,
        modified_ms,
    );
    let transport: Arc<dyn chunked::Transport> = Arc::new(ApiTransport::new(
        job.api.clone(),
        &job.channel_id,
        &job.path,
    ));
    let file = FileInfo {
        path: job.path.clone(),
        name: job.name,
        size,
        content_type: job.content_type,
    };
    let mut options = Options::new(Arc::clone(&transport), resume, key.clone());
    let id = job.id;
    let progress = inbox.clone();
    let last = Arc::new(std::sync::Mutex::new(None::<Instant>));
    options.on_progress = Arc::new(move |loaded, total| {
        let now = Instant::now();
        let mut last = lock(&last);
        let due = last.is_none_or(|at| now.duration_since(at) >= CHUNKED_PROGRESS_EVERY);
        if due || loaded >= total {
            *last = Some(now);
            let _ = progress.send(Input::UploadProgress { id, sent: loaded });
        }
    });
    options.on_session = Arc::new(move |upload_id| {
        *lock(&state.session) = Some((Arc::clone(&transport), key.clone(), upload_id.to_owned()));
    });
    chunked::upload_in_parts(&file, &options)
        .await
        .map_err(chunked::UploadError::into_api_error)
}

/// Progress reports are at least this far apart (bytes, as thousandths).
const PROGRESS_STEP: u64 = 10;

/// Refuses a file over `cap` before reading it, as the server's 413 would,
/// with its limit in the server's words ("max 25MB", which
/// `limits::server_limit` reads back). The pickers check first, so this is
/// a backstop: nothing over its limit is ever sent.
async fn check_size(path: &Path, cap: u64) -> Result<(), crate::api::ApiError> {
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    if meta.len() > cap {
        return Err(crate::api::ApiError::Http {
            status: 413,
            message: format!("File too large (max {}MB)", cap / crate::limits::MB),
        });
    }
    Ok(())
}

/// Reads the file and posts it as multipart `file`, reporting the bytes
/// handed to the connection as they go.
#[allow(clippy::too_many_arguments)]
async fn upload(
    api: &Api,
    target: &str,
    path: PathBuf,
    name: String,
    content_type: String,
    id: RequestId,
    cap: u64,
    inbox: &UnboundedSender<Input>,
) -> Result<Value, crate::api::ApiError> {
    check_size(&path, cap).await?;
    let read = tokio::task::spawn_blocking(move || std::fs::read(path)).await;
    let bytes = match read {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return Err(crate::api::ApiError::Network(error.to_string())),
        Err(error) => return Err(crate::api::ApiError::Network(error.to_string())),
    };
    upload_bytes(api, target, bytes, name, content_type, id, inbox).await
}

/// Posts `bytes` as multipart `file`, reporting the bytes handed to the
/// connection as they go.
async fn upload_bytes(
    api: &Api,
    target: &str,
    bytes: Vec<u8>,
    name: String,
    content_type: String,
    id: RequestId,
    inbox: &UnboundedSender<Input>,
) -> Result<Value, crate::api::ApiError> {
    use futures_util::StreamExt;
    let total = bytes.len() as u64;
    let chunks: Vec<Vec<u8>> = bytes.chunks(UPLOAD_CHUNK).map(<[u8]>::to_vec).collect();
    let progress = inbox.clone();
    let mut sent = 0u64;
    let mut reported = 0u64;
    let stream = futures_util::stream::iter(chunks).map(move |chunk| {
        sent += chunk.len() as u64;
        let step = sent.saturating_mul(1000) / total.max(1);
        if step >= reported + PROGRESS_STEP || sent == total {
            reported = step;
            let _ = progress.send(Input::UploadProgress { id, sent });
        }
        Ok::<_, std::io::Error>(chunk)
    });
    let body = reqwest::Body::wrap_stream(stream);
    let part = reqwest::multipart::Part::stream_with_length(body, total).file_name(name);
    let part = match part.mime_str(&content_type) {
        Ok(part) => part,
        Err(_) => {
            return Err(crate::api::ApiError::Decode("bad content type".into()));
        }
    };
    let form = reqwest::multipart::Form::new().part("file", part);
    api.upload(target, form).await
}

/// Posts a soundboard sound: the file as `file` plus the form `fields`
/// (SoundboardPicker.tsx `handleUpload`), up to the 50 MB soundboard limit.
async fn sound_upload(
    api: &Api,
    target: &str,
    path: String,
    name: String,
    content_type: String,
    fields: Vec<(String, String)>,
) -> Result<Value, crate::api::ApiError> {
    check_size(Path::new(&path), crate::store::apps::MAX_UPLOAD_BYTES).await?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(name)
        .mime_str(&content_type)
        .map_err(|_| crate::api::ApiError::Decode("bad content type".into()))?;
    let mut form = reqwest::multipart::Form::new().part("file", part);
    for (key, value) in fields {
        form = form.text(key, value);
    }
    api.upload(target, form).await
}

/// Posts a profile picture or banner: the file as `file`, with `kind` for a
/// banner and the kept collectibles for an avatar.
/// `POST /api/camera-backgrounds` with the picture as multipart `file`.
async fn background_upload(
    api: &Api,
    path: String,
    content_type: String,
) -> Result<Value, crate::api::ApiError> {
    let name = Path::new(&path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "background".into());
    check_size(
        Path::new(&path),
        crate::store::backgrounds::MAX_BACKGROUND_BYTES,
    )
    .await?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(name)
        .mime_str(&content_type)
        .map_err(|_| crate::api::ApiError::Decode("bad content type".into()))?;
    api.upload(
        "/api/camera-backgrounds",
        reqwest::multipart::Form::new().part("file", part),
    )
    .await
}

struct VoiceMediaUpload {
    channel_id: String,
    path: String,
    content_type: String,
    width: u32,
    height: u32,
    voice_session: String,
}

/// `POST /api/channels/{id}/voice-status-media`: the file as `file` with
/// its size (VoiceChannelMediaStatusModal.tsx `handleUpload`).
async fn voice_media_upload(
    api: &Api,
    upload: VoiceMediaUpload,
) -> Result<Value, crate::api::ApiError> {
    let path = Path::new(&upload.path);
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "media".into());
    check_size(path, crate::store::extras::MAX_VOICE_MEDIA_UPLOAD_BYTES).await?;
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(name)
        .mime_str(&upload.content_type)
        .map_err(|_| crate::api::ApiError::Decode("bad content type".into()))?;
    let form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("preview_width", upload.width.max(1).to_string())
        .text("preview_height", upload.height.max(1).to_string());
    let headers: Vec<(&'static str, String)> = if upload.voice_session.is_empty() {
        Vec::new()
    } else {
        vec![("X-Voice-Session-Id", upload.voice_session)]
    };
    api.upload_with(
        &format!("/api/channels/{}/voice-status-media", upload.channel_id),
        form,
        &headers,
    )
    .await
}

async fn profile_upload(
    api: &Api,
    asset: crate::store::ProfileAsset,
    path: String,
    content_type: String,
) -> Result<Value, crate::api::ApiError> {
    use crate::store::ProfileAsset;
    let name = Path::new(&path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "image".into());
    // The runtime has no plan: an avatar or banner is held to the most any
    // plan may send (`bigUploads`), and the server's 413 decides between
    // the free 8 MB and that. The picker has already applied the user's own.
    let cap = match asset {
        ProfileAsset::Nameplate => crate::limits::NAMEPLATE,
        ProfileAsset::Banner | ProfileAsset::Avatar { .. } => crate::limits::WORKER_UPLOAD_CAP,
        ProfileAsset::ServerIcon => crate::limits::SERVER_ICON,
    };
    check_size(Path::new(&path), cap).await?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| crate::api::ApiError::Network(error.to_string()))?;
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(name)
        .mime_str(&content_type)
        .map_err(|_| crate::api::ApiError::Decode("bad content type".into()))?;
    let mut form = reqwest::multipart::Form::new();
    match &asset {
        ProfileAsset::Banner => form = form.text("kind", "banner"),
        ProfileAsset::Nameplate => form = form.text("kind", "nameplate"),
        ProfileAsset::Avatar {
            display: Some(display),
        } => form = form.text("avatar_display", display.clone()),
        ProfileAsset::Avatar { display: None } | ProfileAsset::ServerIcon => {}
    }
    api.upload(asset.path(), form.part("file", part)).await
}

/// Fetches `url` into `dest`, creating its folder (at most 500 MB, the
/// largest attachment).
async fn download(api: &Api, url: &str, dest: String) -> Result<(), crate::api::ApiError> {
    api.download(url, Path::new(&dest), crate::api::MAX_DOWNLOAD_BYTES)
        .await
}

/// One device sign-in; reports the code, then the outcome.
async fn sign_in(
    http: reqwest::Client,
    attempt: SignInId,
    inbox: UnboundedSender<Input>,
    nudge: Arc<Notify>,
) {
    let send = |event: SignInEvent| {
        let _ = inbox.send(Input::SignIn { attempt, event });
    };
    let started = match auth::start(&http).await {
        Ok(started) => started,
        Err(error) => return send(SignInEvent::Failed(error.to_string())),
    };
    send(SignInEvent::DeviceCode {
        user_code: started.user_code.clone(),
        url: started.verification_uri_complete.clone(),
    });
    // Cancels the code on Kova too if this task is aborted mid-poll.
    struct CancelOnDrop(Option<(reqwest::Client, String)>);
    impl Drop for CancelOnDrop {
        fn drop(&mut self) {
            if let Some((http, code)) = self.0.take() {
                tokio::spawn(async move { auth::cancel(&http, &code).await });
            }
        }
    }
    let mut guard = CancelOnDrop(Some((http.clone(), started.device_code.clone())));
    let result = auth::wait_for_approval(&http, &started, &nudge).await;
    guard.0 = None;
    send(match result {
        Ok(token) => SignInEvent::Approved(token),
        Err(error) => SignInEvent::Failed(error.to_string()),
    });
}

/// The store actor: the only owner of [`State`]. It reduces whatever is
/// already queued (up to [`MAX_INPUTS_PER_BATCH`]) before flushing the view,
/// so a burst of dispatches reaches the UI as one batch.
async fn actor(mut state: State, mut runner: Runner, mut inbox: UnboundedReceiver<Input>) {
    while let Some(first) = inbox.recv().await {
        let mut next = Some(first);
        let mut reduced = 0;
        while let Some(input) = next.take() {
            runner.input_taken(Instant::now());
            for effect in reduce(&mut state, input) {
                runner.run(effect);
            }
            reduced += 1;
            if reduced < MAX_INPUTS_PER_BATCH {
                next = inbox.try_recv().ok();
            }
        }
        runner.flush();
    }
}

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("yap-core")
            .enable_all()
            .build()
            // Without a runtime there is no client at all; this is the app edge.
            .expect("tokio runtime")
    })
}

/// Starts the core on its own runtime and returns its command channel.
/// `local_offset` puts message times in the user's time zone. With
/// `YAP_FIXTURE` set, the core runs offline on that fixture.
pub fn spawn(
    sink: Sink,
    http: reqwest::Client,
    realtime: Box<dyn Realtime>,
    tokens: Arc<dyn TokenStore>,
    local_offset: LocalOffset,
) -> UnboundedSender<Command> {
    started_at();
    let (commands, mut command_rx) = mpsc::unbounded_channel::<Command>();
    let (inbox, inbox_rx) = mpsc::unbounded_channel();
    let fixture = Fixture::from_env();
    if let Some(fixture) = fixture {
        eprintln!("[fixture] {fixture:?}: offline, no keyring, gateway or voice");
    }
    let state = State::new(&config::get().api_base)
        .with_local_offset(local_offset)
        .with_voice_standby(config::get().voice_standby)
        .with_activity_send(config::get().activity_send)
        // A fixture answers each read itself.
        .with_bootstrap(fixture.is_none());
    runtime().spawn(async move {
        // The fixture runs offline and never touches the cache.
        let cache = fixture.is_none().then(yap_cache::default_path).flatten();
        let runner = Runner::new(http, inbox.clone(), sink, realtime, tokens)
            .with_fixture(fixture)
            .with_cache(cache);
        // Commands join the same queue as effect results, in arrival order,
        // stamped with the wall clock (the store has none).
        tokio::spawn(async move {
            while let Some(command) = command_rx.recv().await {
                let now_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
                if inbox.send(Input::UserAt { command, now_ms }).is_err() {
                    break;
                }
            }
        });
        actor(state, runner, inbox_rx).await;
    });
    commands
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_shells_paste_folder_counts_as_a_pasted_copy() {
        let pasted = r"C:\Users\a\AppData\Local\Yap.Data\cache\paste\image-1.png";
        let legacy = r"C:\Users\a\AppData\Local\YapNative\cache\paste\image-1.png";
        let picked = r"C:\Users\a\Pictures\image-1.png";
        let lookalike = r"C:\Users\a\cache\paste\image-1.png";
        let profiled = r"C:\Users\a\AppData\Local\Yap.Data\profiles\jon\cache\paste\image-1.png";
        let bad_profile = r"C:\Users\a\AppData\Local\Yap.Data\profiles\Jon\cache\paste\image-1.png";
        let stranger = r"C:\Users\a\AppData\Local\Other\profiles\jon\cache\paste\image-1.png";
        assert_eq!(
            [
                pasted,
                legacy,
                picked,
                lookalike,
                profiled,
                bad_profile,
                stranger
            ]
            .map(|p| is_pasted_copy(Path::new(p))),
            [
                cfg!(windows),
                cfg!(windows),
                false,
                false,
                cfg!(windows),
                false,
                false
            ]
        );
    }
}
