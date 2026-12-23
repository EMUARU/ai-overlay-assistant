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
use tauri::{AppHandle, Listener, Manager};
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
pub(crate) const EXCLUDE_FROM_CAPTURE: u32 = 0x11;

/// Run `f` on the main thread (window APIs require it) and wait for the result.
pub(crate) fn on_main<T: Send + 'static>(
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

/// Press and release Ctrl+Shift+Alt + `vk`, as a keyboard would.
#[cfg(windows)]
fn press_combo(vk: u16) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    let key = |vk: u16, flags: u32| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let keys = [VK_CONTROL, VK_SHIFT, VK_MENU, vk];
    let mut inputs: Vec<INPUT> = keys.iter().map(|k| key(*k, 0)).collect();
    inputs.extend(keys.iter().rev().map(|k| key(*k, KEYEVENTF_KEYUP)));
    // SAFETY: `inputs` is a valid array of `inputs.len()` INPUT structs.
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );
    }
}

#[cfg(not(windows))]
fn press_combo(_vk: u16) {}

struct HotkeyTest {
    /// The main thread answers while a (simulated) model load holds the session.
    responsive_while_loading: bool,
    /// Start / stop and recording a hotkey overlapped without freezing.
    start_stop_overlap_ok: bool,
    /// Every meeting key and numpad extra registered afterwards.
    all_registered: bool,
    /// Pressed keys that did not run their action.
    dead_keys: Vec<String>,
}

