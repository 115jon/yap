//! Where a voice join card goes: the in-app card while the window is in
//! front, else the Windows toast (one surface per join, never both), and the
//! face the toast carries as its app logo.
//!
//! [`Routes::plan`] decides, without Qt: the shell (`desktop.rs`) runs the
//! steps. The face is the first joiner's avatar fetched the way other media
//! is (the media runtime, the session only for the API's own private
//! files), cropped square and kept as a small PNG under the profile's data
//! folder; without it the toast has no logo override.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Duration;

use image::imageops::FilterType;
use image::{ImageFormat, ImageReader, Limits};
use yap_core::voice_join::{CardView, JoinEvent};

/// The logo's side in pixels (Windows draws it at 48 device-independent
/// pixels at most).
const FACE_PX: u32 = 96;
/// Larger pictures than this are not fetched.
const MAX_FACE_BYTES: usize = 4 * 1024 * 1024;
/// Faces kept on disk.
const FACES_KEPT: usize = 24;
/// How long the fetch may take before the toast goes without a face.
const FETCH_TIMEOUT: Duration = Duration::from_secs(8);

/// What the shell does for one event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    /// Hand the event to the in-app card host.
    InApp(JoinEvent),
    /// Fetch the first joiner's face, then show the toast ([`Routes::finish`]
    /// says what it shows).
    Fetch(CardView),
    /// Show or rewrite the toast now, with no new face.
    Toast(CardView),
    /// Take the channel's toast down (no report back).
    ToastDismiss(String),
    /// Nothing is shown for this card: tell the core it is over.
    Closed { channel_id: String, server_id: String },
}

/// Which cards are where. Only the GUI thread touches it.
#[derive(Debug, Default)]
pub(crate) struct Routes {
    /// Channels whose card went to the in-app host and is not closed yet.
    in_app: HashSet<String>,
    /// Channels whose toast waits for its face: the latest card for each.
    fetching: HashMap<String, CardView>,
}

fn face_url(card: &CardView) -> &str {
    card.faces.first().map_or("", |p| p.avatar.as_str())
}

impl Routes {
    /// What to do for `event`. `in_front`: the window is active (not behind
    /// a game, minimised or in the tray). `notifications`: desktop
    /// notifications are on.
    pub(crate) fn plan(
        &mut self,
        event: &JoinEvent,
        in_front: bool,
        notifications: bool,
    ) -> Vec<Step> {
        let card = match event {
            JoinEvent::Dismiss { channel_id, .. } => {
                self.in_app.remove(channel_id);
                self.fetching.remove(channel_id);
                // The card goes from wherever it is.
                return vec![
                    Step::InApp(event.clone()),
                    Step::ToastDismiss(channel_id.clone()),
                ];
            }
            JoinEvent::Show(card) | JoinEvent::Update(card) => card,
        };
        if in_front {
            self.in_app.insert(card.channel_id.clone());
            return vec![Step::InApp(event.clone())];
        }
        if !notifications {
            // Nothing is shown, so nothing will report it closed.
            return vec![Step::Closed {
                channel_id: card.channel_id.clone(),
                server_id: card.server_id.clone(),
            }];
        }
        let mut steps = Vec::new();
        // The window went out of front with the in-app card up: the toast
        // takes over, never both.
        let moved = self.in_app.remove(&card.channel_id);
        if moved {
            steps.push(Step::InApp(JoinEvent::Dismiss {
                id: card.id.clone(),
                channel_id: card.channel_id.clone(),
            }));
        }
        if let Some(waiting) = self.fetching.get_mut(&card.channel_id) {
            // Its face is on the way: the toast will say this instead.
            *waiting = card.clone();
            return steps;
        }
        let fresh = moved || matches!(event, JoinEvent::Show(_));
        if fresh && !face_url(card).is_empty() {
            self.fetching.insert(card.channel_id.clone(), card.clone());
            steps.push(Step::Fetch(card.clone()));
        } else {
            steps.push(Step::Toast(card.clone()));
        }
        steps
    }

    /// The face is ready (or failed): the card the toast shows, unless the
    /// card was taken down meanwhile.
    pub(crate) fn finish(&mut self, channel_id: &str) -> Option<CardView> {
        self.fetching.remove(channel_id)
    }

