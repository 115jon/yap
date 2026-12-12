//! The gateway ticket asked for ahead of the connect (a cold launch asks
//! with `me`): the first attempt uses it while it is fresh, and anything
//! else (stale, failed, refused) asks for its own, with no other effect.
//! A local server stands in for the API.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use yap_core::api::{http_client, TicketPrefetch, TICKET_PREFETCH_FRESH};
use yap_core::{config, Api, ApiError, Token};

/// Serves `POST /api/voice/socket-ticket` as `ticket-<n>` for the n-th
/// request, and answers 401 while `refuse` is set. Returns the request
/// counter.
fn serve(refuse: Arc<AtomicUsize>) -> Arc<AtomicUsize> {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let mut cfg = config::Config::from_env();
    cfg.gateway_origin.clone_from(&base);
    cfg.api_base = base;
    assert!(config::set(cfg).is_ok(), "configured before any read");
    let requests = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&requests);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let (mut stream, requests, refuse) = (
                stream.expect("accept"),
                Arc::clone(&counted),
                Arc::clone(&refuse),
            );
            std::thread::spawn(move || {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if stream.read(&mut byte).unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_lowercase();
                let length = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                let mut body = vec![0u8; length];
                let _ = stream.read_exact(&mut body);
                let n = requests.fetch_add(1, Ordering::SeqCst) + 1;
                let (status, body) = if refuse.load(Ordering::SeqCst) > 0 {
                    ("401 Unauthorized", r#"{"error":"nope"}"#.to_owned())
                } else {
                    ("200 OK", format!(r#"{{"ticket":"ticket-{n}"}}"#))
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            });
        }
    });
    requests
}

fn api() -> Api {
    Api::new(http_client().expect("client"), Token::new("tok_fixture"))
}

#[tokio::test]
async fn the_first_attempt_should_use_the_prefetch_only_while_it_is_fresh() {
    let refuse = Arc::new(AtomicUsize::new(0));
    let requests = serve(Arc::clone(&refuse));

    // Fresh: the one request is the prefetch, and the first attempt takes it.
    let first = api().prefetch_gateway_ticket();
    let connecting = api().with_first_ticket(first);
    assert_eq!(connecting.gateway_ticket().await.as_deref(), Ok("ticket-1"));
    assert_eq!(requests.load(Ordering::SeqCst), 1);
    // It is used once: the next attempt asks for its own.
    assert_eq!(connecting.gateway_ticket().await.as_deref(), Ok("ticket-2"));

    // Stale by the time the first attempt asks (a slow `me`, a backoff):
    // dropped, and a fresh one is asked for.
    let aged = Instant::now()
        .checked_sub(TICKET_PREFETCH_FRESH + Duration::from_secs(1))
        .expect("the clock has run that long");
    let old = api().prefetch_gateway_ticket();
    let stale = TicketPrefetch::new(tokio::spawn(async { Ok("ticket-old".to_owned()) }), aged);
    old.abort();
    let connecting = api().with_first_ticket(stale);
    let before = requests.load(Ordering::SeqCst);
    assert_eq!(
        connecting.gateway_ticket().await,
        Ok(format!("ticket-{}", before + 1))
    );

    // A prefetch that failed (here: refused) falls back to a fresh request,
    // which answers on its own terms: no sign-out is decided here.
    let failed = TicketPrefetch::new(
        tokio::spawn(async { Err(ApiError::Unauthorized) }),
        Instant::now(),
    );
    let connecting = api().with_first_ticket(failed);
    let before = requests.load(Ordering::SeqCst);
    assert_eq!(
        connecting.gateway_ticket().await,
        Ok(format!("ticket-{}", before + 1))
    );
    assert_eq!(requests.load(Ordering::SeqCst), before + 1);

    // The fresh request is the one that is judged: refused, it is the
    // ticket endpoint's 401 the connection counts, as without a prefetch.
    refuse.store(1, Ordering::SeqCst);
    let failed = TicketPrefetch::new(
        tokio::spawn(async { Err(ApiError::Unauthorized) }),
        Instant::now(),
    );
    let connecting = api().with_first_ticket(failed);
    assert_eq!(
        connecting.gateway_ticket().await,
        Err(ApiError::Unauthorized)
    );
}
