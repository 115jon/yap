//! Our own offers after the server's offers of a call where a second share
//! came and went unwatched. No server and no media: the far end's SDP is
//! written here, with the header extension ids a real call negotiated and
//! made-up credentials. The last tests are about calls where our own share is
//! the first video we send.

use std::collections::BTreeMap;

use super::*;

const TWCC: &str = "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";
const MID: &str = "urn:ietf:params:rtp-hdrext:sdes:mid";
const RID: &str = "urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id";
const REPAIRED_RID: &str = "urn:ietf:params:rtp-hdrext:sdes:repaired-rtp-stream-id";

/// The far end's transport lines, but for the DTLS role.
const TRANSPORT: &str = "a=ice-ufrag:test\r\n\
     a=ice-pwd:testtesttesttesttesttest\r\n\
     a=fingerprint:sha-256 00:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:\
10:11:12:13:14:15:16:17:18:19:1A:1B:1C:1D:1E:1F\r\n";

/// One m-section as the far end sees it: `stream` names what it sends.
#[derive(Clone, Copy)]
struct Section {
    video: bool,
    stream: Option<&'static str>,
}

/// Receives what we push.
const MIC: Section = Section {
    video: false,
    stream: None,
};

const fn audio(stream: &'static str) -> Section {
    Section {
        video: false,
        stream: Some(stream),
    }
}

const fn video(stream: &'static str) -> Section {
    Section {
        video: true,
        stream: Some(stream),
    }
}

fn source_lines(mid: usize, stream: &str) -> String {
    format!(
        "a=msid:{stream} {stream}\r\na=ssrc:{} cname:far\r\n",
        1000 + mid
    )
}

/// An offer for `sections`, mids in order. A video section carries the ids
/// the server gave: 1 rid, 2 repaired rid, 3 transport-cc, 4 mid; an audio
/// one only transport-cc.
fn server_offer(version: usize, sections: &[(usize, Section)]) -> String {
    let mids: Vec<String> = sections.iter().map(|(mid, _)| mid.to_string()).collect();
    let mut sdp = format!(
        "v=0\r\no=- 1 {version} IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n\
         a=group:BUNDLE {}\r\na=msid-semantic: WMS *\r\n",
        mids.join(" ")
    );
    for &(mid, section) in sections {
        let media = if section.video {
            "m=video 9 UDP/TLS/RTP/SAVPF 96 97 116"
        } else {
            "m=audio 9 UDP/TLS/RTP/SAVPF 111"
        };
        sdp += &format!(
            "{media}\r\nc=IN IP4 0.0.0.0\r\n{TRANSPORT}a=setup:actpass\r\na=mid:{mid}\r\n"
        );
        if section.video {
            sdp += &format!(
                "a=extmap:1 {RID}\r\na=extmap:2 {REPAIRED_RID}\r\n\
                 a=extmap:3 {TWCC}\r\na=extmap:4 {MID}\r\n"
            );
        } else {
            sdp += &format!("a=extmap:3 {TWCC}\r\n");
        }
        sdp += if section.stream.is_some() {
            "a=sendonly\r\n"
        } else {
            "a=recvonly\r\n"
        };
        sdp += "a=rtcp-mux\r\n";
        if section.video {
            sdp += "a=rtcp-rsize\r\n\
                    a=rtpmap:96 VP8/90000\r\n\
                    a=rtcp-fb:96 transport-cc\r\n\
                    a=rtcp-fb:96 nack\r\n\
                    a=rtcp-fb:96 nack pli\r\n\
                    a=rtpmap:97 rtx/90000\r\n\
                    a=fmtp:97 apt=96\r\n\
                    a=rtpmap:116 H265/90000\r\n\
                    a=rtcp-fb:116 transport-cc\r\n";
        } else {
            sdp += "a=rtpmap:111 opus/48000/2\r\na=rtcp-fb:111 transport-cc\r\n";
        }
        if let Some(stream) = section.stream {
            sdp += &source_lines(mid, stream);
        }
    }
    sdp
}

/// An SDP's session lines and its m-sections.
fn split(sdp: &str) -> (Vec<&str>, Vec<Vec<&str>>) {
    let mut session = Vec::new();
    let mut media: Vec<Vec<&str>> = Vec::new();
    for line in sdp.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.starts_with("m=") {
            media.push(vec![line]);
        } else if let Some(section) = media.last_mut() {
            section.push(line);
        } else {
            session.push(line);
        }
    }
    (session, media)
}

