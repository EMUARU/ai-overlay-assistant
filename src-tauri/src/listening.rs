//! A listening session: audio capture -> STT engine -> events to the UI.

use crate::audio::{self, CaptureHandle};
use crate::secrets::{self, SecretName};
use overlay_core::deepgram::{self, Backoff, DeepgramConfig};
use overlay_core::latency::SampleClock;
use overlay_core::logs::LevelSummary;
use overlay_core::settings::{Settings, SttEngine};
use overlay_core::stt::{Speaker, SttEvent};
use overlay_core::tuning::Tuning;
use serde::Serialize;
use std::path::Path;
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tracing::{debug, error, info, info_span, warn, Instrument};

/// Live gain and sensitivity for both speakers, shared with running sessions
/// so a settings change applies without restarting.
#[derive(Debug, Default)]
pub struct Tunings {
    pub them: std::sync::Arc<Tuning>,
    pub me: std::sync::Arc<Tuning>,
}

impl Tunings {
    pub fn get(&self, speaker: Speaker) -> std::sync::Arc<Tuning> {
        match speaker {
            Speaker::Them => self.them.clone(),
            Speaker::Me => self.me.clone(),
        }
    }

    pub fn apply(&self, settings: &Settings) {
        self.them.apply(settings, Speaker::Them);
        self.me.apply(settings, Speaker::Me);
    }
}

/// Audio chunks buffered between capture and STT (~10 s at 10 ms chunks).
const CHANNEL_CAPACITY: usize = 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPayload {
    pub speaker: Speaker,
    pub text: String,
    pub is_final: bool,
    pub start: f64,
    pub duration: f64,
    /// Finals: milliseconds from the end of this speech to now (#36).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u32>,
    /// Local engines: milliseconds spent decoding (real-time factor, #36).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decode_ms: Option<u32>,
    /// From a mock interview (#19). The engine's last words come after the
    /// session has stopped, so the UI can't tell by its own state.
    pub practice: bool,
}

/// RMS level (0..1) of captured audio, every 100 ms per speaker.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLevelPayload {
    pub speaker: Speaker,
    pub level: f32,
    /// Speech-detection threshold in use (local Whisper); 0 = none.
    pub threshold: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SttStatusPayload {
    pub speaker: Speaker,
    /// connected | reconnecting | error | fatal | stopped
    pub state: &'static str,
    pub message: String,
}

pub struct Session {
    // Dropping the captures closes the audio channels; the engines then
    // flush their last results and stop on their own.
    _captures: Vec<CaptureHandle>,
}

fn emit_event(app: &AppHandle, speaker: Speaker, event: SttEvent) {
    emit_timed(app, speaker, event, None, false);
}

/// What the log keeps of an engine's events: never the words (#39).
fn log_event(speaker: Speaker, event: &SttEvent, latency_ms: Option<u32>) {
    match event {
        SttEvent::Transcript(t) if t.is_final => debug!(
            ?speaker,
            chars = t.text.chars().count(),
            seconds = t.duration,
            decode_seconds = t.decode_secs,
            latency_ms,
            "transcript"
        ),
        SttEvent::Transcript(_) => {}
        SttEvent::Connected => info!(?speaker, "engine connected"),
        SttEvent::Reconnecting {
            attempt,
            delay_ms,
            reason,
        } => warn!(?speaker, attempt, delay_ms, "engine reconnecting: {reason}"),
        SttEvent::Error(e) => warn!(?speaker, "engine or device: {e}"),
        SttEvent::Fatal(e) => error!(?speaker, "engine gave up: {e}"),
        SttEvent::Stopped => info!(?speaker, "engine stopped"),
    }
}

/// Like `emit_event`, and measures how late final transcripts are (#36).
fn emit_timed(
    app: &AppHandle,
    speaker: Speaker,
    event: SttEvent,
    clock: Option<&SampleClock>,
    practice: bool,
) {
    let latency_ms = match &event {
        SttEvent::Transcript(t) if t.is_final => {
            clock.and_then(|c| c.latency_ms(t.start, t.duration, Instant::now()))
        }
        _ => None,
    };
    log_event(speaker, &event, latency_ms);
    let status = |state: &'static str, message: String| SttStatusPayload {
        speaker,
        state,
        message,
    };
    let _ = match event {
        SttEvent::Transcript(t) => app.emit(
            "transcript",
            TranscriptPayload {
                speaker,
                latency_ms,
                decode_ms: t.decode_secs.map(|s| (s * 1000.0).round() as u32),
                text: t.text,
                is_final: t.is_final,
                start: t.start,
                duration: t.duration,
                practice,
            },
        ),
        SttEvent::Connected => app.emit("stt-status", status("connected", String::new())),
        SttEvent::Reconnecting {
            attempt,
            delay_ms,
            reason,
        } => app.emit(
            "stt-status",
            status(
                "reconnecting",
                format!(
                    "{reason}（第 {attempt} 次重試，{} 秒後）",
                    delay_ms.div_ceil(1000)
                ),
            ),
        ),
        SttEvent::Error(e) => app.emit("stt-status", status("error", e)),
        SttEvent::Fatal(e) => app.emit("stt-status", status("fatal", e)),
        SttEvent::Stopped => app.emit("stt-status", status("stopped", String::new())),
    };
}

