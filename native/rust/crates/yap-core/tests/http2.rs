//! The client's own HTTP stack negotiates HTTP/2 with the live site. Needs
//! the network, so it only runs when asked for:
//! `cargo test -p yap-core --test http2 -- --ignored`.

use reqwest::Version;

#[tokio::test]
#[ignore = "needs the network: asks https://yap.115jon.com/"]
async fn the_api_client_should_speak_http2_to_yap() {
    let client = yap_core::api::http_client().expect("client");
    let response = client
        .get("https://yap.115jon.com/")
        .send()
        .await
        .expect("reach yap.115jon.com");
    assert_eq!(response.version(), Version::HTTP_2);

    // The second request rides the same connection, still h2.
    let again = client
        .get("https://yap.115jon.com/")
        .send()
        .await
        .expect("reach yap.115jon.com again");
    assert_eq!(again.version(), Version::HTTP_2);
}