/// The far end's answer to our offer: our codecs and ids, keeping only the
/// header extensions it takes.
fn server_answer(offer: &str, sections: &[Section]) -> String {
    let (session, media) = split(offer);
    let mut sdp: String = session
        .iter()
        .filter(|l| !l.starts_with("a=extmap-allow-mixed"))
        .map(|l| format!("{l}\r\n"))
        .collect();
    for lines in &media {
        let is_video = lines[0].starts_with("m=video");
        let taken: &[&str] = if is_video {
            &[RID, REPAIRED_RID, TWCC, MID]
        } else {
            &[TWCC]
        };
        sdp += &format!(
            "{}\r\nc=IN IP4 0.0.0.0\r\n{TRANSPORT}a=setup:passive\r\n",
            lines[0]
        );
        let mut sends = false;
        for line in &lines[1..] {
            let kept = [
                "a=mid:",
                "a=rtpmap:",
                "a=fmtp:",
                "a=rtcp-fb:",
                "a=rtcp-mux",
                "a=rtcp-rsize",
            ]
            .iter()
            .any(|p| line.starts_with(p))
                || (line.starts_with("a=extmap:") && taken.iter().any(|uri| line.ends_with(uri)));
            if kept {
                sdp += &format!("{line}\r\n");
            }
            match *line {
                "a=sendonly" => sdp += "a=recvonly\r\n",
                "a=recvonly" => {
                    sends = true;
                    sdp += "a=sendonly\r\n";
                }
                "a=sendrecv" => sdp += "a=sendrecv\r\n",
                "a=inactive" => sdp += "a=inactive\r\n",
                _ => {}
            }
        }
        let mid = mid_of(&lines[1..]);
        if let (true, Some(stream)) = (sends, sections.get(mid).and_then(|s| s.stream)) {
            sdp += &source_lines(mid, stream);
        }
    }
    sdp
}

/// The mid a section of ours or of an earlier offer's has.
fn mid_of(lines: &[&str]) -> usize {
    lines
        .iter()
        .find_map(|l| l.strip_prefix("a=mid:"))
        .and_then(|mid| mid.parse().ok())
        .expect("a numbered mid")
}

/// The server offers `sections`; we answer. Returns the mid each got.
async fn pulls(session: &LibwebrtcSession, version: usize, sections: &[Section]) -> Vec<usize> {
    // The far end keeps our m-line order: what we added has a section of its
    // own, and a section we reused is gone, so its pull takes a new one.
    let local = session
        .pc
        .current_local_description()
        .map(|d| d.to_string())
        .unwrap_or_default();
    let mut offered: Vec<(usize, Section)> = Vec::new();
    for lines in &split(&local).1 {
        let video = lines[0].starts_with("m=video");
        let mid = mid_of(lines);
        let section = sections
            .get(mid)
            .filter(|s| s.video == video)
            .copied()
            .unwrap_or(Section {
                video,
                stream: None,
            });
        offered.push((mid, section));
    }
    let mut mids = Vec::new();
    for (wanted, &section) in sections.iter().enumerate() {
        let found = offered
            .iter()
            .find(|(mid, s)| *mid == wanted && s.video == section.video);
        if found.is_some() {
            mids.push(wanted);
        } else {
            let taken = offered.iter().any(|(mid, _)| *mid == wanted);
            let next = offered.iter().map(|(mid, _)| mid + 1).max().unwrap_or(0);
            let mid = if taken || wanted < next { next } else { wanted };
            offered.push((mid, section));
            mids.push(mid);
        }
    }
    let offer = server_offer(version, &offered);
    session
        .answer_offer(&offer)
        .await
        .unwrap_or_else(|e| panic!("answer to server offer {version}: {e}"));
    mids
}

/// We close `mid`: our offer, the server's answer.
async fn closes(
    session: &LibwebrtcSession,
    mids: &[&str],
    sections: &[Section],
) -> Result<(), MediaError> {
    let owned: Vec<String> = mids.iter().map(|m| (*m).to_owned()).collect();
    let offer = session.close_mids(&owned).await?;
    let answer = server_answer(&offer, sections);
    session.apply_answer(&answer, "close answer").await
}

/// The second share is over, neither its video nor anything after it pulled.
const AFTER: [Section; 4] = [MIC, audio("peer"), audio("share-2"), video("screen-1")];

