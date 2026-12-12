//! App JWTs for the API: the session token traded for a short-lived JWT that
//! the server checks without calling Kova (the web's `src/lib/app-jwt.ts`).
//!
//! On by default ([`crate::config::Config::jwt_exchange`]);
//! `YAP_KOVA_JWT_EXCHANGE=0` turns it off. Off, [`Api`](crate::api::Api) sends
//! the session token as it always did.
//!
//! The JWT is held in memory until [`USE_MARGIN`] before it expires and
//! refreshed in the background from [`REFRESH_LEAD`], so a request normally
//! never waits for an exchange. Anything that goes wrong falls back to the
//! session token:
//! - the exchange fails (any status, or the network): the session token is
//!   used and no new exchange is tried for [`FAILURE_COOLDOWN`] (a 403 or 404,
//!   which a retry will not fix, for [`REFUSED_COOLDOWN`]);
//! - the API answers 401 to the JWT: [`JwtCache::forget`] drops it and the
//!   caller sends the request again with the session token, whose own 401 is
//!   the usual "sign in again". When that resend is accepted, the API is not
//!   taking JWTs at all (its check may be switched off), so
//!   [`JwtCache::hold_off`] sends the session token alone for
//!   [`REFUSED_COOLDOWN`], as for a refused exchange.
//!
//! The chat gateway's ticket (`/api/voice/socket-ticket`) is a request like
//! any other here: it may carry the JWT. The socket itself is admitted by the
//! ticket and never sees either token.

use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::future::BoxFuture;
use reqwest::{Client, StatusCode};
use serde_json::Value;

use crate::config;

/// A JWT this close to its expiry is not sent.
pub const USE_MARGIN: Duration = Duration::from_secs(30);
/// From this close to expiry, a use also starts a background refresh.
pub const REFRESH_LEAD: Duration = Duration::from_secs(90);
pub const FAILURE_COOLDOWN: Duration = Duration::from_secs(15);
pub const REFUSED_COOLDOWN: Duration = Duration::from_secs(300);
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(5);
/// Kova's JWT lifetime, when its answer does not say.
const DEFAULT_LIFETIME: Duration = Duration::from_secs(300);

/// Calls whose handler passes the bearer on to Kova and so needs the session
/// token itself.
const SESSION_TOKEN_PATHS: [&str; 2] = ["/api/sessions", "/api/account/deletion"];

/// Whether a call to `path` may carry a JWT.
pub fn may_carry_jwt(path: &str) -> bool {
    let path = path.split(['?', '#']).next().unwrap_or(path);
    !SESSION_TOKEN_PATHS
        .iter()
        .any(|own| path == *own || path.strip_prefix(own).is_some_and(|r| r.starts_with('/')))
}

/// A minted JWT.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Minted {
    pub jwt: String,
    pub lifetime: Duration,
}

/// Why an exchange gave no JWT.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExchangeError {
    /// 403 or 404: the origin, the app or the key may not exchange.
    Refused,
    /// 401, another status, the network or an unreadable answer.
    Failed,
}

/// Asks Kova for a JWT. A trait so tests can script the answers.
pub trait Exchanger: Send + Sync + 'static {
    fn exchange<'a>(&'a self, session: &'a str) -> BoxFuture<'a, Result<Minted, ExchangeError>>;
}

/// Kova over HTTP: `POST {kova}/api/pub/apps/{pk}/token` with the session
/// token as the bearer.
pub struct KovaExchanger {
    http: Client,
}

impl Exchanger for KovaExchanger {
    fn exchange<'a>(&'a self, session: &'a str) -> BoxFuture<'a, Result<Minted, ExchangeError>> {
        Box::pin(async move {
            let cfg = config::get();
            let response = self
                .http
                .post(format!(
                    "{}/api/pub/apps/{}/token",
                    cfg.kova_auth_url, cfg.publishable_key
                ))
                .bearer_auth(session)
                .header("X-Publishable-Key", &cfg.publishable_key)
                .timeout(EXCHANGE_TIMEOUT)
                .send()
                .await
                .map_err(|_| ExchangeError::Failed)?;
            match response.status() {
                StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                    return Err(ExchangeError::Refused);
                }
                status if !status.is_success() => return Err(ExchangeError::Failed),
                _ => {}
            }
            let body: Value = response.json().await.map_err(|_| ExchangeError::Failed)?;
            let jwt = body
                .get("token")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
                .ok_or(ExchangeError::Failed)?;
            let lifetime = body
                .get("expires_in")
                .and_then(Value::as_u64)
                .map_or(DEFAULT_LIFETIME, Duration::from_secs);
            Ok(Minted {
                jwt: jwt.to_owned(),
                lifetime,
            })
        })
    }
}