#[cfg(feature = "whisper")]
pub type WhisperCache = std::sync::Mutex<
    Option<(
        overlay_core::settings::WhisperModel,
        String,
        bool,
        std::sync::Arc<overlay_core::whisper::WhisperEngine>,
    )>,
>;
#[cfg(not(feature = "whisper"))]
pub type WhisperCache = std::sync::Mutex<Option<()>>;

/// Capture only to show level meters (setup wizard, F9.15): no STT engine,
/// so it costs nothing and needs no key or model. The devices are passed in
/// because the wizard tests them before writing them to the settings.
pub fn start_meter(
    app: &AppHandle,
    output_device: &str,
    input_device: Option<&str>,
    tunings: &Tunings,
) -> Result<Vec<CaptureHandle>, String> {
    let mut wanted = vec![(Speaker::Them, output_device)];
    if let Some(input) = input_device {
        wanted.push((Speaker::Me, input));
    }
    let mut captures = Vec::new();
    for (speaker, device) in wanted {
        // Nobody reads the audio: chunks are dropped by `try_send`.
        let (tx, _) = mpsc::channel::<Vec<f32>>(1);
        let level_app = app.clone();
        let err_app = app.clone();
        let capture = audio::start(
            speaker,
            device,
            tx,
            overlay_core::latency::SampleClock::new(),
            tunings.get(speaker),
            move |e| emit_event(&err_app, speaker, SttEvent::Error(e)),
            move |level| {
                let _ = level_app.emit(
                    "audio-level",
                    AudioLevelPayload {
                        speaker,
                        level,
                        threshold: 0.0,
                    },
                );
            },
        )
        .map_err(|e| format!("{}：{e}", speaker_label(speaker)))?;
        if let Some(w) = &capture.warning {
            emit_event(app, speaker, SttEvent::Error(w.clone()));
        }
        captures.push(capture);
    }
    Ok(captures)
}

fn speaker_label(speaker: Speaker) -> &'static str {
    if speaker == Speaker::Them {
        "系統聲音"
    } else {
        "麥克風"
    }
}