/// A call up to the point where the camera was pressed.
async fn call_after_two_shares() -> LibwebrtcSession {
    let f = factory();
    let mic = NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 1, 0);
    let (session, _) =
        LibwebrtcEngine::connect(&f, &[], Some(f.create_audio_track("mic", mic)), false)
            .expect("session");

    let pushed = session.publish_mic("me").await.expect("mic offer");
    let answer = server_answer(&pushed.sdp, &[MIC]);
    session
        .apply_answer(&answer, "push answer")
        .await
        .expect("answer to the mic");

    let first = [MIC, audio("peer"), audio("share-1"), video("screen-1")];
    pulls(&session, 2, &first[..2]).await;
    // Share 1, watched.
    pulls(&session, 3, &first[..3]).await;
    pulls(&session, 4, &first).await;
    // It ends: its audio goes at once, its video is kept.
    closes(&session, &["2"], &first)
        .await
        .expect("share 1 ends");
    // Share 2, not watched: only its audio is pulled, in the free slot.
    pulls(&session, 6, &AFTER).await;
    // The kept video is released, then share 2 ends.
    closes(&session, &["3"], &AFTER).await.expect("release");
    closes(&session, &["2"], &AFTER)
        .await
        .expect("share 2 ends");
    session
}

/// Every offer of our own must still apply.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn our_offers_after_an_unwatched_share_should_apply() {
    let mut results = Vec::new();

    let session = call_after_two_shares().await;
    let camera = match session.publish_camera("me").await {
        Ok(offer) => {
            let answer = server_answer(&offer.sdp, &AFTER);
            let applied = session.apply_answer(&answer, "push answer").await;
            // What stands is what was sent.
            let local = session.pc.current_local_description();
            let local = local.map(|d| d.to_string()).unwrap_or_default();
            assert_eq!(extension_lines(&local), extension_lines(&offer.sdp));
            applied
        }
        Err(error) => Err(error),
    };
    results.push(("camera", camera));
    // In the call, the next close failed too: the server had offered again in
    // between.
    let next = [MIC, audio("peer"), audio("share-3"), video("screen-1")];
    let mids = pulls(&session, 9, &next).await;
    let share_audio = mids[2].to_string();
    let closed = closes(&session, &[share_audio.as_str()], &next).await;
    results.push(("close after the camera", closed));
    session.close();

    let session = call_after_two_shares().await;
    let encoding = ShareEncoding {
        max_bitrate: 4_000_000,
        max_framerate: 30.0,
        detail: true,
    };
    let screen = session.publish_screen("me", &encoding).await;
    results.push(("screen share", screen.map(drop)));
    session.close();

    let session = call_after_two_shares().await;
    let republished = session.republish_mic("me").await;
    results.push(("new microphone", republished.map(drop)));
    session.close();

    let session = call_after_two_shares().await;
    pulls(&session, 9, &AFTER).await;
    let closed = closes(&session, &["3"], &AFTER).await;
    results.push(("closing a video", closed));
    session.close();

    let failed: Vec<String> = results
        .iter()
        .filter_map(|(what, result)| result.as_ref().err().map(|e| format!("{what}: {e}")))
        .collect();
    assert!(failed.is_empty(), "own offers that failed: {failed:#?}");
}

/// A call with our mic pushed and answered.
async fn call_with_the_mic() -> LibwebrtcSession {
    let f = factory();
    let mic = NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 1, 0);
    let (session, _) =
        LibwebrtcEngine::connect(&f, &[], Some(f.create_audio_track("mic", mic)), false)
            .expect("session");
    let pushed = session.publish_mic("me").await.expect("mic offer");
    let answer = server_answer(&pushed.sdp, &[MIC]);
    session
        .apply_answer(&answer, "push answer")
        .await
        .expect("answer to the mic");
    session
}

/// A call with a peer heard and no video.
const PEER: [Section; 2] = [MIC, audio("peer")];

/// That peer sharing: the share's audio (mid 2) and video (mid 3).
const WATCHED: [Section; 4] = [MIC, audio("peer"), audio("share-1"), video("screen-1")];

/// A call with one share watched: mic pushed, a peer, the share.
async fn call_with_a_watched_share() -> LibwebrtcSession {
    let session = call_with_the_mic().await;
    pulls(&session, 2, &PEER).await;
    pulls(&session, 3, &WATCHED).await;
    session
}

