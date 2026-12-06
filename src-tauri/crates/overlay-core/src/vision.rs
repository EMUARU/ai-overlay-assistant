//! Prepare screenshots for the Claude vision API.
//!
//! Images over the model's limits are downscaled server-side anyway; resizing
//! locally first keeps uploads small and fast. Limits follow the
//! high-resolution tier of Claude 4.7 and later (long edge 2576 px, 4784
//! visual tokens of 28x28 px): every model the app offers (Opus / Sonnet /
//! Haiku 5.5) is on it. The older 1568 / 1568 standard tier shrank a 1440p
//! screen to 0.57x, too small to read code in an editor (PR 60 user report).

use base64::Engine as _;
use image::{imageops::FilterType, ImageBuffer, Rgba};

pub const MAX_EDGE: u32 = 2576;
pub const MAX_TOKENS: u32 = 4784;
const PATCH: u32 = 28;
/// API limit per image (5 MB), checked on the base64 text to stay on the safe side.
pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const JPEG_QUALITIES: [u8; 5] = [82, 70, 55, 40, 25];

fn fits(w: u32, h: u32, max_edge: u32, max_tokens: u32) -> bool {
    w.div_ceil(PATCH) * PATCH <= max_edge
        && h.div_ceil(PATCH) * PATCH <= max_edge
        && w.div_ceil(PATCH) * h.div_ceil(PATCH) <= max_tokens
}

/// The largest aspect-preserving size within both limits (same algorithm the
/// API uses, including round-half-to-even).
pub fn resized_size(width: u32, height: u32, max_edge: u32, max_tokens: u32) -> (u32, u32) {
    if width == 0 || height == 0 || fits(width, height, max_edge, max_tokens) {
        return (width, height);
    }
    if height > width {
        let (h, w) = resized_size(height, width, max_edge, max_tokens);
        return (w, h);
    }
    let aspect = width as f64 / height as f64;
    let other = |w: u32| ((w as f64 / aspect).round_ties_even() as u32).max(1);
    let (mut lo, mut hi) = (1u32, width);
    while lo + 1 < hi {
        let mid = (lo + hi) / 2;
        if fits(mid, other(mid), max_edge, max_tokens) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    (lo, other(lo))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodedImage {
    pub media_type: &'static str,
    /// Base64 without line breaks, ready for an image content block.
    pub data: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum VisionError {
    #[error("截圖資料長度不符（{0}x{1}）")]
    BadBuffer(u32, u32),
    #[error("JPEG 編碼失敗：{0}")]
    Encode(#[from] image::ImageError),
}

/// Resize an RGBA screenshot to the vision limits and encode it as JPEG.
pub fn prepare_screenshot(width: u32, height: u32, rgba: Vec<u8>) -> Result<EncodedImage, VisionError> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_raw(width, height, rgba).ok_or(VisionError::BadBuffer(width, height))?;
    let (w, h) = resized_size(width, height, MAX_EDGE, MAX_TOKENS);
    let resized = if (w, h) == (width, height) {
        img
    } else {
        image::imageops::resize(&img, w, h, FilterType::Triangle)
    };
    // JPEG has no alpha channel.
    let rgb = image::DynamicImage::ImageRgba8(resized).to_rgb8();
    // The API rejects images over 5 MB: step the quality down for busy screens
    // (photo wallpaper, noise). Normal screens fit at the first quality.
    let mut data = String::new();
    for quality in JPEG_QUALITIES {
        let mut bytes = Vec::new();
        let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality);
        rgb.write_with_encoder(encoder)?;
        data = base64::engine::general_purpose::STANDARD.encode(&bytes);
        if data.len() <= MAX_IMAGE_BYTES {
            break;
        }
    }
    Ok(EncodedImage {
        media_type: "image/jpeg",
        data,
        width: w,
        height: h,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_documented_examples() {
        // Standard tier (documented examples).
        assert_eq!(resized_size(1920, 1080, 1568, 1568), (1456, 819));
        assert_eq!(resized_size(1075, 1520, 1568, 1568), (924, 1307));
    }

    #[test]
    fn common_screens_go_at_full_size_on_the_high_res_tier() {
        // 1080p: 69 x 39 = 2691 tokens; 1440p: 92 x 52 = 4784 tokens exactly.
        assert_eq!(resized_size(1920, 1080, MAX_EDGE, MAX_TOKENS), (1920, 1080));
        assert_eq!(resized_size(2560, 1440, MAX_EDGE, MAX_TOKENS), (2560, 1440));
        // 4K still shrinks, but to about 0.67x instead of 0.38x.
        let (w, h) = resized_size(3840, 2160, MAX_EDGE, MAX_TOKENS);
        assert!(fits(w, h, MAX_EDGE, MAX_TOKENS));
        assert!(w >= 2500, "4K -> {w}x{h}");
    }

    #[test]
    fn small_images_untouched() {
        assert_eq!(resized_size(800, 600, MAX_EDGE, MAX_TOKENS), (800, 600));
    }

    #[test]
    fn results_always_fit_and_keep_aspect() {
        for &(w, h) in &[
            (3840, 2160),
            (2560, 1440),
            (5120, 1440),
            (1366, 768),
            (1080, 2400),
            (7680, 4320),
        ] {
            let (rw, rh) = resized_size(w, h, MAX_EDGE, MAX_TOKENS);
            assert!(fits(rw, rh, MAX_EDGE, MAX_TOKENS), "{w}x{h} -> {rw}x{rh}");
            let a = w as f64 / h as f64;
            let b = rw as f64 / rh as f64;
            assert!((a - b).abs() / a < 0.01, "{w}x{h} aspect changed to {rw}x{rh}");
            // Maximal: one more pixel of width no longer fits.
            if (rw, rh) != (w, h) && w >= h {
                let nh = ((rw + 1) as f64 / a).round_ties_even() as u32;
                assert!(
                    !fits(rw + 1, nh, MAX_EDGE, MAX_TOKENS),
                    "{w}x{h}: {rw} is not maximal"
                );
            }
        }
    }

    #[test]
    fn encodes_decodable_jpeg_at_target_size() {
        // 4K is over the limits, so it is resized too.
        let (w, h) = (3840u32, 2160u32);
        let target = resized_size(w, h, MAX_EDGE, MAX_TOKENS);
        assert_ne!(target, (w, h));
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for (i, px) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            px.copy_from_slice(&[(i % 256) as u8, 128, 64, 255]);
        }
        let out = prepare_screenshot(w, h, rgba).unwrap();
        assert_eq!((out.width, out.height), target);
        assert_eq!(out.media_type, "image/jpeg");
        assert!(!out.data.contains('\n'));
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&out.data)
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), target);
    }

    #[test]
    fn worst_case_noise_stays_under_the_api_size_limit() {
        // Random noise at the largest full-size screen is the hardest case for JPEG.
        let (w, h) = (2560u32, 1440u32);
        let mut state = 0x1234_5678u32;
        let rgba: Vec<u8> = (0..w * h * 4)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                state as u8
            })
            .collect();
        let out = prepare_screenshot(w, h, rgba).unwrap();
        assert_eq!((out.width, out.height), (w, h));
        assert!(out.data.len() <= MAX_IMAGE_BYTES, "{} bytes", out.data.len());
    }

    #[test]
    fn rejects_wrong_buffer_length() {
        assert!(matches!(
            prepare_screenshot(10, 10, vec![0; 12]),
            Err(VisionError::BadBuffer(10, 10))
        ));
    }
}
