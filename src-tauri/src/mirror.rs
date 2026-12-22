//! Watches for a duplicated display and hides the overlay meanwhile (#70).

use crate::{overlay, show_overlay, stealth_enabled};
use overlay_core::mirror::{is_mirrored, MirrorAction, MirrorGuard, Source};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// There is no single event for every way to start mirroring (Win+P, a dock,
/// Miracast), and the query takes well under a millisecond.
const INTERVAL: Duration = Duration::from_secs(1);

/// The source of every active display path.
#[cfg(windows)]
fn active_sources() -> Option<Vec<Source>> {
    use windows_sys::Win32::Devices::Display::{
        GetDisplayConfigBufferSizes, QueryDisplayConfig, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
        QDC_ONLY_ACTIVE_PATHS,
    };
    let (mut paths, mut modes) = (0u32, 0u32);
    // SAFETY: both counts are valid out-pointers.
    if unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes) } != 0 {
        return None;
    }
    let mut path = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
    let mut mode = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
    // SAFETY: the buffers hold the number of elements passed in. A display
    // change in between makes the call fail; the next round tries again.
    let result = unsafe {
        QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut paths,
            path.as_mut_ptr(),
            &mut modes,
            mode.as_mut_ptr(),
            std::ptr::null_mut(),
        )
    };
    if result != 0 {
        return None;
    }
    path.truncate(paths as usize);
    Some(
        path.iter()
            .map(|p| {
                let a = p.sourceInfo.adapterId;
                (
                    (i64::from(a.HighPart) << 32) | i64::from(a.LowPart),
                    p.sourceInfo.id,
                )
            })
            .collect(),
    )
}

#[cfg(not(windows))]
fn active_sources() -> Option<Vec<Source>> {
    None
}

/// Whether the display query works here, and its answer (for the self-test).
pub fn status() -> Option<bool> {
    active_sources().map(|s| is_mirrored(&s))
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut guard = MirrorGuard::default();
        loop {
            if let Some(mirrored) = status() {
                let visible = overlay(&app).is_ok_and(|w| w.is_visible().unwrap_or(false));
                match guard.step(mirrored, stealth_enabled(&app), visible) {
                    MirrorAction::None => {}
                    MirrorAction::Hide => {
                        if let Ok(win) = overlay(&app) {
                            let _ = win.hide();
                        }
                        // Seen when the user brings the window back.
                        let _ = app.emit(
                            "app-error",
                            "投影或複製螢幕時，對方看得到這個視窗，所以先自動隱藏了；結束投影會自動回來。",
                        );
                    }
                    // Without focus: the user is working in another window.
                    MirrorAction::Show => show_overlay(&app, false),
                }
            }
            std::thread::sleep(INTERVAL);
        }
    });
}