/// Pressing the camera: our offer applies, and the far end's answer to it.
async fn starts_camera(session: &LibwebrtcSession, what: &str, sections: &[Section]) -> LocalOffer {
    let camera = session
        .publish_camera("me")
        .await
        .unwrap_or_else(|e| panic!("camera, {what}: {e}"));
    session
        .apply_answer(&server_answer(&camera.sdp, sections), "push answer")
        .await
        .unwrap_or_else(|e| panic!("camera answer, {what}: {e}"));
    camera
}

/// A watched video closed, alone (a camera tile nobody showed for 15 s) or
/// with its share's audio, in any order.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_camera_starts_after_any_close_order() {
    let first = [MIC, audio("peer"), audio("share-1"), video("screen-1")];
    let orders: [(&str, &[&[&str]]); 6] = [
        ("audio then video", &[&["2"], &["3"]]),
        ("video then audio", &[&["3"], &["2"]]),
        ("both at once", &[&["2", "3"]]),
        ("video only", &[&["3"]]),
        ("video then another close", &[&["3"], &["1"]]),
        ("audio only", &[&["2"]]),
    ];
    for (name, order) in orders {
        let session = call_with_a_watched_share().await;
        for mids in order {
            closes(&session, mids, &first).await.expect("close");
        }
        starts_camera(&session, name, &first).await;
        session.close();
    }
}

/// The other order: our camera is up with libwebrtc's own numbers before the
/// far end numbers its first video.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_far_video_after_our_camera_changes_nothing() {
    let f = factory();
    let mic = NativeAudioSource::new(AudioSourceOptions::default(), 48_000, 1, 0);
    let (session, _) =
        LibwebrtcEngine::connect(&f, &[], Some(f.create_audio_track("mic", mic)), false)
            .expect("session");
    let pushed = session.publish_mic("me").await.expect("mic offer");
    session
        .apply_answer(&server_answer(&pushed.sdp, &[MIC]), "push answer")
        .await
        .expect("answer to the mic");
    pulls(&session, 2, &[MIC, audio("peer")]).await;
    let camera = starts_camera(&session, "first", &[MIC, audio("peer")]).await;
    assert_eq!(super::offer_ids::unclash(&camera.sdp), None);

    let share = [MIC, audio("peer"), audio("share-1"), video("screen-1")];
    let mids = pulls(&session, 3, &share).await;
    closes(&session, &[mids[3].to_string().as_str()], &share)
        .await
        .expect("our offer after the far video");
    pulls(&session, 4, &share).await;
    starts_camera(&session, "again", &share).await;
    session.close();
}

/// After a settled offer the far end puts a new video in the closed m-line,
/// with its own numbers, and both sides go on offering.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_far_end_may_take_a_closed_section_again() {
    let session = call_after_two_shares().await;
    let camera = starts_camera(&session, "first", &AFTER).await;

    let local = session.pc.current_local_description();
    let local = local.map(|d| d.to_string()).unwrap_or_default();
    let media = split(&local).1;
    let mut next = media.iter().map(|l| mid_of(l) + 1).max().unwrap_or(0);
    let mut recycled = 0;
    let offered: Vec<(usize, Section)> = media
        .iter()
        .map(|lines| {
            let closed = lines[0].split_whitespace().nth(1) == Some("0");
            let is_video = lines[0].starts_with("m=video");
            let mid = mid_of(lines);
            if closed && is_video {
                recycled += 1;
                next += 1;
                return (next - 1, video("screen-2"));
            }
            let ours = Section {
                video: is_video,
                stream: None,
            };
            let theirs = AFTER.get(mid).filter(|s| s.video == is_video);
            (mid, theirs.copied().unwrap_or(ours))
        })
        .collect();
    assert_eq!(recycled, 1, "one closed video section to take");
    session
        .answer_offer(&server_offer(20, &offered))
        .await
        .expect("the far end's offer");
    let close = session.close_mids(&[camera.mid]).await.expect("our offer");
    let sections: Vec<Section> = AFTER.to_vec();
    session
        .apply_answer(&server_answer(&close, &sections), "close answer")
        .await
        .expect("answer to our offer");
    session
        .answer_offer(&server_offer(21, &offered))
        .await
        .expect("the far end's next offer");
    session.publish_camera("me").await.expect("camera again");
    session.close();
}