type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

struct Held {
    session: String,
    jwt: Arc<str>,
    /// Epoch ms.
    expires_at: u64,
}

#[derive(Default)]
struct State {
    held: Option<Held>,
    /// Epoch ms before which no exchange is tried.
    retry_after: u64,
    refreshing: bool,
    /// Bumped by [`JwtCache::forget`]: an exchange that began before it is
    /// not kept, so it cannot bring back a JWT that was dropped.
    generation: u64,
}

struct Inner {
    state: Mutex<State>,
    /// One exchange at a time, however many requests wait on it.
    gate: tokio::sync::Mutex<()>,
    clock: Clock,
    exchanger: Arc<dyn Exchanger>,
}

/// The JWT held for the signed-in session.
#[derive(Clone)]
pub struct JwtCache {
    inner: Arc<Inner>,
}

fn wall_clock() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn ms(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

impl JwtCache {
    pub fn new(exchanger: Arc<dyn Exchanger>) -> Self {
        Self::with_clock(exchanger, Arc::new(wall_clock))
    }

    /// With a clock of the caller's (epoch ms), for tests.
    pub fn with_clock(exchanger: Arc<dyn Exchanger>, clock: Clock) -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(State::default()),
                gate: tokio::sync::Mutex::new(()),
                clock,
                exchanger,
            }),
        }
    }

    /// A JWT for this session token, or `None` when there is none to send
    /// (the exchange failed or is cooling down). Waits for an exchange only
    /// when no usable JWT is held.
    pub async fn get(&self, session: &str) -> Option<Arc<str>> {
        let now = (self.inner.clock)();
        let (jwt, start_refresh, cooling_down) = {
            let mut state = self.inner.state.lock().unwrap();
            let hit = state
                .held
                .as_ref()
                .filter(|h| {
                    h.session == session && h.expires_at.saturating_sub(now) > ms(USE_MARGIN)
                })
                .map(|h| (Arc::clone(&h.jwt), h.expires_at.saturating_sub(now)));
            match hit {
                Some((jwt, left)) => {
                    let start =
                        left < ms(REFRESH_LEAD) && !state.refreshing && now >= state.retry_after;
                    state.refreshing |= start;
                    (Some(jwt), start, false)
                }
                None => (None, false, now < state.retry_after),
            }
        };
        if let Some(jwt) = jwt {
            if start_refresh {
                self.refresh_in_background(session.to_owned());
            }
            return Some(jwt);
        }
        if cooling_down {
            return None;
        }
        self.exchange(session).await
    }

    fn refresh_in_background(&self, session: String) {
        let cache = self.clone();
        tokio::spawn(async move {
            cache.exchange_forced(&session).await;
            cache.inner.state.lock().unwrap().refreshing = false;
        });
    }

    /// An exchange for a caller that has no usable JWT: another caller may
    /// have got one while this waited at the gate.
    async fn exchange(&self, session: &str) -> Option<Arc<str>> {
        let _gate = self.inner.gate.lock().await;
        let now = (self.inner.clock)();
        {
            let state = self.inner.state.lock().unwrap();
            if let Some(held) = state.held.as_ref().filter(|h| {
                h.session == session && h.expires_at.saturating_sub(now) > ms(USE_MARGIN)
            }) {
                return Some(Arc::clone(&held.jwt));
            }
            if now < state.retry_after {
                return None;
            }
        }
        self.run_exchange(session).await
    }

    /// The background refresh: exchanges whatever is held.
    async fn exchange_forced(&self, session: &str) {
        let _gate = self.inner.gate.lock().await;
        self.run_exchange(session).await;
    }

    async fn run_exchange(&self, session: &str) -> Option<Arc<str>> {
        let started_in = self.inner.state.lock().unwrap().generation;
        let result = self.inner.exchanger.exchange(session).await;
        let now = (self.inner.clock)();
        let mut state = self.inner.state.lock().unwrap();
        if state.generation != started_in {
            // Forgotten while it was out: the caller falls back to the
            // session token.
            return None;
        }
        match result {
            Ok(minted) => {
                let jwt: Arc<str> = minted.jwt.into();
                state.held = Some(Held {
                    session: session.to_owned(),
                    jwt: Arc::clone(&jwt),
                    expires_at: now.saturating_add(ms(minted.lifetime)),
                });
                Some(jwt)
            }
            Err(error) => {
                let cooldown = match error {
                    ExchangeError::Refused => REFUSED_COOLDOWN,
                    ExchangeError::Failed => FAILURE_COOLDOWN,
                };
                state.retry_after = now.saturating_add(ms(cooldown));
                None
            }
        }
    }

    /// Drops the held JWT, e.g. after the API refused it.
    pub fn forget(&self) {
        let mut state = self.inner.state.lock().unwrap();
        state.held = None;
        state.generation = state.generation.wrapping_add(1);
    }
}

