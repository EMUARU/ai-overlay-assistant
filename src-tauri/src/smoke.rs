//! Launch self-test used by CI (`OVERLAY_SMOKE_TEST=<report.json>`).
//!
//! Starts the real app, waits for the frontend to load, checks the things that
//! can only be verified on a real Windows desktop, writes a JSON report and
//! exits with 0 (all required checks passed) or 1.

use crate::{AppState, WINDOW};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[cfg(windows)]
fn display_affinity(win: &tauri::WebviewWindow) -> Option<u32> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowDisplayAffinity;
    let hwnd = win.hwnd().ok()?;
    let mut affinity = 0u32;
    // SAFETY: hwnd is a live window owned by this process.
    let ok = unsafe { GetWindowDisplayAffinity(hwnd.0 as _, &mut affinity) };
    (ok != 0).then_some(affinity)
}

#[cfg(not(windows))]
fn display_affinity(_win: &tauri::WebviewWindow) -> Option<u32> {
    None
}

/// WDA_EXCLUDEFROMCAPTURE
const EXCLUDE_FROM_CAPTURE: u32 = 0x11;

/// Run `f` on the main thread (window APIs require it) and wait for the result.
fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&AppHandle) -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&app2));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(10)).ok()
}

struct Exclusion {
    verified: bool,
    protected_vs_hidden: f64,
    unprotected_vs_hidden: f64,
}

/// Prove that screen capture does not see the overlay: a capture of the
/// overlay's area while it is visible and protected must match a capture with
/// the window hidden, while a capture with protection briefly turned off must
/// differ (the control showing the test can see the window at all).
fn verify_capture_exclusion(app: &AppHandle) -> Result<Exclusion, String> {
    let settle = || std::thread::sleep(Duration::from_millis(800));
    let rect = on_main(app, |a| {
        let w = a.get_webview_window(WINDOW)?;
        let p = w.outer_position().ok()?;
        let s = w.outer_size().ok()?;
        Some((p.x, p.y, s.width, s.height))
    })
    .flatten()
    .ok_or("無法取得視窗位置")?;
    // Inner part of the panel, away from the transparent margin and corners.
    let (x, y, w, h) = (
        rect.0 + 40,
        rect.1 + 60,
        rect.2.saturating_sub(80).max(1),
        rect.3.saturating_sub(120).max(1),
    );
    let grab = || crate::screen::capture_rect_raw(x, y, w, h);
    let set_protected = |on: bool| {
        on_main(app, move |a| {
            a.get_webview_window(WINDOW)
                .map(|w| w.set_content_protected(on).is_ok())
        })
    };

    settle();
    let protected = grab()?;
    set_protected(false);
    settle();
    let unprotected = grab();
    set_protected(true);
    on_main(app, |a| a.get_webview_window(WINDOW).map(|w| w.hide()));
    settle();
    let hidden = grab();
    on_main(app, |a| a.get_webview_window(WINDOW).map(|w| w.show()));
    settle();
    let (unprotected, hidden) = (unprotected?, hidden?);

    let pvh = crate::screen::mean_abs_diff(&protected, &hidden);
    let uvh = crate::screen::mean_abs_diff(&unprotected, &hidden);
    Ok(Exclusion {
        verified: pvh < 4.0 && uvh > pvh + 8.0,
        protected_vs_hidden: pvh,
        unprotected_vs_hidden: uvh,
    })
}

pub fn spawn(app: AppHandle, report: PathBuf) {
    std::thread::spawn(move || {
        let start = Instant::now();
        let state = app.state::<AppState>();
        while !state.frontend_ready.load(Ordering::SeqCst) && start.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(200));
        }
        let frontend_ready = state.frontend_ready.load(Ordering::SeqCst);
        // Give the window a moment to settle after the page loads.
        std::thread::sleep(Duration::from_millis(500));

        let window_state = |app: &AppHandle| {
            on_main(app, |a| {
                let win = a.get_webview_window(WINDOW);
                let visible = win.as_ref().and_then(|w| w.is_visible().ok()).unwrap_or(false);
                let tool = win.as_ref().map(crate::is_tool_window).unwrap_or(false);
                (visible, win.as_ref().and_then(display_affinity), tool)
            })
            .unwrap_or((false, None, false))
        };

        let exclusion = verify_capture_exclusion(&app);
        // Exercise the other style change the app makes (click-through), so the
        // Alt+Tab check below also covers styles rewritten after startup.
        let _ = crate::apply_click_through(&app, true);
        let _ = crate::apply_click_through(&app, false);
        std::thread::sleep(Duration::from_millis(200));

        let settings = state.settings.lock().map(|s| s.clone()).unwrap_or_default();
        // Not listening: only the always-on keys are registered (UX §9.2a).
        let (registered, expected) = crate::hotkeys::parse_all(&settings.hotkeys)
            .map(|list| {
                let active = crate::hotkeys::active(&settings, &list, false);
                let n = active
                    .iter()
                    .filter(|(_, s)| app.global_shortcut().is_registered(*s))
                    .count();
                (n, active.len())
            })
            .unwrap_or((0, 1));

        // Informational only: CI machines may have no monitor or audio device.
        let screen = match crate::screen::capture_at(100, 100) {
            Ok(img) => format!("ok {}x{}", img.width, img.height),
            Err(e) => format!("error: {e}"),
        };

        // Checked after the exclusion test, which toggles protection, to
        // confirm the window ends up visible and protected again.
        let (visible, affinity, tool_window) = window_state(&app);
        let excluded = affinity == Some(EXCLUDE_FROM_CAPTURE);
        let exclusion_ok = exclusion.as_ref().map(|e| e.verified).unwrap_or(false);
        let passed =
            frontend_ready && visible && excluded && tool_window && registered == expected && exclusion_ok;
        let body = json!({
            "passed": passed,
            "frontendReady": frontend_ready,
            "windowVisible": visible,
            "displayAffinity": affinity,
            "excludedFromCapture": excluded,
            "hiddenFromAltTab": tool_window,
            "captureExclusionTest": match &exclusion {
                Ok(e) => json!({
                    "verified": e.verified,
                    "diffProtectedVsHidden": e.protected_vs_hidden,
                    "diffUnprotectedVsHidden": e.unprotected_vs_hidden,
                }),
                Err(err) => json!({ "verified": false, "error": err }),
            },
            "hotkeysRegistered": registered,
            "screenCapture": screen,
            "secondsToReady": start.elapsed().as_secs_f32(),
        });
        let _ = std::fs::write(&report, serde_json::to_string_pretty(&body).unwrap_or_default());
        app.exit(if passed { 0 } else { 1 });
    });
}
