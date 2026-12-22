//! Screenshot of the monitor the overlay is on.

use overlay_core::vision::{prepare_screenshot, EncodedImage};

/// Capture the monitor that contains point (x, y) in physical pixels, falling
/// back to the primary monitor. The overlay itself is excluded from capture
/// by its display affinity, so it never appears in the image.
#[cfg(windows)]
pub fn capture_at(x: i32, y: i32) -> Result<EncodedImage, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("找不到螢幕：{e}"))?;
    let contains = |m: &xcap::Monitor| -> bool {
        match (m.x(), m.y(), m.width(), m.height()) {
            (Ok(mx), Ok(my), Ok(w), Ok(h)) => {
                x >= mx && y >= my && (x as i64) < mx as i64 + w as i64 && (y as i64) < my as i64 + h as i64
            }
            _ => false,
        }
    };
    let monitor = monitors
        .iter()
        .find(|m| contains(m))
        .or_else(|| monitors.iter().find(|m| m.is_primary().unwrap_or(false)))
        .or_else(|| monitors.first())
        .ok_or("找不到螢幕")?;
    let img = monitor.capture_image().map_err(|e| format!("截圖失敗：{e}"))?;
    let (w, h) = (img.width(), img.height());
    prepare_screenshot(w, h, img.into_raw()).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
pub fn capture_at(_x: i32, _y: i32) -> Result<EncodedImage, String> {
    Err("screen capture is only implemented on Windows".into())
}

/// Raw RGBA pixels of a screen rectangle (physical pixels, virtual-desktop
/// coordinates). Used by the launch self-test to verify capture exclusion.
#[cfg(windows)]
pub fn capture_rect_raw(x: i32, y: i32, w: u32, h: u32) -> Result<Vec<u8>, String> {
    let m = xcap::Monitor::from_point(x, y).map_err(|e| format!("找不到螢幕：{e}"))?;
    let (mx, my) = (
        m.x().map_err(|e| e.to_string())?,
        m.y().map_err(|e| e.to_string())?,
    );
    let img = m
        .capture_region((x - mx).max(0) as u32, (y - my).max(0) as u32, w, h)
        .map_err(|e| format!("截圖失敗：{e}"))?;
    Ok(img.into_raw())
}

#[cfg(not(windows))]
pub fn capture_rect_raw(_x: i32, _y: i32, _w: u32, _h: u32) -> Result<Vec<u8>, String> {
    Err("screen capture is only implemented on Windows".into())
}

/// Mean absolute difference of the RGB channels of two RGBA buffers (0..255).
pub fn mean_abs_diff(a: &[u8], b: &[u8]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return f64::INFINITY;
    }
    let mut sum = 0u64;
    let mut n = 0u64;
    for (pa, pb) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0) {
        for c in 0..3 {
            sum += pa[c].abs_diff(pb[c]) as u64;
            n += 1;
        }
    }
    sum as f64 / n as f64
}

/// Share (0..1) of pixels that clearly differ between two RGBA buffers: finds a
/// small popup that the mean difference would dilute.
pub fn changed_fraction(a: &[u8], b: &[u8]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return 1.0;
    }
    let (pa, pb) = (a.as_chunks::<4>().0, b.as_chunks::<4>().0);
    let changed = pa
        .iter()
        .zip(pb)
        .filter(|(p, q)| (0..3).any(|c| p[c].abs_diff(q[c]) > 16));
    changed.count() as f64 / pa.len() as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_fraction_counts_clear_changes_only() {
        let a = [0u8; 16];
        let mut b = a;
        b[0] = 10; // noise
        b[7] = 255; // alpha
        assert_eq!(changed_fraction(&a, &b), 0.0);
        b[9] = 100;
        assert_eq!(changed_fraction(&a, &b), 0.25);
        assert_eq!(changed_fraction(&a, &[0; 4]), 1.0);
    }

    #[test]
    fn diff_ignores_alpha_and_detects_change() {
        assert_eq!(mean_abs_diff(&[10, 20, 30, 0], &[10, 20, 30, 255]), 0.0);
        assert_eq!(mean_abs_diff(&[0, 0, 0, 255], &[30, 30, 30, 255]), 30.0);
        assert!(mean_abs_diff(&[0; 4], &[0; 8]).is_infinite());
    }
}