/// A codec written two ways under one payload type (a default fmtp value
/// spelled in one section, left out in another) is only logged by libwebrtc:
/// once the extension ids are settled the offer applies, with both as written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_extension_clash_refuses_the_offer() {
    let session = call_after_two_shares().await;
    for _ in 0..2 {
        session
            .pc
            .add_transceiver_for_media(
                MediaType::Video,
                RtpTransceiverInit {
                    direction: RtpTransceiverDirection::SendOnly,
                    stream_ids: vec!["me".into()],
                    send_encodings: vec![],
                },
            )
            .expect("transceiver");
    }
    let offer = session.pc.create_offer(OfferOptions::default()).await;
    let offer = offer.expect("offer").to_string();

    // Both spellings, in the two sections we only send in.
    let (head, media) = split(&offer);
    let free = (96..128)
        .rev()
        .find(|pt| !offer.contains(&format!("a=rtpmap:{pt} ")))
        .expect("a free payload type");
    let mut spellings = [format!("a=fmtp:{free} level-id=93"), String::new()].into_iter();
    let mut sdp: String = head.iter().map(|l| format!("{l}\r\n")).collect();
    for lines in &media {
        let ours = lines[0].starts_with("m=video")
            && lines[0].split_whitespace().nth(1) != Some("0")
            && lines.contains(&"a=sendonly");
        let fmtp = if ours { spellings.next() } else { None };
        sdp += lines[0];
        if fmtp.is_some() {
            sdp += &format!(" {free}");
        }
        sdp += "\r\n";
        for line in &lines[1..] {
            sdp += &format!("{line}\r\n");
        }
        if let Some(fmtp) = fmtp {
            sdp += &format!("a=rtpmap:{free} H265/90000\r\n");
            if !fmtp.is_empty() {
                sdp += &format!("{fmtp}\r\n");
            }
        }
    }
    assert_eq!(spellings.next(), None, "two sections to write in");

    let set = |sdp: &str| {
        let offer = SessionDescription::parse(sdp, SdpType::Offer).expect("parses");
        session.pc.set_local_description(offer)
    };
    let refused = set(&sdp).await.expect_err("the ids still clash");
    assert!(format!("{refused:?}").contains("extension"), "{refused:?}");
    let settled = super::offer_ids::unclash(&sdp).expect("a clash to settle");
    assert!(settled.contains(&format!("a=fmtp:{free} level-id=93\r\n")));
    set(&settled).await.expect("both spellings stand");
    session.close();
}

fn extension_lines(sdp: &str) -> Vec<&str> {
    sdp.lines().filter(|l| l.starts_with("a=extmap:")).collect()
}

/// Before any video section is closed, libwebrtc's offers go out as they are.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offers_that_work_today_are_left_alone() {
    let session = call_with_a_watched_share().await;
    for kind in [MediaType::Video, MediaType::Audio] {
        session
            .pc
            .add_transceiver_for_media(
                kind,
                RtpTransceiverInit {
                    direction: RtpTransceiverDirection::SendOnly,
                    stream_ids: vec!["me".into()],
                    send_encodings: vec![],
                },
            )
            .expect("transceiver");
        let offer = session.pc.create_offer(OfferOptions::default()).await;
        let offer = offer.expect("offer").to_string();
        assert_eq!(super::offer_ids::unclash(&offer), None);
    }
    session.close();
}

/// Ten shares come and go, our camera on and off between them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_call_keeps_taking_our_offers() {
    let session = call_after_two_shares().await;
    let share = [MIC, audio("peer"), audio("share"), video("screen-1")];
    for round in 0..10 {
        let mids = pulls(&session, 10 + 2 * round, &share).await;
        let camera = session
            .publish_camera("me")
            .await
            .unwrap_or_else(|e| panic!("camera, round {round}: {e}"));
        let answer = server_answer(&camera.sdp, &share);
        session
            .apply_answer(&answer, "push answer")
            .await
            .unwrap_or_else(|e| panic!("camera answer, round {round}: {e}"));
        pulls(&session, 11 + 2 * round, &share).await;
        for mid in [mids[3].to_string(), mids[2].to_string(), camera.mid] {
            closes(&session, &[mid.as_str()], &share)
                .await
                .unwrap_or_else(|e| panic!("close of {mid}, round {round}: {e}"));
        }
    }
    session.close();
}

/// A call nothing was closed in: no video yet, or a share still watched.
async fn untouched_call(watched: bool) -> (LibwebrtcSession, &'static [Section]) {
    if watched {
        return (call_with_a_watched_share().await, &WATCHED);
    }
    let session = call_with_the_mic().await;
    pulls(&session, 2, &PEER).await;
    (session, &PEER)
}

