//! The client's own HTTP stack negotiates HTTP/2 with a server that offers
//! it. Needs the network and a URL, so it only runs when asked for:
//! `YAP_HTTP2_PROBE_URL=https://... cargo test -p yap-core --test http2 -- --ignored`.

use reqwest::Version;

#[tokio::test]
#[ignore = "needs the network and YAP_HTTP2_PROBE_URL"]
async fn the_api_client_should_speak_http2_to_a_server_that_offers_it() {
    let url = std::env::var("YAP_HTTP2_PROBE_URL").expect("set YAP_HTTP2_PROBE_URL");
    let client = yap_core::api::http_client().expect("client");
    let response = client.get(&url).send().await.expect("reach the server");
    assert_eq!(response.version(), Version::HTTP_2);

    // The second request rides the same connection, still h2.
    let again = client.get(&url).send().await.expect("reach it again");
    assert_eq!(again.version(), Version::HTTP_2);
}
