//! One meaning per number in our own offers.
//!
//! In a BUNDLE group a header extension id must mean one thing. libwebrtc
//! reads the numbers in use from the sections still live: once a video section
//! the far end numbered is closed, a section we add gets the far end's numbers
//! and libwebrtc's own defaults side by side, and set_local_description refuses
//! the offer.

use std::collections::{BTreeMap, BTreeSet};

/// The far end's numbers for these stand; any other extension makes way.
const KEPT: [&str; 4] = [
    "urn:ietf:params:rtp-hdrext:sdes:mid",
    "urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id",
    "urn:ietf:params:rtp-hdrext:sdes:repaired-rtp-stream-id",
    "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
];

/// The lines of each bundled m-section, as indices into `lines`.
fn bundled_sections(lines: &[&str]) -> Vec<Vec<usize>> {
    let bundled: BTreeSet<&str> = lines
        .iter()
        .find_map(|line| line.trim_end().strip_prefix("a=group:BUNDLE "))
        .map(|mids| mids.split_whitespace().collect())
        .unwrap_or_default();
    let mut sections: Vec<Vec<usize>> = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        if line.starts_with("m=") {
            sections.push(Vec::new());
        }
        if let Some(section) = sections.last_mut() {
            section.push(index);
        }
    }
    sections.retain(|section| {
        section.iter().any(|&i| {
            let mid = lines[i].trim_end().strip_prefix("a=mid:");
            mid.is_some_and(|mid| bundled.contains(mid))
        })
    });
    sections
}

/// The extensions to leave out: each whose id already means another. `None` if
/// two of the kept ones share an id, which leaving out cannot settle.
fn clashing_extensions(lines: &[&str], sections: &[Vec<usize>]) -> Option<Vec<usize>> {
    let mut extensions: Vec<(usize, &str, &str)> = sections
        .iter()
        .flatten()
        .filter_map(|&i| {
            let rest = lines[i].trim_end().strip_prefix("a=extmap:")?;
            let mut words = rest.split_whitespace();
            let id = words.next()?.split('/').next()?;
            Some((i, id, words.next()?))
        })
        .collect();
    extensions.sort_by_key(|(_, _, uri)| !KEPT.contains(uri));
    let mut meaning = BTreeMap::new();
    let mut left_out = Vec::new();
    for (line, id, uri) in extensions {
        if *meaning.entry(id).or_insert(uri) == uri {
            continue;
        }
        if KEPT.contains(&uri) {
            eprintln!("[voice] offer left as it is: extension id {id} is used twice");
            return None;
        }
        left_out.push(line);
    }
    Some(left_out)
}

/// `sdp` with each extension id of its bundled sections meaning one thing, or `None`
/// to use it as it is.
pub(super) fn unclash(sdp: &str) -> Option<String> {
    let lines: Vec<&str> = sdp.split_inclusive('\n').collect();
    let sections = bundled_sections(&lines);
    let left_out = clashing_extensions(&lines, &sections)?;
    if left_out.is_empty() {
        return None;
    }
    if std::env::var_os("YAP_DEBUG_SDP").is_some() {
        for &i in &left_out {
            let mid = lines[..i]
                .iter()
                .rev()
                .find_map(|l| l.strip_prefix("a=mid:"))
                .map_or("?", str::trim_end);
            eprintln!("[voice] offer: mid {mid} without {}", lines[i].trim_end());
        }
    }
    let mut lines: Vec<String> = lines.into_iter().map(str::to_owned).collect();
    for i in left_out {
        lines[i].clear();
    }
    Some(lines.concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sdp(group: &str, sections: &[&[&str]]) -> String {
        let mut lines = vec!["v=0".to_owned(), format!("a=group:BUNDLE {group}")];
        for (mid, section) in sections.iter().enumerate() {
            lines.push("m=video 9 UDP/TLS/RTP/SAVPF 96".into());
            lines.push(format!("a=mid:{mid}"));
            lines.extend(section.iter().map(|l| (*l).to_owned()));
        }
        lines.iter().map(|l| format!("{l}\r\n")).collect()
    }

    const RRID: &str = "a=extmap:2 urn:ietf:params:rtp-hdrext:sdes:repaired-rtp-stream-id";
    const SEND_TIME: &str = "a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time";

    #[test]
    fn an_offer_without_a_clash_is_left_alone() {
        assert_eq!(unclash(&sdp("0 1", &[&[SEND_TIME], &[SEND_TIME]])), None);
        assert_eq!(unclash(&sdp("0", &[&[RRID], &[SEND_TIME]])), None);
    }

    #[test]
    fn the_extension_we_do_not_need_is_left_out() {
        let offer = sdp("0 1", &[&[SEND_TIME, "a=rtcp-mux"], &[RRID]]);
        let expected = offer.replace(&format!("{SEND_TIME}\r\n"), "");
        assert_eq!(unclash(&offer), Some(expected));
    }

    #[test]
    fn two_needed_extensions_on_one_id_are_not_half_changed() {
        let mid = "a=extmap:2 urn:ietf:params:rtp-hdrext:sdes:mid";
        assert_eq!(unclash(&sdp("0 1", &[&[mid, SEND_TIME], &[RRID]])), None);
    }
}