/// Start capturing and transcribing according to `settings`.
pub fn start(
    app: &AppHandle,
    settings: &Settings,
    models_dir: &Path,
    whisper_cache: &WhisperCache,
    tunings: &Tunings,
    mic_only: bool,
) -> Result<Session, String> {
    let speakers = match (mic_only, settings.capture_mic) {
        (true, _) => vec![Speaker::Me],
        (false, true) => vec![Speaker::Them, Speaker::Me],
        (false, false) => vec![Speaker::Them],
    };

    let session = info_span!("listening", engine = ?settings.stt_engine);
    let _in_session = session.enter();
    info!(?speakers, language = settings.stt_language, "starting");

    // Validate the engine before opening any device.
    enum Engine {
        Deepgram(Box<DeepgramConfig>),
        #[cfg(feature = "whisper")]
        Whisper(std::sync::Arc<overlay_core::whisper::WhisperEngine>),
    }
    let engine = match settings.stt_engine {
        SttEngine::Deepgram => {
            let key = secrets::get(SecretName::Deepgram).ok_or("尚未設定 Deepgram 金鑰（設定 → 金鑰）")?;
            let mut cfg = DeepgramConfig::new(key, &settings.deepgram_model, &settings.stt_language);
            cfg.proxy = crate::proxy_config(settings)?;
            Engine::Deepgram(Box::new(cfg))
        }
        SttEngine::Whisper => {
            #[cfg(feature = "whisper")]
            {
                use overlay_core::models;
                let model = settings.whisper_model;
                if !models::is_installed(models_dir, model) {
                    return Err("尚未下載 Whisper 模型（設定 → 語音辨識）".into());
                }
                let mut cache = whisper_cache.lock().map_err(|_| "Whisper 快取損毀")?;
                let gpu = settings.whisper_gpu;
                let reuse = matches!(&*cache, Some((m, lang, g, _))
                    if *m == model && *lang == settings.stt_language && *g == gpu);
                if !reuse {
                    // Drop the cached model before loading another. A worker of
                    // the previous session that is still transcribing keeps its
                    // own reference, so both models can briefly share memory /
                    // VRAM until that worker finishes its current utterance.
                    *cache = None;
                    let began = Instant::now();
                    let e = overlay_core::whisper::WhisperEngine::load(
                        &models::path_in(models_dir, model),
                        &settings.stt_language,
                        gpu,
                    )?;
                    info!(?model, seconds = began.elapsed().as_secs_f32(), backend = %e.backend(), "model loaded");
                    *cache = Some((model, settings.stt_language.clone(), gpu, std::sync::Arc::new(e)));
                }
                Engine::Whisper(
                    cache
                        .as_ref()
                        .map(|(_, _, _, e)| e.clone())
                        .expect("cache filled above"),
                )
            }
            #[cfg(not(feature = "whisper"))]
            {
                let _ = (models_dir, whisper_cache);
                return Err("這個版本沒有內建本機 Whisper".into());
            }
        }
    };

    let mut captures = Vec::new();
    // Shared by this session's two Whisper workers only: a worker of an
    // earlier session that is still finishing has its own (ADR / F4b.10).
    #[cfg(feature = "whisper")]
    let gate = std::sync::Arc::new(overlay_core::stt_queue::PriorityGate::new());
    for speaker in speakers {
        let (tx, rx) = mpsc::channel::<Vec<f32>>(CHANNEL_CAPACITY);
        let err_app = app.clone();
        let level_app = app.clone();
        let device = if speaker == Speaker::Them {
            &settings.output_device
        } else {
            &settings.input_device
        };
        let tuning = tunings.get(speaker);
        // When each chunk handed to the engine was captured (#36).
        let clock = SampleClock::new();
        let level_tuning = tuning.clone();
        let mut levels = LevelSummary::default();
        // A new session (maybe Deepgram) starts with no threshold until the
        // Whisper segmenter publishes one.
        tuning.threshold.set(0.0);
        let capture = audio::start(
            speaker,
            device,
            tx,
            clock.clone(),
            tuning.clone(),
            move |e| emit_event(&err_app, speaker, SttEvent::Error(e)),
            move |level| {
                let threshold = level_tuning.threshold.get();
                if let Some((average, highest)) = levels.push(level) {
                    info!(average, highest, threshold, "sound in the last 30 s");
                }
                let _ = level_app.emit(
                    "audio-level",
                    AudioLevelPayload {
                        speaker,
                        level,
                        threshold,
                    },
                );
            },
        )
        .map_err(|e| format!("{}：{e}", speaker_label(speaker)))?;
        if let Some(w) = &capture.warning {
            emit_event(app, speaker, SttEvent::Error(w.clone()));
        }
        let ev_app = app.clone();
        let span = info_span!("stt", ?speaker);
        // Engine times count the samples sent through `tx` (Deepgram re-bases
        // them across reconnects); `clock` maps them back to capture time.
        let clock = Some(clock);
        match &engine {
            Engine::Deepgram(cfg) => {
                let cfg = (**cfg).clone();
                tauri::async_runtime::spawn(
                    async move {
                        deepgram::run(
                            cfg,
                            rx,
                            move |e| emit_timed(&ev_app, speaker, e, clock.as_ref(), mic_only),
                            Backoff::default(),
                        )
                        .await;
                    }
                    .instrument(span),
                );
            }
            #[cfg(feature = "whisper")]
            Engine::Whisper(engine) => {
                let engine = engine.clone();
                let gate = gate.clone();
                let tuning = tuning.clone();
                std::thread::Builder::new()
                    .name(format!("whisper-{speaker:?}"))
                    .spawn(move || {
                        let _in_stt = span.enter();
                        let backend = engine.backend().to_string();
                        // The other side's words drive auto-answer: they go first.
                        let high_priority = speaker == Speaker::Them;
                        overlay_core::whisper::run_blocking(
                            &engine,
                            rx,
                            &gate,
                            high_priority,
                            &tuning,
                            move |e| {
                                match e {
                                    // Tell the UI where Whisper runs (GPU name or CPU).
                                    SttEvent::Connected => {
                                        info!(backend, "engine ready");
                                        let _ = ev_app.emit(
                                            "stt-status",
                                            SttStatusPayload {
                                                speaker,
                                                state: "connected",
                                                message: backend.clone(),
                                            },
                                        );
                                    }
                                    e => emit_timed(&ev_app, speaker, e, clock.as_ref(), mic_only),
                                }
                            },
                        )
                    })
                    .map_err(|e| e.to_string())?;
            }
        }
        captures.push(capture);
    }
    Ok(Session { _captures: captures })
}
