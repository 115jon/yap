//! Our own offers after the server's offers of a call where a second share
//! came and went unwatched. No server and no media: the far end's SDP is
//! written here, with the header extension ids a real call negotiated and
//! made-up credentials.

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

/// A call with one share watched: mic pushed, a peer, the share's audio
/// (mid 2) and video (mid 3).
async fn call_with_a_watched_share() -> LibwebrtcSession {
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
    pulls(&session, 3, &first).await;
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
