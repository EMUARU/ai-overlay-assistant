//! Engine-independent speech-to-text types.

use serde::Serialize;

/// Whose voice a transcript line belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Speaker {
    /// System audio (the other people in the meeting).
    Them,
    /// The user's microphone.
    Me,
}

/// One recognised piece of speech.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub text: String,
    /// `false` while the engine may still revise this text.
    pub is_final: bool,
    /// Seconds since the stream began. `start + duration` is where the speech
    /// ended (used for latency, #36). `duration` is the audio the engine
    /// processed; for Whisper it includes the VAD's trailing pause, so its
    /// `start` is shifted back by that pause (and can be slightly negative).
    pub start: f64,
    pub duration: f64,
    /// Local engines: seconds spent decoding this audio (for the real-time
    /// factor in the diagnostics panel, #36). `None` for cloud engines.
    #[serde(skip)]
    pub decode_secs: Option<f64>,
}

/// What an engine reports while running.
#[derive(Debug, Clone, PartialEq)]
pub enum SttEvent {
    Connected,
    Transcript(Transcript),
    /// The connection dropped; a new attempt starts after `delay_ms`.
    Reconnecting {
        attempt: u32,
        delay_ms: u64,
        reason: String,
    },
    /// A recoverable problem worth showing (one segment failed...).
    Error(String),
    /// Unrecoverable: the engine stopped (bad key, bad config...).
    Fatal(String),
    Stopped,
}
