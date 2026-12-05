//! System audio capture (placeholder).
//!
//! Plan: capture what the speakers play (the other side of the meeting) with
//! WASAPI loopback on the default render device, resample to 16 kHz mono PCM,
//! and feed chunks to `stt::transcribe_chunk`.
//!
//! Candidate crates:
//! - `wasapi`: direct WASAPI bindings, supports loopback capture.
//! - `cpal`: on Windows, building an *input* stream on an *output* device
//!   gives loopback capture.
//!
//! Optionally also capture the microphone so your own voice is transcribed.

use tauri::AppHandle;

/// Start capturing system audio on a background thread.
/// Currently a no-op so the app runs end to end.
pub fn start_loopback_capture(app: AppHandle) {
    let _ = app;
    // TODO: spawn a thread, open WASAPI loopback, push PCM chunks to stt.
}
