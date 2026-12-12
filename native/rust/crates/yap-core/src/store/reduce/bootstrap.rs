//! Starting a session with the boot bundle ([`crate::store::bootstrap`]):
//! the request, the reads that wait for it, and the answers taken from it.

use super::Effects;
use crate::api::ApiError;
use crate::store::bootstrap::{is_boot_read, Deferred, Stage};
use crate::store::state::State;
use crate::store::{ApiRequest, ApiResponse, Effect, HttpReason, RequestId};

impl State {
    /// Starts a session's reads with the bundle's request, opening the
    /// server and channel last shown (`None`: the server picks).
    pub(super) fn begin_bootstrap(
        &mut self,
        fx: &mut Effects,
        server: Option<String>,
        channel: Option<String>,
    ) {
        self.bootstrap.stage = Stage::Idle;
        self.bootstrap.answers.clear();
        if !self.bootstrap.enabled {
            return;
        }
        let Some(token) = self.session.as_ref().map(|s| s.token.clone()) else {
            return;
        };
        let id = RequestId(self.next_id());
        fx.push(Effect::Http {
            id,
            token,
            request: ApiRequest::Bootstrap { server, channel },
            reason: HttpReason::Other,
        });
        self.bootstrap.stage = Stage::Waiting {
            id,
            deferred: Vec::new(),
        };
    }

    /// Forgets the bundle (a session ended).
    pub(super) fn end_bootstrap(&mut self) {
        self.bootstrap.stage = Stage::Idle;
        self.bootstrap.answers.clear();
    }

    /// Takes a request the bundle answers (or will): `true` when the
    /// request must not go to the network. The answer, when it is already
    /// here, is routed with [`Self::drain_bootstrap`].
    pub(super) fn bundle_takes(
        &mut self,
        id: RequestId,
        request: &ApiRequest,
        reason: HttpReason,
    ) -> bool {
        if !is_boot_read(request) {
            return false;
        }
        match &mut self.bootstrap.stage {
            Stage::Idle => false,
            Stage::Waiting { deferred, .. } => {
                deferred.push(Deferred {
                    id,
                    request: request.clone(),
                    reason,
                });
                true
            }
            Stage::Ready(bundle) => match bundle.take(request) {
                Some(response) => {
                    self.bootstrap.answers.push_back((id, Ok(response)));
                    true
                }
                None => false,
            },
        }
    }

    /// The bundle's own answer, when `id` is its request: the waiting reads
    /// are answered from it, or sent as they were if it failed. Gives the
    /// result back when `id` is some other request's.
    pub(super) fn on_bootstrap(
        &mut self,
        fx: &mut Effects,
        id: RequestId,
        result: Result<ApiResponse, ApiError>,
    ) -> Option<Result<ApiResponse, ApiError>> {
        if !matches!(&self.bootstrap.stage, Stage::Waiting { id: waiting, .. } if *waiting == id) {
            return Some(result);
        }
        let Stage::Waiting { deferred, .. } = std::mem::take(&mut self.bootstrap.stage) else {
            return None;
        };
        let mut bundle = match result {
            Ok(ApiResponse::Bootstrap(bundle)) => Some(*bundle),
            // An older server, no network, a refusal: the reads go as before.
            Ok(_) | Err(_) => None,
        };
        for read in deferred {
            let answer = bundle.as_mut().and_then(|b| b.take(&read.request));
            match answer {
                Some(response) => self.bootstrap.answers.push_back((read.id, Ok(response))),
                None => self.send_read(fx, read),
            }
        }
        if let Some(bundle) = bundle {
            self.bootstrap.stage = Stage::Ready(bundle);
        }
        None
    }

    fn send_read(&mut self, fx: &mut Effects, read: Deferred) {
        let Some(token) = self.session.as_ref().map(|s| s.token.clone()) else {
            return;
        };
        fx.push(Effect::Http {
            id: read.id,
            token,
            request: read.request,
            reason: read.reason,
        });
    }

