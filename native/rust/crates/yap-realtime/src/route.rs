//! Which path a realtime socket dials: the gateway's (`/api/rt/...`) or the
//! original one, which stays live as the fallback.
//!
//! A socket tries the gateway path first. A transport failure before the
//! socket opens (no network, TLS, or an upgrade answered 5xx, 404 or 426)
//! sends it to the original path at once, on a fresh ticket, and every
//! socket in the process keeps using the original paths for [`STICKY`].
//! A refused upgrade (401, 403) never falls back: a bad ticket or origin
//! gets no second try.

use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::Error;

/// How long the original paths are used after a gateway transport failure.
pub const STICKY: Duration = Duration::from_secs(5 * 60);

/// Which family of paths to dial.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Gateway,
    Main,
}

impl Route {
    /// For log lines.
    pub fn name(self) -> &'static str {
        match self {
            Self::Gateway => "gateway",
            Self::Main => "main",
        }
    }
}

/// The shared sticky state: when the gateway may be tried again.
#[derive(Debug, Default)]
pub struct Routes {
    main_until: Mutex<Option<Instant>>,
}

impl Routes {
    pub fn new() -> Self {
        Self::default()
    }

    /// The one instance every socket of the process shares.
    pub fn shared() -> Arc<Self> {
        static SHARED: OnceLock<Arc<Routes>> = OnceLock::new();
        Arc::clone(SHARED.get_or_init(|| Arc::new(Self::new())))
    }

    pub fn route(&self) -> Route {
        self.route_at(Instant::now())
    }

    /// [`Routes::route`] with the clock passed in.
    pub fn route_at(&self, now: Instant) -> Route {
        let Ok(mut until) = self.main_until.lock() else {
            return Route::Gateway;
        };
        match *until {
            Some(end) if now < end => Route::Main,
            _ => {
                *until = None;
                Route::Gateway
            }
        }
    }

    /// The gateway failed before a socket opened: use the original paths
    /// for [`STICKY`].
    pub fn note_gateway_failure(&self) {
        self.note_gateway_failure_at(Instant::now());
    }

    pub fn note_gateway_failure_at(&self, now: Instant) {
        if let Ok(mut until) = self.main_until.lock() {
            *until = Some(now + STICKY);
        }
    }
}

/// The gateway form of an original socket URL, or `None` for any other URL.
///
/// `/api/gateway` becomes `/api/rt/gateway` and `/api/channels/{id}/ws` or
/// `/voice` becomes `/api/rt/channels/{id}/ws` or `/voice`; scheme, host
/// and query are kept.
pub fn gateway_url(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let slash = rest.find('/')?;
    let (host, path_and_query) = rest.split_at(slash);
    let path = path_and_query.split('?').next().unwrap_or(path_and_query);
    let is_socket = path == "/api/gateway" || is_channel_socket(path);
    let tail = path_and_query.strip_prefix("/api")?;
    is_socket.then(|| format!("{scheme}://{host}/api/rt{tail}"))
}

fn is_channel_socket(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/channels/") else {
        return false;
    };
    let mut parts = rest.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(id), Some("ws" | "voice"), None) if !id.is_empty()
    )
}

/// Whether an upgrade answered with `status` says the gateway is not
/// serving (and the original path may be): 5xx, 404 or 426. A 401 or 403
/// is the ticket or origin being refused: not a fallback.
pub fn status_falls_back(status: u16) -> bool {
    matches!(status, 404 | 426 | 500..=599)
}

/// Whether a failed connect, before the socket opened, falls back to the
/// original path.
pub fn is_gateway_failure(error: &Error) -> bool {
    match error {
        Error::Io(_) | Error::Tls(_) | Error::ConnectionClosed => true,
        Error::Protocol(
            ProtocolError::HandshakeIncomplete | ProtocolError::ResetWithoutClosingHandshake,
        ) => true,
        Error::Http(response) => status_falls_back(response.status().as_u16()),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use tokio_tungstenite::tungstenite::http::Response;

    use super::*;

    fn http(status: u16) -> Error {
        Error::Http(Box::new(
            Response::builder().status(status).body(None).unwrap(),
        ))
    }

    #[test]
    fn socket_urls_should_map_to_the_gateway() {
        for (main, gateway) in [
            (
                "wss://api.test/api/gateway",
                "wss://api.test/api/rt/gateway",
            ),
            (
                "ws://127.0.0.1:8787/api/channels/c-1/ws?v=1",
                "ws://127.0.0.1:8787/api/rt/channels/c-1/ws?v=1",
            ),
            (
                "wss://api.test/api/channels/dm-call-a-b/voice?v=1",
                "wss://api.test/api/rt/channels/dm-call-a-b/voice?v=1",
            ),
        ] {
            assert_eq!(gateway_url(main).as_deref(), Some(gateway), "{main}");
        }
    }

    #[test]
    fn other_urls_should_not_map() {
        for url in [
            "wss://api.test/api/rt/gateway",
            "wss://api.test/api/channels/c1/messages",
            "wss://api.test/api/channels//ws",
            "wss://api.test/api/channels/c1/ws/extra",
            "wss://api.test/api/gateways",
            "wss://api.test",
            "not a url",
        ] {
            assert_eq!(gateway_url(url), None, "{url}");
        }
    }

    #[test]
    fn transport_failures_and_server_errors_should_fall_back() {
        assert!(is_gateway_failure(&Error::Io(io::Error::other("refused"))));
        assert!(is_gateway_failure(&Error::ConnectionClosed));
        assert!(is_gateway_failure(&Error::Protocol(
            ProtocolError::HandshakeIncomplete
        )));
        for status in [500, 502, 503, 504, 404, 426] {
            assert!(is_gateway_failure(&http(status)), "{status}");
        }
    }

    #[test]
    fn refused_upgrades_should_not_fall_back() {
        for status in [401, 403, 400, 429, 101, 200] {
            assert!(!is_gateway_failure(&http(status)), "{status}");
        }
        assert!(!is_gateway_failure(&Error::AttackAttempt));
    }

    #[test]
    fn the_gateway_should_be_the_default_route() {
        assert_eq!(Routes::new().route(), Route::Gateway);
    }

    #[test]
    fn a_failure_should_pin_the_main_paths_for_five_minutes() {
        let routes = Routes::new();
        let start = Instant::now();
        routes.note_gateway_failure_at(start);
        assert_eq!(routes.route_at(start), Route::Main);
        assert_eq!(
            routes.route_at(start + STICKY - Duration::from_secs(1)),
            Route::Main
        );
        assert_eq!(routes.route_at(start + STICKY), Route::Gateway);
        // Cleared: stays on the gateway until the next failure.
        assert_eq!(routes.route_at(start), Route::Gateway);
    }

    #[test]
    fn a_later_failure_should_restart_the_window() {
        let routes = Routes::new();
        let start = Instant::now();
        routes.note_gateway_failure_at(start);
        let later = start + STICKY;
        assert_eq!(routes.route_at(later), Route::Gateway);
        routes.note_gateway_failure_at(later);
        assert_eq!(routes.route_at(later + STICKY / 2), Route::Main);
    }
}
