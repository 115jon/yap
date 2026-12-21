//! "Voice channel joins" (`voice_join_notify`) on users/me and in the
//! profile update the user's own sessions hear. Absent means on.

use serde_json::json;
use yap_protocol::payload::UserProfileUpdate;
use yap_protocol::rest::User;

fn user(extra: serde_json::Value) -> User {
    let mut body = json!({ "id": "u1", "username": "ann" });
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    serde_json::from_value(body).expect("a user decodes")
}

#[test]
fn users_me_should_decode_the_switch_when_present() {
    assert_eq!(user(json!({ "voice_join_notify": false })).voice_join_notify, Some(false));
    assert_eq!(user(json!({ "voice_join_notify": true })).voice_join_notify, Some(true));
}

#[test]
fn users_me_from_an_older_server_should_decode_and_read_as_on() {
    let me = user(json!({}));
    assert_eq!(me.voice_join_notify, None);
    // Absent means on, as the server's column default does.
    assert!(me.voice_join_notify.unwrap_or(true));
}

#[test]
fn a_profile_update_should_change_the_switch_only_when_it_carries_it() {
    let mut me = user(json!({ "voice_join_notify": true }));
    let carries: UserProfileUpdate =
        serde_json::from_value(json!({ "user_id": "u1", "voice_join_notify": false }))
            .expect("decodes");
    carries.apply(&mut me);
    assert_eq!(me.voice_join_notify, Some(false));

    let silent: UserProfileUpdate =
        serde_json::from_value(json!({ "user_id": "u1", "bio": "hi" })).expect("decodes");
    silent.apply(&mut me);
    assert_eq!(me.voice_join_notify, Some(false));
}