    /// Routes the answers taken from the bundle, and those the handlers
    /// take from it in turn, then drops what is left of it: the chain of
    /// reads it was for has run out.
    pub(super) fn drain_bootstrap(&mut self, fx: &mut Effects) {
        while let Some((id, result)) = self.bootstrap.answers.pop_front() {
            self.route_http(fx, id, result);
            self.settle_refresh(fx);
        }
        if matches!(self.bootstrap.stage, Stage::Ready(_)) {
            self.bootstrap.stage = Stage::Idle;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::{json, Value};
    use yap_cache::Snapshot;

    use super::super::reduce;
    use crate::api::{ApiError, Token};
    use crate::store::bootstrap::Bundle;
    use crate::store::friends::FriendsRequest;
    use crate::store::notify::NotifyRequest;
    use crate::store::state::State;
    use crate::store::{ApiRequest, ApiResponse, Command, Effect, Input, Page, Phase, RequestId};

    const BASE: &str = "https://api.fixture.invalid";
    const SERVER: &str = "srv_fixture";
    const OTHER: &str = "srv_fixture_two";
    const TEXT: &str = "chan_fixture_text";

    fn fixture(name: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../../packages/protocol/fixtures")
            .join(name);
        let text = std::fs::read_to_string(&path).expect("fixture");
        serde_json::from_str(&text).expect("json")
    }

    /// The second server's tree: the fixture's, under other ids.
    fn other_tree() -> Value {
        json!({
            "categories": [],
            "channels": [{
                "id": "chan_other_text", "server_id": OTHER, "name": "lobby",
                "channel_type": "text", "category_id": null, "position": 0,
                "created_at": "2026-11-02T00:00:00.000Z", "permissions": 1024,
            }],
        })
    }

    fn messages(channel: &str) -> ApiRequest {
        ApiRequest::Messages {
            channel_id: channel.into(),
            before: None,
        }
    }

    /// What each endpoint answers for the fixture account.
    fn endpoint_body(request: &ApiRequest) -> Option<Value> {
        Some(match request {
            ApiRequest::Me => fixture("user-me.json"),
            ApiRequest::Servers => fixture("servers-list.json"),
            ApiRequest::Channels { server_id } if server_id == SERVER => {
                fixture("channels-response.json")
            }
            ApiRequest::Channels { server_id } if server_id == OTHER => other_tree(),
            ApiRequest::Messages {
                channel_id,
                before: None,
            } if channel_id == TEXT => fixture("messages-page.json"),
            ApiRequest::Members { .. } => json!([]),
            ApiRequest::ReadStates => json!({ "read_states": [], "last_messages": [] }),
            ApiRequest::Notifications => json!({ "notifications": [], "unread_count": 0 }),
            ApiRequest::Dms => json!([]),
            ApiRequest::Friends(FriendsRequest::List) => json!([]),
            ApiRequest::Notify(NotifyRequest::List) => {
                json!({ "settings": [], "server_time": "2026-12-11T00:00:00.000Z" })
            }
            _ => return None,
        })
    }

    /// The body `GET /api/bootstrap` answers: each part is its endpoint's.
    fn bundle_body() -> Value {
        let body = |request: ApiRequest| endpoint_body(&request).expect("body");
        let mut page = fixture("messages-page.json");
        page["hasMoreAfter"] = json!(false);
        json!({
            "me": body(ApiRequest::Me),
            "servers": body(ApiRequest::Servers),
            "readStates": body(ApiRequest::ReadStates),
            "notifications": body(ApiRequest::Notifications),
            "dms": body(ApiRequest::Dms),
            "friends": body(ApiRequest::Friends(FriendsRequest::List)),
            "notifySettings": body(ApiRequest::Notify(NotifyRequest::List)),
            "channelsByServer": {
                SERVER: fixture("channels-response.json"),
                OTHER: other_tree(),
            },
            "active": {
                "serverId": SERVER,
                "channelId": TEXT,
                "channels": fixture("channels-response.json"),
                "members": [],
                // The page as its own endpoint answers, and `hasMoreAfter`.
                "messages": page,
            },
        })
    }

    fn calls(fx: &[Effect]) -> Vec<(RequestId, ApiRequest)> {
        fx.iter()
            .filter_map(|e| match e {
                Effect::Http { id, request, .. } => Some((*id, request.clone())),
                _ => None,
            })
            .collect()
    }

    /// What a launch asks for, but the announcement check.
    fn first_calls(fx: &[Effect]) -> Vec<ApiRequest> {
        calls(fx)
            .into_iter()
            .map(|(_, request)| request)
            .filter(|request| *request != ApiRequest::SiteConfig)
            .collect()
    }

    /// Answers every request the effects hold, and those the answers lead
    /// to, from `serve`; returns what was asked, in order.
    fn settle(
        state: &mut State,
        mut fx: Vec<Effect>,
        serve: &dyn Fn(&ApiRequest) -> Result<Value, ApiError>,
    ) -> Vec<ApiRequest> {
        let mut asked = Vec::new();
        loop {
            let batch = calls(&fx);
            if batch.is_empty() {
                return asked;
            }
            fx.clear();
            for (id, request) in batch {
                let result = serve(&request).and_then(|body| request.decode(body));
                asked.push(request);
                fx.extend(reduce(state, Input::Http { id, result }));
            }
        }
    }

    fn fan_out(request: &ApiRequest) -> Result<Value, ApiError> {
        endpoint_body(request).ok_or_else(|| ApiError::Network("not served".into()))
    }

    fn bundled(request: &ApiRequest) -> Result<Value, ApiError> {
        match request {
            ApiRequest::Bootstrap { .. } => Ok(bundle_body()),
            other => fan_out(other),
        }
    }

    fn missing(request: &ApiRequest) -> Result<Value, ApiError> {
        match request {
            ApiRequest::Bootstrap { .. } => Err(ApiError::Http {
                status: 404,
                message: "request failed".into(),
            }),
            other => fan_out(other),
        }
    }

    fn snapshot() -> Snapshot {
        let ApiResponse::Messages(Page { messages, .. }) = messages(TEXT)
            .decode(fixture("messages-page.json"))
            .expect("page")
        else {
            panic!("not a page");
        };
        Snapshot {
            me: serde_json::from_value(fixture("user-me.json")).expect("me"),
            servers: serde_json::from_value(fixture("servers-list.json")).expect("servers"),
            channels: vec![(
                SERVER.into(),
                serde_json::from_value(fixture("channels-response.json")).expect("channels"),
            )],
            active_server: Some(SERVER.into()),
            active_channel: Some(TEXT.into()),
            messages,
            written_at_ms: 0,
            voice: None,
            scroll_positions: Vec::new(),
            last_channels: Vec::new(),
            collapsed_categories: Vec::new(),
        }
    }

    /// A launch with a stored token (and a cached session, when given).
    fn launch(state: &mut State, snapshot: Option<Snapshot>) -> Vec<Effect> {
        match snapshot {
            None => reduce(state, Input::TokenLoaded(Some(Token::new("tok")))),
            Some(snapshot) => {
                reduce(state, Input::User(Command::Start));
                reduce(state, Input::TokenLoaded(Some(Token::new("tok"))));
                reduce(state, Input::SnapshotLoaded(Some(Box::new(snapshot))))
            }
        }
    }

    /// The state with what only differs by how it was asked for set aside.
    fn comparable(mut state: State) -> State {
        state.next_id = 0;
        state.bootstrap.enabled = false;
        state
    }

    /// The two states are equal; when not, the first lines that differ.
    fn same_state(a: State, b: State) {
        let (a, b) = (comparable(a), comparable(b));
        if a == b {
            return;
        }
        let (a, b) = (format!("{a:#?}"), format!("{b:#?}"));
        let differing: Vec<String> = a
            .lines()
            .zip(b.lines())
            .filter(|(x, y)| x != y)
            .take(6)
            .map(|(x, y)| format!("{x}  !=  {y}"))
            .collect();
        panic!(
            "states differ:
{}",
            differing.join(
                "
"
            )
        );
    }

    #[test]
    fn bundle_should_decode_each_part_as_its_endpoint_does() {
        let bundle = Bundle::decode(bundle_body()).expect("bundle");
        let mut asked: Vec<ApiRequest> = bundle.requests().cloned().collect();
        let mut wanted = vec![
            ApiRequest::Me,
            ApiRequest::Servers,
            ApiRequest::ReadStates,
            ApiRequest::Notifications,
            ApiRequest::Dms,
            ApiRequest::Friends(FriendsRequest::List),
            ApiRequest::Notify(NotifyRequest::List),
            ApiRequest::Channels {
                server_id: SERVER.into(),
            },
            ApiRequest::Channels {
                server_id: OTHER.into(),
            },
            ApiRequest::Members {
                server_id: SERVER.into(),
            },
            messages(TEXT),
        ];
        let key = |r: &ApiRequest| format!("{r:?}");
        asked.sort_by_key(key);
        wanted.sort_by_key(key);
        assert_eq!(asked, wanted);

        // A part decodes to what its own endpoint's body does.
        let Bundle { .. } = bundle;
        let mut bundle = Bundle::decode(bundle_body()).expect("bundle");
        for request in [ApiRequest::Me, ApiRequest::Servers, messages(TEXT)] {
            let alone = request
                .decode(endpoint_body(&request).expect("body"))
                .expect("decodes");
            assert_eq!(bundle.take(&request), Some(alone), "{request:?}");
            // Once: the same read asked again goes to the network.
            assert_eq!(bundle.take(&request), None);
        }
    }

    #[test]
    fn bundle_should_refuse_a_body_that_is_not_one() {
        for body in [
            Value::Null,
            json!("<html></html>"),
            json!({}),
            json!({ "error": "nope" }),
            json!({ "me": {} }),
        ] {
            let error = Bundle::decode(body).expect_err("not a bundle");
            assert!(matches!(error, ApiError::Decode(_)), "{error:?}");
            // A bad body falls back for that launch only.
            assert!(!error.is_bootstrap_unsupported(), "{error:?}");
        }
    }

    #[test]
    fn bundle_should_leave_out_a_part_that_does_not_decode() {
        let mut body = bundle_body();
        body["me"] = json!("not a user");
        body["channelsByServer"][OTHER] = Value::Null;
        let bundle = Bundle::decode(body).expect("bundle");
        let asked: Vec<&ApiRequest> = bundle.requests().collect();
        assert!(!asked.contains(&&ApiRequest::Me));
        assert!(asked.contains(&&ApiRequest::Servers));
    }

    #[test]
    fn bootstrap_request_should_carry_the_last_server_and_channel() {
        let request = ApiRequest::Bootstrap {
            server: Some("srv 1".into()),
            channel: Some("chan_1".into()),
        };
        assert_eq!(
            request.path(),
            "/api/bootstrap?server=srv%201&channel=chan_1"
        );
        let bare = ApiRequest::Bootstrap {
            server: None,
            channel: None,
        };
        assert_eq!(bare.path(), "/api/bootstrap");
    }

    #[test]
    fn launch_should_ask_for_the_bundle_alone_then_read_nothing_else() {
        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, None);
        let first = first_calls(&fx);
        assert_eq!(
            first,
            vec![ApiRequest::Bootstrap {
                server: None,
                channel: None
            }]
        );
        // Only the announcement check (not a bundle read) follows.
        let asked = settle(&mut state, fx, &bundled);
        assert_eq!(asked.len(), 2, "{asked:#?}");
        assert_eq!(state.phase(), Phase::Ready);
        assert_eq!(state.servers().len(), 2);
    }

    #[test]
    fn cached_launch_should_name_the_last_server_and_channel() {
        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, Some(snapshot()));
        let first = first_calls(&fx);
        assert_eq!(
            first,
            vec![ApiRequest::Bootstrap {
                server: Some(SERVER.into()),
                channel: Some(TEXT.into()),
            }]
        );
        let asked = settle(&mut state, fx, &bundled);
        assert_eq!(asked.len(), 2, "{asked:#?}");
    }

