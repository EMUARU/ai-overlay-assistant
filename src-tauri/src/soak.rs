//! Long-run test used by the scheduled CI job (#75, `scripts/soak.ts`): the
//! installed app listens for hours to recorded speech instead of a device.
//!
//! `OVERLAY_SOAK_AUDIO=<folder>`: play its WAV files (16 kHz mono, 16 bit),
//! in turns for the other side and the user, at normal speed.
//! `OVERLAY_SOAK_REPORT=<file>`: start listening, and write what has been
//! recognised so far into the file every few seconds. The script measures the
//! memory from outside and ends the app.

use crate::audio::{CaptureHandle, LevelMeter};
use crate::AppState;
use overlay_core::latency::SampleClock;
use overlay_core::stt::Speaker;
use overlay_core::tuning::{apply_gain, Tuning};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Listener, Manager};
use tokio::sync::mpsc;

const RATE: usize = 16_000;
/// 10 ms, like a sound card.
const CHUNK: usize = RATE / 100;
/// Between two clips; longer than the pause that ends a sentence.
const PAUSE: usize = RATE * 3 / 2;
/// Kept for the report.
const MAX_ERRORS: usize = 50;

pub fn audio_dir() -> Option<PathBuf> {
    std::env::var_os("OVERLAY_SOAK_AUDIO").map(PathBuf::from)
}

/// Samples of a 16-bit WAV file: whatever follows its `data` header.
fn read_wav(path: &Path) -> Result<Vec<f32>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let at = bytes
        .windows(4)
        .position(|w| w == b"data")
        .ok_or("not a WAV file")?;
    let data = bytes.get(at + 8..).ok_or("not a WAV file")?;
    Ok(data
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0)
        .collect())
}

/// One round: every clip once, silent where it is the other one's turn.
fn round(clips: &[Vec<f32>], speaker: Speaker) -> Vec<f32> {
    let mut out = Vec::new();
    for (i, clip) in clips.iter().enumerate() {
        if (i % 2 == 0) == (speaker == Speaker::Them) {
            out.extend(clip);
        } else {
            out.resize(out.len() + clip.len(), 0.0);
        }
        out.resize(out.len() + PAUSE, 0.0);
    }
    out
}

/// Stands in for a sound device.
pub fn play(
    dir: &Path,
    speaker: Speaker,
    tx: mpsc::Sender<Vec<f32>>,
    clock: SampleClock,
    tuning: Arc<Tuning>,
    mut on_level: impl FnMut(f32) + Send + 'static,
) -> Result<CaptureHandle, String> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|f| Some(f.ok()?.path()))
        .filter(|p| p.extension().is_some_and(|e| e == "wav"))
        .collect();
    files.sort();
    let clips = files.iter().map(|f| read_wav(f)).collect::<Result<Vec<_>, _>>()?;
    let samples = round(&clips, speaker);
    if samples.is_empty() {
        return Err(format!("no WAV files in {}", dir.display()));
    }
    let (stop, stopped) = channel::<()>();
    let thread = std::thread::spawn(move || {
        let mut meter = LevelMeter::default();
        let start = Instant::now();
        for (n, chunk) in (0u32..).zip(samples.chunks(CHUNK).cycle()) {
            // From the start, so that small delays do not add up.
            let due = start + Duration::from_millis(10) * n;
            let wait = due.saturating_duration_since(Instant::now());
            if stopped.recv_timeout(wait) != Err(RecvTimeoutError::Timeout) {
                return;
            }
            let mut out = chunk.to_vec();
            apply_gain(&mut out, tuning.gain.get());
            meter.push(&out, &mut on_level);
            if tx.try_send(out).is_ok() {
                clock.record(chunk.len(), Instant::now());
            }
        }
    });
    Ok(CaptureHandle::new(stop, thread))
}

#[derive(Default)]
struct Heard {
    lines: u32,
    last: Option<Instant>,
    /// The longest time without a new line.
    longest_gap: Duration,
    starts: u32,
    errors: Vec<String>,
}

pub fn spawn(app: AppHandle, report: PathBuf) {
    let heard = Arc::new(Mutex::new(Heard::default()));
    let on = heard.clone();
    app.listen("transcript", move |e| {
        let v: Value = serde_json::from_str(e.payload()).unwrap_or_default();
        if v["isFinal"] == true && v["text"].as_str().is_some_and(|t| !t.is_empty()) {
            let mut h = on.lock().expect("heard");
            let now = Instant::now();
            h.longest_gap = h.longest_gap.max(h.last.map_or(Duration::ZERO, |l| now - l));
            h.last = Some(now);
            h.lines += 1;
        }
    });
    let on = heard.clone();
    // More than one start = the app found recognition stuck and restarted it.
    app.listen("listening-starting", move |_| {
        on.lock().expect("heard").starts += 1
    });
    let on = heard.clone();
    app.listen("stt-status", move |e| {
        let v: Value = serde_json::from_str(e.payload()).unwrap_or_default();
        if !matches!(v["state"].as_str(), Some("connected" | "stopped")) {
            let mut h = on.lock().expect("heard");
            // Not without a limit: this must not be what makes the memory grow.
            if h.errors.len() < MAX_ERRORS {
                h.errors.push(v.to_string());
            }
        }
    });
    std::thread::spawn(move || {
        let start = Instant::now();
        while !app.state::<AppState>().frontend_ready.load(Ordering::SeqCst) {
            if start.elapsed() > Duration::from_secs(60) {
                return app.exit(1);
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        if let Err(e) = crate::start_listening_inner(&app, false, false) {
            heard.lock().expect("heard").errors.push(e);
        }
        let saved = app
            .path()
            .app_local_data_dir()
            .unwrap_or_default()
            .join("recovery/meeting.bin");
        loop {
            // The page writes this file, so its age shows that the page is alive.
            let page_saved = std::fs::metadata(&saved)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok());
            let body = {
                let h = heard.lock().expect("heard");
                let since = h.last.unwrap_or(start).elapsed();
                json!({
                    "lines": h.lines,
                    "secondsSinceLine": since.as_secs_f32(),
                    "longestGap": h.longest_gap.max(since).as_secs_f32(),
                    "secondsSincePageSaved": page_saved.map(|d| d.as_secs_f32()),
                    "starts": h.starts,
                    "errors": h.errors,
                })
            };
            // Renamed into place: the script never reads half a file.
            let temp = report.with_extension("tmp");
            if std::fs::write(&temp, body.to_string()).is_ok() {
                let _ = std::fs::rename(&temp, &report);
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speakers_take_turns() {
        let clips = [vec![1.0; 10], vec![0.5; 20]];
        let (them, me) = (round(&clips, Speaker::Them), round(&clips, Speaker::Me));
        assert_eq!(them.len(), 30 + 2 * PAUSE);
        assert_eq!(them.len(), me.len());
        assert!(them.iter().zip(&me).all(|(a, b)| *a == 0.0 || *b == 0.0));
        assert_eq!(them.iter().sum::<f32>(), 10.0);
        assert_eq!(me.iter().sum::<f32>(), 10.0);
    }

    #[test]
    fn reads_the_speech_clips() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("crates/overlay-core/tests/fixtures/speech");
        let samples = read_wav(&dir.join("zh-1.wav")).unwrap();
        assert!(samples.len() > 4 * RATE);
        assert!(samples.iter().any(|s| s.abs() > 0.05));
    }
}
