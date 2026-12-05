//! Speech-to-text (placeholder).
//!
//! Options to evaluate:
//! - Local: `whisper-rs` (whisper.cpp) — private, no API cost, needs a model file.
//! - Cloud streaming STT (e.g. Deepgram, AssemblyAI, Azure Speech) — lower latency.
//!
//! Each finished sentence should be sent to the UI with
//! `app.emit("transcript", text)` (requires `use tauri::Emitter;`).

#![allow(dead_code)]

use tauri::AppHandle;

/// Transcribe one chunk of 16 kHz mono f32 PCM. Returns recognized text, if any.
pub fn transcribe_chunk(_app: &AppHandle, _pcm: &[f32]) -> Option<String> {
    // TODO: run the chosen STT engine.
    None
}