    /// A card is over (its time, Dismiss, a click): not in the app any more.
    pub(crate) fn closed(&mut self, channel_id: &str) {
        self.in_app.remove(channel_id);
    }

    /// Nothing is placed anywhere.
    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.in_app.is_empty() && self.fetching.is_empty()
    }
}

/// `bytes` (any picture the app shows) cropped to the centre square and
/// scaled to the logo size, as a PNG.
pub(crate) fn square_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let face = reader.decode().map_err(|e| e.to_string())?;
    let square = face.resize_to_fill(FACE_PX, FACE_PX, FilterType::Triangle);
    let mut out = Vec::new();
    square
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// Where the face for `url` is kept: the same picture, the same file.
pub(crate) fn face_path(dir: &Path, url: &str) -> PathBuf {
    let mut hasher = DefaultHasher::new();
    url.hash(&mut hasher);
    dir.join("voice-join")
        .join(format!("{:016x}.png", hasher.finish()))
}

/// Writes the face and drops the oldest ones past [`FACES_KEPT`].
pub(crate) fn save_face(path: &Path, png: &[u8]) -> std::io::Result<()> {
    let folder = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(folder)?;
    std::fs::write(path, png)?;
    let mut faces: Vec<_> = std::fs::read_dir(folder)?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((modified, entry.path()))
        })
        .collect();
    if faces.len() > FACES_KEPT {
        faces.sort();
        for (_, old) in faces.iter().take(faces.len() - FACES_KEPT) {
            let _ = std::fs::remove_file(old);
        }
    }
    Ok(())
}