/// A call where `mids` of a watched share were closed again.
async fn call_after_closing(mids: &[&str]) -> LibwebrtcSession {
    let session = call_with_a_watched_share().await;
    closes(&session, mids, &WATCHED).await.expect("close");
    session
}

/// The share's video closed, with its audio or alone.
const CLOSED: [(&str, &[&str]); 2] = [("share closed", &["2", "3"]), ("video closed", &["3"])];

fn local_description(session: &LibwebrtcSession) -> String {
    let local = session.pc.current_local_description();
    local.map(|d| d.to_string()).unwrap_or_default()
}

/// The live sections of the bundle by mid, each with its extensions as
/// (number, uri). Read here apart from the code under test.
fn bundled_extensions(sdp: &str) -> BTreeMap<&str, Vec<(&str, &str)>> {
    let (session, media) = split(sdp);
    let bundled: Vec<&str> = session
        .iter()
        .find_map(|l| l.strip_prefix("a=group:BUNDLE "))
        .expect("a bundle")
        .split_whitespace()
        .collect();
    media
        .iter()
        .filter(|lines| lines[0].split_whitespace().nth(1) != Some("0"))
        .filter_map(|lines| {
            let mid = lines.iter().find_map(|l| l.strip_prefix("a=mid:"))?;
            let extensions: Vec<_> = lines
                .iter()
                .filter_map(|l| {
                    let mut words = l.strip_prefix("a=extmap:")?.split_whitespace();
                    Some((words.next()?.split('/').next()?, words.next()?))
                })
                .collect();
            bundled.contains(&mid).then_some((mid, extensions))
        })
        .collect()
}

/// `offer`, made after `before`, adds a send in `mid`: each number means one
/// thing in the bundle, no section lost a mid, stream id or transport-cc
/// extension, and a new video has those it is sent with.
fn assert_sound(before: &str, offer: &str, mid: &str, is_video: bool, what: &str) {
    let after = bundled_extensions(offer);
    let mut meanings = BTreeMap::new();
    for &(number, uri) in after.values().flatten() {
        let first = *meanings.entry(number).or_insert(uri);
        assert_eq!(first, uri, "{what}: two meanings for number {number}");
    }
    let has = |mid: &str, uri: &str| {
        let extensions = after.get(mid);
        extensions.is_some_and(|all| all.iter().any(|(_, u)| *u == uri))
    };
    for (old, extensions) in bundled_extensions(before) {
        for (_, uri) in extensions {
            if [MID, RID, REPAIRED_RID, TWCC].contains(&uri) {
                assert!(has(old, uri), "{what}: mid {old} lost {uri}");
            }
        }
    }
    // What a new audio section carries depends on the call:
    // `assert_like_the_mic`.
    let needed: &[&str] = if is_video {
        &[MID, RID, REPAIRED_RID, TWCC]
    } else {
        &[]
    };
    for &uri in needed {
        assert!(has(mid, uri), "{what}: the new mid {mid} is without {uri}");
    }
}

/// The extensions the last answer kept for the mic (mid 0), in order.
fn mic_taken(session: &LibwebrtcSession) -> Vec<String> {
    let local = local_description(session);
    let remote = session.pc.current_remote_description();
    let remote = remote.map(|d| d.to_string()).unwrap_or_default();
    let theirs = bundled_extensions(&remote);
    let mut taken: Vec<String> = bundled_extensions(&local)["0"]
        .iter()
        .filter(|(_, uri)| theirs["0"].iter().any(|(_, u)| u == uri))
        .map(|&(_, uri)| uri.to_owned())
        .collect();
    taken.sort_unstable();
    taken
}

/// libwebrtc starts a further audio send from what the answer kept for the
/// mic, so there is no MID where the mic's had none. Its packets are then told
/// apart by the source the section names.
fn assert_like_the_mic(offer: &str, mid: &str, mic: &[String], what: &str) {
    let bundle = bundled_extensions(offer);
    let own = bundle
        .get(mid)
        .unwrap_or_else(|| panic!("{what}: mid {mid} is not in the bundle"));
    let mut uris: Vec<&str> = own.iter().map(|&(_, uri)| uri).collect();
    uris.sort_unstable();
    assert_eq!(uris, mic, "{what}: mid {mid} is not written like the mic");
    let (_, media) = split(offer);
    let this = format!("a=mid:{mid}");
    let named = media.iter().any(|lines| {
        lines.iter().any(|l| *l == this) && lines.iter().any(|l| l.starts_with("a=ssrc:"))
    });
    assert!(named, "{what}: mid {mid} names no source");
}

