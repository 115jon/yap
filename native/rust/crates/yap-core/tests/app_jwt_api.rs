//! The API client with the app JWT exchange on, against a scripted HTTP
//! server: a 401 to the JWT falls back to the session token (and, as the
//! session token is accepted, holds JWTs off), and the calls that need the
//! session token keep it.
//!
//! One configuration per test binary (`config::set`), so this file is one
//! test that walks the whole flow.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use yap_core::api::{Api, ApiError, Token};
use yap_core::config::{self, Config};
use yap_core::store::Method;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Seen {
    method: String,
    path: String,
    authorization: Option<String>,
}

type Script = Arc<dyn Fn(&Seen) -> (u16, Value) + Send + Sync>;

/// Serves `script` on a free port; every request it sees is recorded.
async fn serve(script: Script) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let (script, log) = (Arc::clone(&script), Arc::clone(&log));
            tokio::spawn(async move {
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                while !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut chunk).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                    }
                }
                let text = String::from_utf8_lossy(&buffer).into_owned();
                let mut lines = text.lines();
                let mut start = lines.next().unwrap_or_default().split(' ');
                let (method, path) = (
                    start.next().unwrap_or_default().to_owned(),
                    start.next().unwrap_or_default().to_owned(),
                );
                let authorization = lines
                    .clone()
                    .find_map(|l| {
                        l.strip_prefix("authorization: ")
                            .or_else(|| l.strip_prefix("Authorization: "))
                    })
                    .map(str::to_owned);
                let seen = Seen {
                    method,
                    path,
                    authorization,
                };
                log.lock().unwrap().push(seen.clone());
                let (status, body) = script(&seen);
                let body = body.to_string();
                let response = format!(
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    (base, seen)
}

#[tokio::test]
async fn the_api_carries_a_jwt_and_falls_back_to_the_session_token() {
    // The API refuses the JWT (its JWT check may be switched off) but takes
    // the session token.
    let minted = Arc::new(Mutex::new(0u32));
    let counter = Arc::clone(&minted);
    let script: Script = Arc::new(move |seen| {
        if seen.path.contains("/token") {
            let mut n = counter.lock().unwrap();
            *n += 1;
            return (
                200,
                json!({ "token": format!("jwt-{n}"), "token_type": "Bearer", "expires_in": 300 }),
            );
        }
        match seen.authorization.as_deref() {
            Some("Bearer session-1") => (200, json!({ "ok": true })),
            _ => (401, json!({ "error": "Unauthorized" })),
        }
    });
    let (base, seen) = serve(script).await;

    let mut cfg = Config::from_env();
    cfg.api_base = base.clone();
    cfg.kova_auth_url = base;
    cfg.jwt_exchange = true;
    assert!(config::set(cfg).is_ok(), "this binary's one configuration");

    let api = Api::new(
        yap_core::api::http_client().expect("client"),
        Token::new("session-1"),
    );
    let authorizations = |path: &str| -> Vec<Option<String>> {
        seen.lock()
            .unwrap()
            .iter()
            .filter(|s| s.path == path)
            .map(|s| s.authorization.clone())
            .collect()
    };

    // First call: jwt-1 is refused, so the same call is sent again with the
    // session token and succeeds. The JWT is dropped.
    let first = api.call(Method::Get, "/api/things", &Value::Null).await;
    assert_eq!(first.expect("falls back"), json!({ "ok": true }));
    assert_eq!(
        authorizations("/api/things"),
        vec![Some("Bearer jwt-1".into()), Some("Bearer session-1".into())]
    );

    // The session token got through where the JWT did not, so the API is not
    // taking JWTs: the next calls go straight out with the session token, with
    // no exchange (the cache holds off; its cooldown has its own unit test).
    for _ in 0..2 {
        api.call(Method::Get, "/api/things", &Value::Null)
            .await
            .expect("session token");
    }
    let things = authorizations("/api/things");
    assert_eq!(
        &things[2..],
        &[
            Some("Bearer session-1".into()),
            Some("Bearer session-1".into())
        ]
    );
    assert_eq!(
        *minted.lock().unwrap(),
        1,
        "no exchange while the cache holds off"
    );

    // Handlers that pass the bearer on to Kova keep the session token.
    api.call(Method::Get, "/api/sessions", &Value::Null)
        .await
        .expect("session token");
    assert_eq!(
        authorizations("/api/sessions"),
        vec![Some("Bearer session-1".into())]
    );

    // A session the API refuses even with its own token is still a 401.
    let gone = Api::new(
        yap_core::api::http_client().expect("client"),
        Token::new("session-gone"),
    );
    let refused = gone.call(Method::Get, "/api/things", &Value::Null).await;
    assert!(matches!(refused, Err(ApiError::Unauthorized)));

    // Signing out tells Yap first, with the session token (never a JWT), and
    // then asks Kova to revoke; both are best effort.
    let http = yap_core::api::http_client().expect("client");
    yap_core::auth::revoke(&http, &Token::new("session-1")).await;
    let calls: Vec<(String, Option<String>)> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|s| s.path == "/api/auth/sign-out" || s.path.ends_with("/revoke-session"))
        .map(|s| (s.path.clone(), s.authorization.clone()))
        .collect();
    assert_eq!(calls.len(), 2);
    assert_eq!(
        calls[0],
        (
            "/api/auth/sign-out".to_owned(),
            Some("Bearer session-1".to_owned())
        )
    );
    assert!(calls[1].0.ends_with("/revoke-session"));
}