/// The picture at `url`: the media client, the session only for the API's
/// own private files, no redirect with it.
async fn fetch(url: &str) -> Result<Vec<u8>, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("not a web URL".into());
    }
    let bearer = yap_ui::media::bearer_for(url);
    let client = crate::webm::media_client(bearer.is_some()).ok_or("no HTTP client")?;
    let mut request = client.get(url).timeout(FETCH_TIMEOUT);
    if let Some(bearer) = bearer {
        let mut value = reqwest::header::HeaderValue::from_str(&bearer)
            .map_err(|_| "bad session".to_owned())?;
        value.set_sensitive(true);
        request = request.header(reqwest::header::AUTHORIZATION, value);
    }
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("network: {}", e.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("network: {}", e.without_url()))?
    {
        if bytes.len() + chunk.len() > MAX_FACE_BYTES {
            return Err("picture too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Fetches `url`, crops it and keeps it at `path`.
pub(crate) async fn make_face(url: &str, path: &Path) -> Result<(), String> {
    let bytes = fetch(url).await?;
    let png = square_png(&bytes)?;
    save_face(path, &png).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use yap_core::voice_join::Person;

    use super::*;

    fn card(channel: &str, face: &str) -> CardView {
        CardView {
            id: format!("voice-join:{channel}"),
            channel_id: channel.into(),
            server_id: "srv".into(),
            faces: vec![Person {
                user_id: "u".into(),
                name: "Ana".into(),
                avatar: face.into(),
            }],
            ..CardView::default()
        }
    }

    fn show(channel: &str, face: &str) -> JoinEvent {
        JoinEvent::Show(card(channel, face))
    }

    fn update(channel: &str, face: &str) -> JoinEvent {
        JoinEvent::Update(card(channel, face))
    }

    #[test]
    fn a_card_goes_to_the_app_while_the_window_is_in_front() {
        let mut routes = Routes::default();
        let event = show("c", "https://x/a.png");
        assert_eq!(routes.plan(&event, true, true), vec![Step::InApp(event)]);
        // Even with notifications off: the card is the app's own.
        let event = show("d", "");
        assert_eq!(routes.plan(&event, true, false), vec![Step::InApp(event)]);
    }

    #[test]
    fn a_card_goes_to_the_toast_alone_while_the_window_is_not_in_front() {
        let mut routes = Routes::default();
        let event = show("c", "https://x/a.png");
        let steps = routes.plan(&event, false, true);
        assert_eq!(steps, vec![Step::Fetch(card("c", "https://x/a.png"))]);
        // No face to fetch: shown at once.
        let steps = routes.plan(&show("d", ""), false, true);
        assert_eq!(steps, vec![Step::Toast(card("d", ""))]);
    }

    #[test]
    fn a_toast_is_not_shown_with_notifications_off_and_the_core_hears_it() {
        let mut routes = Routes::default();
        let steps = routes.plan(&show("c", "https://x/a.png"), false, false);
        assert_eq!(
            steps,
            vec![Step::Closed {
                channel_id: "c".into(),
                server_id: "srv".into()
            }]
        );
        assert!(routes.is_empty());
    }

    #[test]
    fn an_update_rewrites_the_toast_and_waits_for_a_face_on_its_way() {
        let mut routes = Routes::default();
        routes.plan(&show("c", "https://x/a.png"), false, true);
        // The face has not come: the later words are what the toast says.
        let mut later = card("c", "https://x/a.png");
        later.toast_title = "Ana and Ben joined".into();
        assert!(routes
            .plan(&JoinEvent::Update(later.clone()), false, true)
            .is_empty());
        assert_eq!(routes.finish("c"), Some(later));
        // The face came: an update is a plain rewrite.
        let steps = routes.plan(&update("c", "https://x/a.png"), false, true);
        assert_eq!(steps, vec![Step::Toast(card("c", "https://x/a.png"))]);
    }

    #[test]
    fn a_card_taken_down_while_its_face_is_on_the_way_never_shows() {
        let mut routes = Routes::default();
        routes.plan(&show("c", "https://x/a.png"), false, true);
        let dismiss = JoinEvent::Dismiss {
            id: "voice-join:c".into(),
            channel_id: "c".into(),
        };
        let steps = routes.plan(&dismiss, false, true);
        assert_eq!(
            steps,
            vec![Step::InApp(dismiss), Step::ToastDismiss("c".into())]
        );
        assert_eq!(routes.finish("c"), None);
    }

    #[test]
    fn the_toast_takes_over_from_an_in_app_card_without_doubling_it() {
        let mut routes = Routes::default();
        let first = show("c", "https://x/a.png");
        routes.plan(&first, true, true);
        // The window went behind a game; Ben joins the same channel.
        let steps = routes.plan(&update("c", "https://x/a.png"), false, true);
        assert_eq!(
            steps,
            vec![
                Step::InApp(JoinEvent::Dismiss {
                    id: "voice-join:c".into(),
                    channel_id: "c".into()
                }),
                Step::Fetch(card("c", "https://x/a.png")),
            ]
        );
    }

    #[test]
    fn a_closed_card_is_forgotten() {
        let mut routes = Routes::default();
        routes.plan(&show("c", ""), true, true);
        routes.closed("c");
        assert!(routes.is_empty());
        // So a later update is a toast update, not a takeover.
        let steps = routes.plan(&update("c", ""), false, true);
        assert_eq!(steps, vec![Step::Toast(card("c", ""))]);
    }

    fn picture(width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbaImage::from_fn(width, height, |x, _| {
            if x < width / 2 {
                image::Rgba([255, 0, 0, 255])
            } else {
                image::Rgba([0, 0, 255, 255])
            }
        });
        let mut out = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .expect("encodes");
        out
    }

    #[test]
    fn a_face_is_cropped_to_a_centred_square() {
        let wide = square_png(&picture(300, 100)).expect("a face");
        let face = image::load_from_memory(&wide).expect("a png").to_rgba8();
        assert_eq!((face.width(), face.height()), (FACE_PX, FACE_PX));
        // The crop is the centre third: red on the left, blue on the right.
        assert_eq!(face.get_pixel(2, 48).0, [255, 0, 0, 255]);
        assert_eq!(face.get_pixel(FACE_PX - 3, 48).0, [0, 0, 255, 255]);
        assert!(square_png(b"not a picture").is_err());
    }

    #[test]
    fn a_face_has_one_file_per_picture() {
        let dir = Path::new("data");
        let a = face_path(dir, "https://x/a.png");
        assert_eq!(a, face_path(dir, "https://x/a.png"));
        assert_ne!(a, face_path(dir, "https://x/b.png"));
        assert_eq!(a.extension().and_then(|e| e.to_str()), Some("png"));
        assert!(a.starts_with(dir.join("voice-join")));
    }
}