impl JwtCache {
    /// Drops the held JWT and tries no exchange for [`REFUSED_COOLDOWN`]:
    /// the API refused a JWT its session token's resend got through with.
    pub fn hold_off(&self) {
        self.forget();
        let now = (self.inner.clock)();
        self.inner.state.lock().unwrap().retry_after = now.saturating_add(ms(REFUSED_COOLDOWN));
    }
}

static GLOBAL: OnceLock<JwtCache> = OnceLock::new();

/// The process's cache, over `http`, when the configuration turns the
/// exchange on.
pub fn global(http: &Client) -> Option<&'static JwtCache> {
    if !config::get().jwt_exchange {
        return None;
    }
    Some(GLOBAL.get_or_init(|| JwtCache::new(Arc::new(KovaExchanger { http: http.clone() }))))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    struct Scripted {
        answers: Mutex<VecDeque<Result<Minted, ExchangeError>>>,
        calls: Mutex<Vec<String>>,
    }

    impl Scripted {
        fn new(answers: Vec<Result<Minted, ExchangeError>>) -> Arc<Self> {
            Arc::new(Self {
                answers: Mutex::new(answers.into()),
                calls: Mutex::new(Vec::new()),
            })
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Exchanger for Scripted {
        fn exchange<'a>(
            &'a self,
            session: &'a str,
        ) -> BoxFuture<'a, Result<Minted, ExchangeError>> {
            Box::pin(async move {
                self.calls.lock().unwrap().push(session.to_owned());
                self.answers
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or(Err(ExchangeError::Failed))
            })
        }
    }

    fn minted(jwt: &str) -> Result<Minted, ExchangeError> {
        Ok(Minted {
            jwt: jwt.to_owned(),
            lifetime: Duration::from_secs(300),
        })
    }

    fn world(
        answers: Vec<Result<Minted, ExchangeError>>,
    ) -> (JwtCache, Arc<Scripted>, Arc<AtomicU64>) {
        let exchanger = Scripted::new(answers);
        let now = Arc::new(AtomicU64::new(1_000_000));
        let clock = {
            let now = Arc::clone(&now);
            Arc::new(move || now.load(Ordering::SeqCst)) as Clock
        };
        (
            JwtCache::with_clock(exchanger.clone(), clock),
            exchanger,
            now,
        )
    }

    fn advance(now: &AtomicU64, by: Duration) {
        now.fetch_add(ms(by), Ordering::SeqCst);
    }

    #[tokio::test]
    async fn exchanges_once_and_reuses_the_jwt() {
        let (cache, exchanger, _) = world(vec![minted("jwt-1")]);

        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));

        assert_eq!(exchanger.calls(), vec!["session-1"]);
    }

    #[tokio::test]
    async fn refreshes_in_the_background_before_the_jwt_runs_out() {
        let (cache, exchanger, now) = world(vec![minted("jwt-1"), minted("jwt-2")]);
        cache.get("session-1").await;

        // Close to expiry but still usable: the held JWT is sent, a refresh starts.
        advance(
            &now,
            Duration::from_secs(300) - REFRESH_LEAD + Duration::from_secs(1),
        );
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));
        for _ in 0..50 {
            if exchanger.calls().len() == 2 {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(exchanger.calls().len(), 2);

        // Once it landed the new one is served, with no further exchange.
        let mut seen = None;
        for _ in 0..50 {
            seen = cache.get("session-1").await;
            if seen.as_deref() == Some("jwt-2") {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(seen.as_deref(), Some("jwt-2"));
        assert_eq!(exchanger.calls().len(), 2);
    }

    #[tokio::test]
    async fn waits_for_a_new_exchange_inside_the_margin() {
        let (cache, exchanger, now) = world(vec![minted("jwt-1"), minted("jwt-2")]);
        cache.get("session-1").await;

        advance(
            &now,
            Duration::from_secs(300) - USE_MARGIN + Duration::from_secs(1),
        );

        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-2"));
        assert_eq!(exchanger.calls().len(), 2);
    }

    #[tokio::test]
    async fn exchanges_again_for_another_session_token() {
        let (cache, exchanger, _) = world(vec![minted("jwt-a"), minted("jwt-b")]);

        assert_eq!(cache.get("session-a").await.as_deref(), Some("jwt-a"));
        assert_eq!(cache.get("session-b").await.as_deref(), Some("jwt-b"));
        assert_eq!(exchanger.calls(), vec!["session-a", "session-b"]);
    }

    #[tokio::test]
    async fn shares_one_exchange_between_concurrent_callers() {
        let (cache, exchanger, _) = world(vec![minted("jwt-1")]);

        let (a, b) = tokio::join!(cache.get("session-1"), cache.get("session-1"));

        assert_eq!(a.as_deref(), Some("jwt-1"));
        assert_eq!(b.as_deref(), Some("jwt-1"));
        assert_eq!(exchanger.calls().len(), 1);
    }

    #[tokio::test]
    async fn falls_back_and_holds_off_after_a_failure() {
        let (cache, exchanger, now) = world(vec![Err(ExchangeError::Failed), minted("jwt-1")]);

        assert_eq!(cache.get("session-1").await, None);
        assert_eq!(cache.get("session-1").await, None);
        assert_eq!(exchanger.calls().len(), 1);

        advance(&now, FAILURE_COOLDOWN + Duration::from_millis(1));
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));
    }

    #[tokio::test]
    async fn holds_off_longer_when_kova_refuses_the_app() {
        let (cache, exchanger, now) = world(vec![Err(ExchangeError::Refused), minted("jwt-1")]);

        assert_eq!(cache.get("session-1").await, None);
        advance(&now, FAILURE_COOLDOWN + Duration::from_millis(1));
        assert_eq!(cache.get("session-1").await, None);
        assert_eq!(exchanger.calls().len(), 1);

        advance(&now, REFUSED_COOLDOWN);
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));
    }

    #[tokio::test]
    async fn forget_drops_the_jwt_so_the_next_call_exchanges_again() {
        let (cache, exchanger, _) = world(vec![minted("jwt-1"), minted("jwt-2")]);
        cache.get("session-1").await;

        cache.forget();

        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-2"));
        assert_eq!(exchanger.calls().len(), 2);
    }

    #[tokio::test]
    async fn hold_off_sends_no_jwt_until_the_cooldown_ends() {
        let (cache, exchanger, now) = world(vec![minted("jwt-1"), minted("jwt-2")]);
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-1"));

        cache.hold_off();

        assert_eq!(cache.get("session-1").await, None);
        advance(&now, FAILURE_COOLDOWN + Duration::from_millis(1));
        assert_eq!(cache.get("session-1").await, None);
        assert_eq!(exchanger.calls().len(), 1);

        advance(&now, REFUSED_COOLDOWN);
        assert_eq!(cache.get("session-1").await.as_deref(), Some("jwt-2"));
        assert_eq!(exchanger.calls().len(), 2);
    }

    /// An exchanger that holds its answer until the test lets it go.
    struct Held {
        release: tokio::sync::Notify,
        started: tokio::sync::Notify,
    }

    impl Exchanger for Held {
        fn exchange<'a>(
            &'a self,
            _session: &'a str,
        ) -> BoxFuture<'a, Result<Minted, ExchangeError>> {
            Box::pin(async move {
                self.started.notify_one();
                self.release.notified().await;
                minted("jwt-stale")
            })
        }
    }

    #[tokio::test]
    async fn an_exchange_that_finishes_after_forget_is_not_kept() {
        let held = Arc::new(Held {
            release: tokio::sync::Notify::new(),
            started: tokio::sync::Notify::new(),
        });
        let cache = JwtCache::with_clock(held.clone(), Arc::new(|| 1_000_000));

        let pending = {
            let cache = cache.clone();
            tokio::spawn(async move { cache.get("session-1").await })
        };
        held.started.notified().await;
        cache.forget(); // signed out while the exchange was out
        held.release.notify_one();

        assert_eq!(pending.await.unwrap(), None);
        assert!(cache.inner.state.lock().unwrap().held.is_none());
    }

    #[test]
    fn is_on_by_default() {
        assert!(config::get().jwt_exchange);
        assert!(global(&Client::new()).is_some());
    }

    #[test]
    fn calls_that_pass_the_bearer_to_kova_keep_the_session_token() {
        assert!(may_carry_jwt("/api/bootstrap"));
        assert!(may_carry_jwt("/api/sessionsx"));
        assert!(!may_carry_jwt("/api/sessions"));
        assert!(!may_carry_jwt("/api/sessions?x=1"));
        assert!(!may_carry_jwt("/api/account/deletion"));
        assert!(!may_carry_jwt("/api/account/deletion/restore"));
    }
}