    #[test]
    fn a_missing_bundle_should_fall_back_to_the_individual_reads() {
        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, None);
        let asked = settle(&mut state, fx, &missing);
        assert!(matches!(asked[0], ApiRequest::Bootstrap { .. }));
        for read in [
            ApiRequest::Me,
            ApiRequest::Servers,
            ApiRequest::ReadStates,
            ApiRequest::Notifications,
            ApiRequest::Dms,
            ApiRequest::Friends(FriendsRequest::List),
            ApiRequest::Notify(NotifyRequest::List),
            ApiRequest::Channels {
                server_id: SERVER.into(),
            },
            ApiRequest::Channels {
                server_id: OTHER.into(),
            },
            ApiRequest::Members {
                server_id: SERVER.into(),
            },
            messages(TEXT),
        ] {
            assert!(asked.contains(&read), "{read:?} in {asked:#?}");
        }
        assert_eq!(state.phase(), Phase::Ready);

        // Whatever the reason, the same state as a launch that never asked.
        let mut plain = State::new(BASE);
        let fx = launch(&mut plain, None);
        settle(&mut plain, fx, &fan_out);
        same_state(state, plain);
    }

    #[test]
    fn a_bundle_that_failed_should_not_hold_back_the_launch() {
        for error in [
            ApiError::Network("dns error".into()),
            ApiError::Http {
                status: 500,
                message: "request failed".into(),
            },
            ApiError::Decode("bootstrap: not a JSON object".into()),
        ] {
            let mut state = State::new(BASE).with_bootstrap(true);
            let fx = launch(&mut state, None);
            let serve = |request: &ApiRequest| match request {
                ApiRequest::Bootstrap { .. } => Err(error.clone()),
                other => fan_out(other),
            };
            settle(&mut state, fx, &serve);
            assert_eq!(state.phase(), Phase::Ready, "{error:?}");
            assert_eq!(state.servers().len(), 2);
        }
    }

    #[test]
    fn the_bundle_should_leave_the_same_state_as_the_individual_reads() {
        let mut plain = State::new(BASE);
        let fx = launch(&mut plain, None);
        let fanned = settle(&mut plain, fx, &fan_out);

        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, None);
        let bundled_asks = settle(&mut state, fx, &bundled);

        same_state(state, plain);
        // About a dozen reads for two servers, against the bundle's one (and
        // the announcement check, which is no bundle read).
        assert_eq!(bundled_asks.len(), 2);
        assert!(fanned.len() >= 10, "{fanned:#?}");
        eprintln!(
            "boot requests: fan-out {} bundle {}",
            fanned.len(),
            bundled_asks.len()
        );
    }

    #[test]
    fn the_bundle_should_leave_the_same_state_on_a_cached_launch() {
        let mut plain = State::new(BASE);
        let fx = launch(&mut plain, Some(snapshot()));
        settle(&mut plain, fx, &fan_out);

        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, Some(snapshot()));
        settle(&mut state, fx, &bundled);

        same_state(state, plain);
    }

    #[test]
    fn a_later_read_should_ask_the_server_not_the_spent_bundle() {
        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, None);
        settle(&mut state, fx, &bundled);

        let fx = reduce(&mut state, Input::User(Command::SelectServer(OTHER.into())));
        let asked: Vec<ApiRequest> = calls(&fx).into_iter().map(|(_, r)| r).collect();
        assert!(
            asked.contains(&ApiRequest::Channels {
                server_id: OTHER.into()
            }),
            "{asked:#?}"
        );
    }

    #[test]
    fn sign_out_should_forget_a_bundle_in_flight() {
        let mut state = State::new(BASE).with_bootstrap(true);
        let fx = launch(&mut state, None);
        let (id, _) = calls(&fx).remove(0);
        reduce(&mut state, Input::User(Command::SignOut));
        let fx = reduce(
            &mut state,
            Input::Http {
                id,
                result: Ok(ApiResponse::Bootstrap(Box::new(
                    Bundle::decode(bundle_body()).expect("bundle"),
                ))),
            },
        );
        assert!(calls(&fx).is_empty(), "{fx:#?}");
        assert!(state.servers().is_empty());
    }
}
