//! Platform-independent core of the AI overlay assistant.
//!
//! Everything here is plain Rust with no Tauri or Windows dependency, so it can
//! be unit tested on any OS. The Tauri app (`src-tauri/src`) wires these pieces
//! to real devices, windows and events.

pub mod accuracy;
pub mod answer_bank;
pub mod deepgram;
pub mod document;
pub mod dsp;
pub mod knowledge;
pub mod knowledge_search;
pub mod latency;
pub mod logs;
pub mod mirror;
pub mod models;
pub mod monitors;
pub mod net;
pub mod pending_secret;
pub mod recovery;
pub mod sealed_file;
pub mod settings;
pub mod stt;
pub mod stt_queue;
pub mod transcript_fix;
pub mod tuning;
pub mod vad;
pub mod vision;
#[cfg(feature = "whisper")]
pub mod whisper;
pub mod window_state;