/// Meeting hotkeys as if listening (CI has no audio device to listen to).
fn verify_meeting_hotkeys(app: &AppHandle) -> HotkeyTest {
    let state = app.state::<AppState>();
    let suspend = |on: bool| {
        on_main(app, move |a| {
            crate::set_hotkeys_suspended(a.clone(), a.state(), on).is_ok()
        }) == Some(true)
    };
    let set_listening = |on: bool| {
        state.listening.store(on, Ordering::SeqCst);
        crate::listening_changed(app);
    };

    let loading = state.session.lock();
    let began = Instant::now();
    // Not awaited yet, like a click: the stop itself waits for the load (#83).
    let stop = tauri::async_runtime::spawn(crate::stop_listening(app.clone()));
    let idle = on_main(app, |a| crate::ui_state(a.state()).listening) == Some(false);
    let responsive_while_loading =
        idle && suspend(true) && suspend(false) && began.elapsed() < Duration::from_secs(2);
    drop(loading);
    let _ = tauri::async_runtime::block_on(stop);

    let start_stop_overlap_ok = std::thread::scope(|scope| {
        let flips = scope.spawn(|| (0..40).for_each(|i| set_listening(i % 2 == 0)));
        let ok = (0..40).all(|i| suspend(i % 2 == 0));
        flips.join().is_ok() && ok
    });
    suspend(false);
    set_listening(true);

    let settings = state.settings.lock().map(|s| s.clone()).unwrap_or_default();
    let all_registered = on_main(app, move |a| {
        let Ok(parsed) = crate::hotkeys::parse_all(&settings.hotkeys) else {
            return false;
        };
        let active = crate::hotkeys::active(&settings, &parsed, true);
        let extras = crate::hotkeys::numpad_extras(&parsed, &active);
        active
            .iter()
            .chain(&extras)
            .all(|(_, s)| a.global_shortcut().is_registered(*s))
    }) == Some(true);

    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let id = app.listen_any("hotkey", move |e| {
        let _ = tx.send(e.payload().trim_matches('"').to_string());
    });
    // Virtual keys: letters and digits are their ASCII codes, 0x6D / 0x6B numpad - / +.
    let dead_keys = [
        ("B", 0x42, "shorter"),
        ("E", 0x45, "longer"),
        ("9", 0x39, "prevAnswer"),
        ("0", 0x30, "nextAnswer"),
        ("Numpad -", 0x6D, "shorter"),
        ("Numpad +", 0x6B, "longer"),
    ]
    .into_iter()
    .filter_map(|(name, vk, action)| {
        press_combo(vk);
        let got = rx.recv_timeout(Duration::from_secs(3)).ok();
        (got.as_deref() != Some(action)).then(|| format!("{name}: {got:?}"))
    })
    .collect();
    app.unlisten(id);
    set_listening(false);
    // Wait until the main thread has given the keys back.
    on_main(app, |_| ());
    HotkeyTest {
        responsive_while_loading,
        start_stop_overlap_ok,
        all_registered,
        dead_keys,
    }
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
        let (popups_ok, popups) = crate::smoke_popups::verify(&app);
        let (recovery_ok, recovery) = crate::smoke_recovery::verify_resume(&app);
        // Compact mode and back: same size as before, checked for protection below.
        let height = |app: &AppHandle| {
            on_main(app, |a| {
                let w = a.get_webview_window(WINDOW)?;
                Some(w.outer_size().ok()?.height as f64 / w.scale_factor().ok()?)
            })
            .flatten()
            .unwrap_or(0.0)
        };
        let compact = |h: Option<f64>| {
            let ok = on_main(&app, move |a| crate::apply_compact(a, h).is_ok()) == Some(true);
            std::thread::sleep(Duration::from_millis(300));
            (
                ok,
                height(&app),
                window_state(&app).1 == Some(EXCLUDE_FROM_CAPTURE),
            )
        };
        let full_height = height(&app);
        let low = compact(Some(44.0));
        let back = compact(None);
        let compact_ok = low.0
            && back.0
            && low.2
            && back.2
            && (low.1 - 44.0).abs() < 2.0
            && (back.1 - full_height).abs() < 2.0;
        // Exercise the other style change the app makes (click-through), so the
        // Alt+Tab check below also covers styles rewritten after startup.
        let _ = crate::apply_click_through(&app, true);
        let _ = crate::apply_click_through(&app, false);
        std::thread::sleep(Duration::from_millis(200));

        let keys = verify_meeting_hotkeys(&app);
        let keys_ok = keys.responsive_while_loading
            && keys.start_stop_overlap_ok
            && keys.all_registered
            && keys.dead_keys.is_empty();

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
        let screen = match crate::screen::capture("", 100, 100) {
            Ok(img) => format!("ok {}x{}", img.width, img.height),
            Err(e) => format!("error: {e}"),
        };

        // Checked after the exclusion test, which toggles protection, to
        // confirm the window ends up visible and protected again.
        let (visible, affinity, tool_window) = window_state(&app);
        let excluded = affinity == Some(EXCLUDE_FROM_CAPTURE);
        let exclusion_ok = exclusion.as_ref().map(|e| e.verified).unwrap_or(false);
        // The start alone writes a few lines (#39).
        let log_written = std::fs::metadata(state.log.dir().join("app.log")).is_ok_and(|m| m.len() > 0);
        let passed = frontend_ready
            && log_written
            && visible
            && excluded
            && tool_window
            && registered == expected
            && exclusion_ok
            && popups_ok
            && recovery_ok
            && compact_ok
            && keys_ok;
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
            "popups": popups,
            "crashRecovery": recovery,
            "compactMode": { "ok": compact_ok, "heights": [full_height, low.1, back.1] },
            "hotkeysRegistered": registered,
            "meetingHotkeys": {
                "responsiveWhileLoading": keys.responsive_while_loading,
                "startStopOverlapOk": keys.start_stop_overlap_ok,
                "allRegistered": keys.all_registered,
                "deadKeys": keys.dead_keys,
            },
            "displayMirrored": crate::mirror::status(),
            "screenCapture": screen,
            "monitors": crate::screen::list().unwrap_or_default(),
            "logWritten": log_written,
            "secondsToReady": start.elapsed().as_secs_f32(),
        });
        let _ = std::fs::write(&report, serde_json::to_string_pretty(&body).unwrap_or_default());
        app.exit(if passed { 0 } else { 1 });
    });
}
