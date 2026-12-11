//! The boot bundle: `GET /api/bootstrap` answers, in one request, what the
//! launch used to ask for in about a dozen (me, servers, read states,
//! notifications, DMs, friends, notification settings, every server's
//! channel tree, and the open server's members and newest page).
//!
//! The store does not read the bundle with a second code path. The launch
//! asks for each of those reads exactly as before, and a request the bundle
//! can answer is answered from it instead of the network: the answer goes
//! through the same `Input::Http` routing a response would, under the id the
//! request was given, so every handler runs on the same data in the same
//! way. A part the bundle lacks, and any other request, goes to the network
//! as usual. While the bundle is in flight those reads wait for it; if it
//! fails (an older server, no network) they are sent as they were.
//!
//! Each part answers one request, and the bundle is dropped once the chain
//! of reads it started has run out, so a later read (opening a server, a
//! refetch after an event) always asks the server.

use std::collections::VecDeque;

use serde_json::Value;

use super::effect::{ApiRequest, ApiResponse, HttpReason};
use super::friends::FriendsRequest;
use super::notify::NotifyRequest;
use super::RequestId;
use crate::api::ApiError;

/// The decoded parts of a bundle: each request a part answers, with the
/// response the request would have decoded from its own endpoint's body.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Bundle {
    parts: Vec<(ApiRequest, ApiResponse)>,
}

impl Bundle {
    /// Decodes a `GET /api/bootstrap` body. It must hold `me` and `servers`
    /// (anything else is not this endpoint's answer: a host that serves a
    /// page for unknown routes answers 200 with no JSON). A part that does
    /// not decode is left out, and its request goes to the network.
    pub fn decode(body: Value) -> Result<Self, ApiError> {
        let Value::Object(mut body) = body else {
            return Err(ApiError::Decode("bootstrap: not a JSON object".into()));
        };
        if !body.contains_key("me") || !body.contains_key("servers") {
            return Err(ApiError::Decode("bootstrap: no me or servers".into()));
        }
        let mut bundle = Self::default();
        for (key, request) in [
            ("me", ApiRequest::Me),
            ("servers", ApiRequest::Servers),
            ("readStates", ApiRequest::ReadStates),
            ("notifications", ApiRequest::Notifications),
            ("dms", ApiRequest::Dms),
            ("friends", ApiRequest::Friends(FriendsRequest::List)),
            ("notifySettings", ApiRequest::Notify(NotifyRequest::List)),
        ] {
            if let Some(part) = body.remove(key) {
                bundle.push(request, part);
            }
        }
        if let Some(Value::Object(trees)) = body.remove("channelsByServer") {
            for (server_id, tree) in trees {
                bundle.push(ApiRequest::Channels { server_id }, tree);
            }
        }
        if let Some(Value::Object(mut active)) = body.remove("active") {
            if let Some(server_id) = active.get("serverId").and_then(Value::as_str) {
                let server_id = server_id.to_owned();
                if let Some(tree) = active.remove("channels") {
                    // The tree in `channelsByServer` is the same one.
                    let request = ApiRequest::Channels {
                        server_id: server_id.clone(),
                    };
                    if !bundle.has(&request) {
                        bundle.push(request, tree);
                    }
                }
                if let Some(members) = active.remove("members") {
                    bundle.push(
                        ApiRequest::Members {
                            server_id: server_id.clone(),
                        },
                        members,
                    );
                }
            }
            let channel_id = active
                .get("channelId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            if let (Some(channel_id), Some(page)) = (channel_id, active.remove("messages")) {
                let request = ApiRequest::Messages {
                    channel_id,
                    before: None,
                };
                bundle.push(request, page);
            }
        }
        Ok(bundle)
    }

    fn push(&mut self, request: ApiRequest, body: Value) {
        if body.is_null() {
            return;
        }
        if let Ok(response) = request.decode(body) {
            self.parts.push((request, response));
        }
    }

    fn has(&self, request: &ApiRequest) -> bool {
        self.parts.iter().any(|(part, _)| part == request)
    }

    /// The response for `request`, once: a second ask finds nothing.
    pub(super) fn take(&mut self, request: &ApiRequest) -> Option<ApiResponse> {
        let at = self.parts.iter().position(|(part, _)| part == request)?;
        Some(self.parts.remove(at).1)
    }

    /// The requests the bundle still answers.
    pub fn requests(&self) -> impl Iterator<Item = &ApiRequest> {
        self.parts.iter().map(|(request, _)| request)
    }
}

/// A read the bundle can answer.
pub(super) fn is_boot_read(request: &ApiRequest) -> bool {
    matches!(
        request,
        ApiRequest::Me
            | ApiRequest::Servers
            | ApiRequest::ReadStates
            | ApiRequest::Notifications
            | ApiRequest::Dms
            | ApiRequest::Friends(FriendsRequest::List)
            | ApiRequest::Notify(NotifyRequest::List)
            | ApiRequest::Channels { .. }
            | ApiRequest::Members { .. }
            | ApiRequest::Messages { before: None, .. }
    )
}

/// A read that waits for the bundle.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Deferred {
    pub id: RequestId,
    pub request: ApiRequest,
    pub reason: HttpReason,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(super) enum Stage {
    /// No bundle: every read goes to the network.
    #[default]
    Idle,
    /// The bundle's request is in flight; the reads it can answer wait.
    Waiting {
        id: RequestId,
        deferred: Vec<Deferred>,
    },
    /// The bundle is here; its reads are being answered.
    Ready(Bundle),
}

/// The bundle's part of the state.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Bootstrap {
    /// Whether a session starts by asking for the bundle.
    pub enabled: bool,
    pub stage: Stage,
    /// Answers taken from the bundle, routed after the response that
    /// started them.
    pub answers: VecDeque<(RequestId, Result<ApiResponse, ApiError>)>,
}
