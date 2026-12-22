//! Screenshot of the monitor the overlay is on, or the one chosen in Settings.

use overlay_core::monitors::MonitorOption;
#[cfg(windows)]
use overlay_core::monitors::{options, pick, Monitor};
#[cfg(windows)]
use overlay_core::vision::prepare_screenshot;
use overlay_core::vision::EncodedImage;
#[cfg(windows)]
use overlay_core::window_state::Rect;

/// Interface path of the display shown on `device`; empty when Windows gives none.
#[cfg(windows)]
fn interface_path(device: &str) -> String {
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW, DISPLAY_DEVICE_ACTIVE};
    use windows_sys::Win32::UI::WindowsAndMessaging::EDD_GET_DEVICE_INTERFACE_NAME;
    let name: Vec<u16> = device.encode_utf16().chain([0]).collect();
    for i in 0.. {
        let mut d = DISPLAY_DEVICEW {
            cb: size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        // SAFETY: `name` is null-terminated and `d` has its size filled in.
        if unsafe { EnumDisplayDevicesW(name.as_ptr(), i, &mut d, EDD_GET_DEVICE_INTERFACE_NAME) } == 0 {
            break;
        }
        // Displays that were connected earlier are listed too.
        if d.StateFlags & DISPLAY_DEVICE_ACTIVE != 0 {
            let len = d
                .DeviceID
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(d.DeviceID.len());
            return String::from_utf16_lossy(&d.DeviceID[..len]);
        }
    }
    String::new()
}

#[cfg(windows)]
fn monitors() -> Result<Vec<(xcap::Monitor, Monitor)>, String> {
    let all = xcap::Monitor::all().map_err(|e| format!("找不到螢幕：{e}"))?;
    Ok(all
        .into_iter()
        .filter_map(|m| {
            let device = m.name().ok()?;
            let info = Monitor {
                path: interface_path(&device),
                device,
                // xcap makes up "Unknown Monitor <handle>", which changes every time.
                model: m
                    .friendly_name()
                    .ok()
                    .filter(|n| !n.starts_with("Unknown Monitor"))
                    .unwrap_or_default(),
                rect: Rect {
                    x: m.x().ok()?,
                    y: m.y().ok()?,
                    width: m.width().ok()?,
                    height: m.height().ok()?,
                },
                primary: m.is_primary().unwrap_or(false),
            };
            Some((m, info))
        })
        .collect())
}

/// Monitors to choose from in Settings (#24).
#[cfg(windows)]
pub fn list() -> Result<Vec<MonitorOption>, String> {
    let infos: Vec<Monitor> = monitors()?.into_iter().map(|(_, info)| info).collect();
    Ok(options(&infos))
}

#[cfg(not(windows))]
pub fn list() -> Result<Vec<MonitorOption>, String> {
    Ok(Vec::new())
}

/// Capture the chosen monitor, or with `chosen` empty the one that contains
/// point (x, y) in physical pixels. The overlay itself is excluded from
/// capture by its display affinity, so it never appears in the image.
#[cfg(windows)]
pub fn capture(chosen: &str, x: i32, y: i32) -> Result<EncodedImage, String> {
    let (monitors, infos): (Vec<_>, Vec<_>) = monitors()?.into_iter().unzip();
    let monitor = &monitors[pick(&infos, chosen, x, y)?];
    let began = std::time::Instant::now();
    let img = monitor.capture_image().map_err(|e| {
        tracing::warn!("screen capture failed: {e}");
        format!("截圖失敗：{e}")
    })?;
    let (w, h) = (img.width(), img.height());
    tracing::info!(
        w,
        h,
        ms = began.elapsed().as_millis() as u64,
        chosen = !chosen.is_empty(),
        "screen captured"
    );
    prepare_screenshot(w, h, img.into_raw()).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
pub fn capture(_chosen: &str, _x: i32, _y: i32) -> Result<EncodedImage, String> {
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
