//! Shrinking a big photo or screenshot before it uploads (the web's
//! `src/lib/image-compress.ts`): a JPEG or PNG over 2 MB is re-encoded with
//! its long side at most 2560 px.
//!
//! The encoder here is JPEG at quality 85, not WebP: the `image` crate
//! writes WebP lossless only, which is bigger than a photo's JPEG. A PNG that
//! uses transparency stays a (resized) PNG. GIFs, video, every other type,
//! an animated PNG (decoding keeps one frame) and any result that is not
//! smaller than the original go up as they are; so does a file that cannot be
//! decoded within `MAX_DECODE_BYTES` of memory.

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder};
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageReader, Limits};
use std::io::Cursor;
use std::path::Path;

use crate::limits::MB;

/// Pictures at or under this many bytes are not touched.
pub const MIN_BYTES: u64 = 2 * MB;
/// Bigger files are not read into memory to be shrunk.
pub const MAX_BYTES: u64 = 64 * MB;
/// The long side, in pixels, of what goes up.
pub const MAX_SIDE: u32 = 2560;
const JPEG_QUALITY: u8 = 85;
/// What decoding one picture may allocate: ~100 megapixels of RGBA is over it.
const MAX_DECODE_BYTES: u64 = 512 * MB;

/// A picture ready to upload in place of the original.
#[derive(Debug, PartialEq, Eq)]
pub struct Shrunk {
    pub bytes: Vec<u8>,
    pub name: String,
    pub content_type: &'static str,
}

/// Whether a file of this type and size is worth re-encoding.
pub fn is_candidate(content_type: &str, size: u64) -> bool {
    (MIN_BYTES + 1..=MAX_BYTES).contains(&size)
        && matches!(base_type(content_type).as_str(), "image/jpeg" | "image/png")
}