/// One offer of our own as the app makes it: set, sound, and the far end's
/// answer applied.
async fn goes_through(
    session: &LibwebrtcSession,
    publish: impl std::future::Future<Output = Result<LocalOffer, MediaError>>,
    is_video: bool,
    sections: &[Section],
    what: &str,
) {
    let before = local_description(session);
    let mic = mic_taken(session);
    let offer = publish.await.unwrap_or_else(|e| panic!("{what}: {e}"));
    assert_sound(&before, &offer.sdp, &offer.mid, is_video, what);
    if !is_video {
        assert_like_the_mic(&offer.sdp, &offer.mid, &mic, what);
    }
    session
        .apply_answer(&server_answer(&offer.sdp, sections), "push answer")
        .await
        .unwrap_or_else(|e| panic!("answer, {what}: {e}"));
}

/// Our share as the app pushes it: the video, then its audio.
async fn shares_our_screen(session: &LibwebrtcSession, sections: &[Section], what: &str) {
    let encoding = ShareEncoding {
        max_bitrate: 4_000_000,
        max_framerate: 30.0,
        detail: true,
    };
    let screen = session.publish_screen("me", &encoding);
    goes_through(session, screen, true, sections, what).await;
    let sound = session.publish_screen_audio("me");
    goes_through(session, sound, false, sections, what).await;
}

/// Whether libwebrtc takes its own offer for one more video, as written,
/// before the rewrite. It may only refuse for the extension numbers, exactly
/// when the rewrite has something to leave out. Changes the session.
async fn taken_as_written(session: &LibwebrtcSession) -> bool {
    let transceiver = session
        .pc
        .add_transceiver_for_media(
            MediaType::Video,
            RtpTransceiverInit {
                direction: RtpTransceiverDirection::SendOnly,
                stream_ids: vec!["me".into()],
                send_encodings: vec![],
            },
        )
        .expect("transceiver");
    transceiver
        .set_codec_preferences(vp8_first())
        .expect("codec preferences");
    let offer = session.pc.create_offer(OfferOptions::default()).await;
    let offer = offer.expect("offer");
    let clashes = super::offer_ids::unclash(&offer.to_string()).is_some();
    let set = session.pc.set_local_description(offer).await;
    if let Err(refused) = &set {
        assert!(format!("{refused:?}").contains("extension"), "{refused:?}");
    }
    assert_eq!(set.is_err(), clashes, "refused only for a clash");
    set.is_ok()
}

/// Nothing was closed, so nothing clashes: libwebrtc takes these offers as it
/// writes them. This order says nothing about the rewrite; it holds that the
/// rewrite leaves a working share alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn our_share_starts_as_our_first_video() {
    for watched in [false, true] {
        let what = format!("first share, watched {watched}");
        let (session, _) = untouched_call(watched).await;
        assert!(taken_as_written(&session).await, "{what}");
        session.close();

        let (session, sections) = untouched_call(watched).await;
        shares_our_screen(&session, sections, &what).await;
        session.close();
    }
}

/// After a watched video closed, the offer for our share is refused as
/// libwebrtc writes it and goes through as we send it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn our_share_starts_after_a_watched_video_closed() {
    for (what, mids) in CLOSED {
        let session = call_after_closing(mids).await;
        assert!(!taken_as_written(&session).await, "{what}: no clash");
        session.close();

        let session = call_after_closing(mids).await;
        shares_our_screen(&session, &WATCHED, what).await;
        session.close();
    }
}

/// The camera on, with our share already up, then off and on again. Off only
/// parks the send; on again resumes it with no offer, or, once it has gone
/// stale, pushes afresh, which is the offer made here.
async fn camera_on_off_on(session: &LibwebrtcSession, sections: &[Section], what: &str) {
    let camera = session.publish_camera("me");
    goes_through(session, camera, true, sections, what).await;
    session.set_camera_live(false);
    let again = session.publish_camera("me");
    goes_through(session, again, true, sections, what).await;
}

