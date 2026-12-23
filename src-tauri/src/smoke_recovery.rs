//! Part 3 of the launch self-test: a real crash, then a restart (#75).
//!
//! `OVERLAY_SMOKE_RECOVERY=crash`: one line arrives, and the process is killed
//! as soon as the page has saved it. `=resume` on the next start: the page must
//! offer that meeting and put it back.

use crate::{smoke, AppState, WINDOW};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

fn file(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_local_data_dir().unwrap_or_default();
    dir.join("recovery").join("meeting.bin")
}

fn wait(limit: u64, done: impl Fn() -> bool) -> bool {
    let start = Instant::now();
    while !done() {
        if start.elapsed() > Duration::from_secs(limit) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

pub fn step() -> String {
    std::env::var("OVERLAY_SMOKE_RECOVERY").unwrap_or_default()
}

/// Never returns to a normal exit when the meeting was saved.
pub fn crash(app: AppHandle) {
    std::thread::spawn(move || {
        let ready = || app.state::<AppState>().frontend_ready.load(Ordering::SeqCst);
        let line = json!({ "speaker": "them", "text": "smoke test", "isFinal": true, "start": 0.0, "duration": 1.0 });
        if wait(60, ready) && app.emit("transcript", line).is_ok() && wait(20, || file(&app).exists()) {
            std::process::abort();
        }
        app.exit(0); // the workflow expects a crash, so this fails it
    });
}

/// (ok, report). Choosing 接續上一場 puts the meeting back, and the page then
/// saves it again; with nothing put back it would delete the file instead.
pub fn verify_resume(app: &AppHandle) -> (bool, serde_json::Value) {
    if step() != "resume" {
        return (true, json!("skipped"));
    }
    let changed = || std::fs::metadata(file(app)).and_then(|m| m.modified()).ok();
    let before = changed();
    let clicked = smoke::on_main(app, |a| {
        let js = "document.querySelector('#resume:not([hidden]) #btn-resume')?.click()";
        a.get_webview_window(WINDOW).is_some_and(|w| w.eval(js).is_ok())
    }) == Some(true);
    let saved_again = wait(20, || changed().is_some_and(|t| Some(t) != before));
    let ok = before.is_some() && clicked && saved_again;
    (
        ok,
        json!({ "foundAfterCrash": before.is_some(), "restoredAndSavedAgain": saved_again }),
    )
}