fn base_type(content_type: &str) -> String {
    content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

/// `(width, height)` scaled so the long side is at most `max_side`, never up.
pub fn fit_within(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let long = width.max(height);
    if long <= max_side || long == 0 {
        return (width, height);
    }
    let scale = f64::from(max_side) / f64::from(long);
    let scaled = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    (scaled(width), scaled(height))
}

/// Whether PNG bytes carry an `acTL` chunk (an animated PNG) before the image data.
pub fn is_animated_png(bytes: &[u8]) -> bool {
    const SIGNATURE: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
    if !bytes.starts_with(&SIGNATURE) {
        return false;
    }
    let mut offset = 8usize;
    while let Some(header) = bytes.get(offset..offset + 8) {
        let length = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        match &header[4..8] {
            b"acTL" => return true,
            b"IDAT" | b"IEND" => return false,
            _ => {}
        }
        offset = match offset.checked_add(12 + length) {
            Some(next) => next,
            None => return false,
        };
    }
    false
}

/// `name` with the extension of the new type (`photo.png` to `photo.jpg`).
pub fn renamed(name: &str, extension: &str) -> String {
    let stem = match name.rfind('.') {
        Some(dot) if dot > 0 => &name[..dot],
        _ => name,
    };
    format!("{stem}.{extension}")
}

/// Decodes with the EXIF rotation applied (the new file drops it).
fn decode(bytes: &[u8]) -> Option<DynamicImage> {
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok()?;
    let mut picture = DynamicImage::from_decoder(decoder).ok()?;
    picture.apply_orientation(orientation);
    Some(picture)
}

fn uses_transparency(picture: &DynamicImage) -> bool {
    picture.color().has_alpha() && picture.to_rgba8().pixels().any(|pixel| pixel.0[3] < 255)
}

/// The re-encoded picture, or `None` to upload the original. Blocking: it
/// reads and decodes the whole file.
pub fn shrink(path: &Path, name: &str, content_type: &str) -> Option<Shrunk> {
    let original = std::fs::read(path).ok()?;
    if !is_candidate(content_type, original.len() as u64) {
        return None;
    }
    if is_animated_png(&original) {
        return None;
    }
    let mut picture = decode(&original)?;
    let (width, height) = fit_within(picture.width(), picture.height(), MAX_SIDE);
    if (width, height) != (picture.width(), picture.height()) {
        picture = picture.resize(width, height, FilterType::Lanczos3);
    }

    let (bytes, extension, content_type) = if uses_transparency(&picture) {
        let rgba = picture.to_rgba8();
        let mut out = Vec::new();
        PngEncoder::new_with_quality(&mut out, CompressionType::Best, PngFilter::Adaptive)
            .write_image(
                rgba.as_raw(),
                rgba.width(),
                rgba.height(),
                ExtendedColorType::Rgba8,
            )
            .ok()?;
        (out, "png", "image/png")
    } else {
        let rgb = picture.to_rgb8();
        let mut out = Vec::new();
        JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
            .write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                ExtendedColorType::Rgb8,
            )
            .ok()?;
        (out, "jpg", "image/jpeg")
    };
    if bytes.len() >= original.len() {
        return None;
    }
    Some(Shrunk {
        bytes,
        name: renamed(name, extension),
        content_type,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};

    #[test]
    fn only_big_jpegs_and_pngs_are_candidates() {
        assert!(is_candidate("image/jpeg", 3 * MB));
        assert!(is_candidate("image/PNG; charset=x", 3 * MB));
        assert!(!is_candidate("image/jpeg", 2 * MB));
        assert!(!is_candidate("image/jpeg", 65 * MB));
        assert!(!is_candidate("image/gif", 30 * MB));
        assert!(!is_candidate("image/webp", 30 * MB));
        assert!(!is_candidate("video/mp4", 30 * MB));
    }

    #[test]
    fn the_long_side_is_capped_and_never_scaled_up() {
        assert_eq!(fit_within(5120, 2560, 2560), (2560, 1280));
        assert_eq!(fit_within(3000, 4000, 2560), (1920, 2560));
        assert_eq!(fit_within(2560, 100, 2560), (2560, 100));
        assert_eq!(fit_within(800, 600, 2560), (800, 600));
        assert_eq!(fit_within(10_000, 1, 2560), (2560, 1));
    }

    #[test]
    fn a_name_takes_the_new_extension() {
        assert_eq!(renamed("photo.png", "jpg"), "photo.jpg");
        assert_eq!(renamed("a.b.jpeg", "jpg"), "a.b.jpg");
        assert_eq!(renamed("noext", "jpg"), "noext.jpg");
        assert_eq!(renamed(".hidden", "jpg"), ".hidden.jpg");
    }

    fn png_with_chunks(chunks: &[(&[u8; 4], usize)]) -> Vec<u8> {
        let mut bytes = vec![137, 80, 78, 71, 13, 10, 26, 10];
        for (kind, length) in chunks {
            bytes.extend((*length as u32).to_be_bytes());
            bytes.extend(*kind);
            bytes.extend(vec![0u8; *length + 4]);
        }
        bytes
    }

    #[test]
    fn an_animated_png_is_found_before_its_image_data() {
        assert!(is_animated_png(&png_with_chunks(&[
            (b"IHDR", 13),
            (b"acTL", 8),
            (b"IDAT", 4),
        ])));
        assert!(!is_animated_png(&png_with_chunks(&[
            (b"IHDR", 13),
            (b"IDAT", 4),
            (b"acTL", 8),
        ])));
        assert!(!is_animated_png(b"not a png"));
    }

    fn write_temp(bytes: &[u8], extension: &str) -> tempfile::NamedTempFile {
        use std::io::Write;
        let mut file = tempfile::Builder::new()
            .suffix(extension)
            .tempfile()
            .expect("temp file");
        file.write_all(bytes).expect("write");
        file
    }

    /// A noisy picture, so that it is big whatever the codec.
    fn noisy(width: u32, height: u32) -> RgbImage {
        let mut seed = 0x9e37_79b9u32;
        RgbImage::from_fn(width, height, |_, _| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            Rgb([(seed >> 24) as u8, (seed >> 16) as u8, (seed >> 8) as u8])
        })
    }

    #[test]
    fn a_big_png_becomes_a_smaller_jpeg_within_the_cap() {
        let mut png = Vec::new();
        noisy(3000, 1500)
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .expect("encode");
        assert!(png.len() as u64 > MIN_BYTES);
        let file = write_temp(&png, ".png");

        let shrunk = shrink(file.path(), "shot.png", "image/png").expect("shrunk");

        assert_eq!(shrunk.name, "shot.jpg");
        assert_eq!(shrunk.content_type, "image/jpeg");
        assert!(shrunk.bytes.len() < png.len());
        let back = image::load_from_memory(&shrunk.bytes).expect("decodes");
        assert_eq!((back.width(), back.height()), (2560, 1280));
    }

    #[test]
    fn a_picture_that_uses_transparency_stays_a_png() {
        let mut png = Vec::new();
        let picture = RgbaImage::from_fn(3000, 1000, |x, y| {
            Rgba([
                (x % 251) as u8,
                (y % 241) as u8,
                ((x * y) % 239) as u8,
                (x % 200) as u8,
            ])
        });
        picture
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .expect("encode");
        assert!(
            png.len() as u64 > MIN_BYTES,
            "fixture is {} bytes",
            png.len()
        );
        let file = write_temp(&png, ".png");

        if let Some(shrunk) = shrink(file.path(), "logo.png", "image/png") {
            assert_eq!(shrunk.content_type, "image/png");
            assert_eq!(shrunk.name, "logo.png");
            assert!(shrunk.bytes.len() < png.len());
        }
    }

    #[test]
    fn a_small_or_undecodable_file_goes_up_as_it_is() {
        let small = write_temp(&[0u8; 100], ".png");
        assert!(shrink(small.path(), "a.png", "image/png").is_none());
        let junk = write_temp(&vec![7u8; 3 * MB as usize], ".jpg");
        assert!(shrink(junk.path(), "a.jpg", "image/jpeg").is_none());
    }
}