/// With nothing closed libwebrtc takes the camera offer as written, so that
/// half says nothing about the rewrite. After a closed video our share's offer
/// was already rewritten; whether the camera's would clash again is printed
/// rather than assumed, and it must go through either way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn our_camera_starts_after_our_share_then_off_and_on() {
    for watched in [false, true] {
        let what = format!("camera after share, watched {watched}");
        let (session, sections) = untouched_call(watched).await;
        shares_our_screen(&session, sections, &what).await;
        assert!(taken_as_written(&session).await, "{what}");
        session.close();

        let (session, sections) = untouched_call(watched).await;
        shares_our_screen(&session, sections, &what).await;
        camera_on_off_on(&session, sections, &what).await;
        session.close();
    }
    for (name, mids) in CLOSED {
        let what = format!("camera after share, {name}");
        let session = call_after_closing(mids).await;
        shares_our_screen(&session, &WATCHED, &what).await;
        let taken = taken_as_written(&session).await;
        session.close();
        // Written past libtest's capture, so that a passing run shows it.
        let _ = std::io::Write::write_fmt(
            &mut std::io::stderr(),
            format_args!("offer_replay: {what}: taken as written: {taken}\n"),
        );

        let session = call_after_closing(mids).await;
        shares_our_screen(&session, &WATCHED, &what).await;
        camera_on_off_on(&session, &WATCHED, &what).await;
        session.close();
    }
}

/// `offer` with H264, VP9, H265 and AV1, each with its RTX, written after VP8
/// into the video sections we send in, as a device with more encoders offers
/// them. The test's libwebrtc cannot be made to list them itself.
fn with_more_codecs(offer: &str) -> String {
    let codecs = [
        (
            "H264",
            "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        ),
        ("VP9", "profile-id=0"),
        ("H265", "level-id=93"),
        ("AV1", "level-idx=5;profile=0;tier=0"),
    ];
    let mut free = (96..128)
        .chain(35..64)
        .filter(|pt| !offer.contains(&format!("a=rtpmap:{pt} ")));
    let mut types = String::new();
    let mut lines_added = String::new();
    for (name, fmtp) in codecs {
        let pt = free.next().expect("a free payload type");
        let rtx = free.next().expect("a free payload type");
        types += &format!(" {pt} {rtx}");
        lines_added += &format!(
            "a=rtpmap:{pt} {name}/90000\r\n\
             a=rtcp-fb:{pt} transport-cc\r\n\
             a=rtcp-fb:{pt} nack\r\n\
             a=rtcp-fb:{pt} nack pli\r\n\
             a=fmtp:{pt} {fmtp}\r\n\
             a=rtpmap:{rtx} rtx/90000\r\n\
             a=fmtp:{rtx} apt={pt}\r\n"
        );
    }
    let (head, media) = split(offer);
    let mut sdp: String = head.iter().map(|l| format!("{l}\r\n")).collect();
    let mut written = 0;
    for lines in &media {
        let ours = lines[0].starts_with("m=video")
            && lines[0].split_whitespace().nth(1) != Some("0")
            && lines.contains(&"a=sendonly");
        sdp += lines[0];
        if ours {
            sdp += &types;
        }
        sdp += "\r\n";
        for line in &lines[1..] {
            sdp += &format!("{line}\r\n");
        }
        if ours {
            sdp += &lines_added;
            written += 1;
        }
    }
    assert!(written > 0, "a video section to write in");
    sdp
}

/// The rewrite reads extension lines only, so a long codec list changes
/// neither the clash nor how it is settled.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_codec_list_is_settled_the_same_way() {
    let session = call_after_closing(&["2", "3"]).await;
    let before = local_description(&session);
    let transceiver = session
        .pc
        .add_transceiver_for_media(
            MediaType::Video,
            RtpTransceiverInit {
                direction: RtpTransceiverDirection::SendOnly,
                stream_ids: vec!["me".into()],
                send_encodings: vec![],
            },
        )
        .expect("transceiver");
    transceiver
        .set_codec_preferences(vp8_first())
        .expect("codec preferences");
    let offer = session.pc.create_offer(OfferOptions::default()).await;
    let sdp = with_more_codecs(&offer.expect("offer").to_string());

    let set = |sdp: &str| {
        let offer = SessionDescription::parse(sdp, SdpType::Offer).expect("parses");
        session.pc.set_local_description(offer)
    };
    let refused = set(&sdp).await.expect_err("the ids still clash");
    assert!(format!("{refused:?}").contains("extension"), "{refused:?}");
    let settled = super::offer_ids::unclash(&sdp).expect("a clash to settle");
    set(&settled).await.expect("the settled offer");
    let mid = transceiver.mid().expect("a mid");
    assert_sound(&before, &settled, &mid, true, "long codec list");
    session
        .apply_answer(&server_answer(&settled, &WATCHED), "push answer")
        .await
        .expect("answer to our offer");
    session.close();
}
