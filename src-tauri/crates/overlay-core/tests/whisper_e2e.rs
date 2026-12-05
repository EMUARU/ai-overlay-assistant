//! Real transcription with a real model (feature `whisper`).
//!
//! Needs `WHISPER_TEST_MODEL` (e.g. ggml-tiny.en.bin) and `WHISPER_TEST_WAV`
//! (whisper.cpp's samples/jfk.wav). CI downloads both; locally the test is
//! skipped when they are not set.
#![cfg(feature = "whisper")]

use overlay_core::dsp::MonoResampler;
use overlay_core::stt::SttEvent;
use overlay_core::stt_queue::PriorityGate;
use overlay_core::tuning::Tuning;
use overlay_core::whisper::{run_blocking, WhisperEngine};

fn inputs() -> Option<(String, String)> {
    Some((
        std::env::var("WHISPER_TEST_MODEL").ok()?,
        std::env::var("WHISPER_TEST_WAV").ok()?,
    ))
}

fn load_wav(path: &str) -> (u32, u16, Vec<f32>) {
    let mut r = hound::WavReader::open(path).unwrap();
    let spec = r.spec();
    let samples = r.samples::<i16>().map(|s| s.unwrap() as f32 / 32768.0).collect();
    (spec.sample_rate, spec.channels, samples)
}

#[test]
fn transcribes_sample_through_vad_pipeline() {
    pipeline(true);
}

/// The mic worker (low priority) still runs when the other side is quiet.
#[test]
fn low_priority_worker_transcribes_when_idle() {
    pipeline(false);
}

fn pipeline(high_priority: bool) {
    let Some((model, wav)) = inputs() else {
        eprintln!("skipped: WHISPER_TEST_MODEL / WHISPER_TEST_WAV not set");
        return;
    };
    let engine = WhisperEngine::load(model.as_ref(), "en", true).unwrap();
    let (rate, channels, samples) = load_wav(&wav);

    // Feed it like the live pipeline does: device-rate chunks -> 16 kHz -> VAD,
    // from a separate thread (the sample is longer than the channel holds).
    let (tx, rx) = tokio::sync::mpsc::channel(1024);
    let feeder = std::thread::spawn(move || {
        let mut resampler = MonoResampler::new(rate, channels);
        for chunk in samples.chunks(rate as usize / 100 * channels as usize) {
            tx.blocking_send(resampler.process(chunk)).unwrap();
        }
        tx.blocking_send(vec![0.0; 16_000]).unwrap(); // trailing silence
    });

    let mut text = String::new();
    let mut interim_before_final = 0;
    run_blocking(
        &engine,
        rx,
        &PriorityGate::new(),
        high_priority,
        &Tuning::default().min_rms,
        |e| match e {
            SttEvent::Transcript(t) if t.is_final => {
                text.push_str(&t.text);
                text.push(' ');
            }
            SttEvent::Transcript(t) => {
                assert_eq!(t.text, overlay_core::whisper::TRANSCRIBING);
                interim_before_final += 1;
            }
            SttEvent::Error(e) => panic!("unexpected error: {e}"),
            _ => {}
        },
    );
    assert!(interim_before_final >= 1, "no transcribing indicator was shown");
    feeder.join().unwrap();
    let lower = text.to_lowercase();
    assert!(lower.contains("ask not what your country"), "transcript: {text}");
}

/// Speed of the live parameters vs whisper.cpp's defaults on a short utterance
/// (what the VAD produces). Written to the CI job summary.
#[test]
fn live_params_are_faster_than_defaults() {
    let Some((model, wav)) = inputs() else {
        eprintln!("skipped: WHISPER_TEST_MODEL / WHISPER_TEST_WAV not set");
        return;
    };
    let (rate, channels, samples) = load_wav(&wav);
    let mut resampler = MonoResampler::new(rate, channels);
    let audio = resampler.process(&samples);
    // A 5 s utterance, the typical length of one spoken sentence chunk.
    let clip = &audio[..16_000 * 5];

    let time = |legacy: bool| {
        let mut engine = WhisperEngine::load(model.as_ref(), "en", true).unwrap();
        engine.legacy_params = legacy;
        engine.transcribe(clip).unwrap(); // warm-up
        let began = std::time::Instant::now();
        let mut text = String::new();
        for _ in 0..3 {
            text = engine.transcribe(clip).unwrap();
        }
        (began.elapsed().as_secs_f64() / 3.0, text)
    };
    let backend = WhisperEngine::load(model.as_ref(), "en", true)
        .unwrap()
        .backend()
        .to_string();
    let (legacy, legacy_text) = time(true);
    let (live, live_text) = time(false);
    let report = format!(
        "Whisper 5 s clip on {backend}: defaults {legacy:.2} s, live params {live:.2} s ({:.1}x)\n\ndefaults: {legacy_text}\n\nlive: {live_text}\n",
        legacy / live
    );
    eprintln!("{report}");
    if let Ok(path) = std::env::var("GITHUB_STEP_SUMMARY") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(path) {
            let _ = writeln!(f, "{report}");
        }
    }
    assert!(
        live_text.to_lowercase().contains("fellow americans"),
        "live transcript: {live_text}"
    );
    assert!(
        live < legacy,
        "live params should be faster: {live:.2} s vs {legacy:.2} s"
    );
}
