//! Local speech-to-text with whisper.cpp (feature `whisper`).
//!
//! Whisper transcribes whole utterances, so audio is first cut into segments
//! by the energy VAD, then each segment is transcribed on the calling thread.

use crate::stt::{SttEvent, Transcript};
use crate::vad::{Segmenter, VadConfig};
use std::path::Path;
use std::sync::Mutex;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState};

/// Map the app's language setting to Whisper's language code and an initial
/// prompt. The prompt nudges Chinese output to the right script.
pub fn language_params(stt_language: &str) -> (Option<&'static str>, Option<&'static str>) {
    match stt_language {
        "zh-TW" => (Some("zh"), Some("以下是繁體中文的逐字稿。")),
        "zh-CN" => (Some("zh"), Some("以下是简体中文的逐字稿。")),
        "en" => (Some("en"), None),
        "ja" => (Some("ja"), None),
        "ko" => (Some("ko"), None),
        _ => (None, None), // "multi": auto-detect per segment
    }
}

pub struct WhisperEngine {
    // Field order matters: the state must drop before the context.
    state: Mutex<WhisperState>,
    _ctx: WhisperContext,
    language: Option<&'static str>,
    prompt: Option<&'static str>,
    threads: i32,
}

impl WhisperEngine {
    pub fn load(model_path: &Path, stt_language: &str) -> Result<Self, String> {
        let path = model_path.to_str().ok_or("模型路徑含有無法處理的字元")?;
        let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
            .map_err(|e| format!("無法載入 Whisper 模型：{e}"))?;
        let state = ctx
            .create_state()
            .map_err(|e| format!("無法初始化 Whisper：{e}"))?;
        let (language, prompt) = language_params(stt_language);
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8) as i32)
            .unwrap_or(4);
        Ok(Self {
            state: Mutex::new(state),
            _ctx: ctx,
            language,
            prompt,
            threads,
        })
    }

    /// Transcribe one utterance of 16 kHz mono audio.
    pub fn transcribe(&self, samples: &[f32]) -> Result<String, String> {
        // Whisper needs at least one second of input; pad short clips with silence.
        let mut padded;
        let audio = if samples.len() < 16_000 {
            padded = samples.to_vec();
            padded.resize(16_100, 0.0);
            &padded[..]
        } else {
            samples
        };
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(self.language);
        if let Some(p) = self.prompt {
            params.set_initial_prompt(p);
        }
        params.set_n_threads(self.threads);
        params.set_no_context(true);
        params.set_suppress_blank(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);

        let mut state = self.state.lock().map_err(|_| "Whisper 狀態損毀")?;
        state
            .full(params, audio)
            .map_err(|e| format!("Whisper 辨識失敗：{e}"))?;
        let mut text = String::new();
        for segment in state.as_iter() {
            // Skip segments Whisper itself thinks are not speech; this is where
            // hallucinations on silence or music come from.
            if segment.no_speech_probability() > 0.6 {
                continue;
            }
            if let Ok(s) = segment.to_str_lossy() {
                text.push_str(s.trim());
            }
        }
        Ok(crate::deepgram::tidy_cjk_spacing(&text))
    }
}

/// Blocking loop: read audio until the channel closes, emit one final
/// transcript per detected utterance. Run it on a dedicated thread.
pub fn run_blocking(
    engine: &WhisperEngine,
    mut audio: tokio::sync::mpsc::Receiver<Vec<f32>>,
    mut on_event: impl FnMut(SttEvent),
) {
    let mut segmenter = Segmenter::new(VadConfig::default());
    let mut consumed = 0usize;
    let emit = |seg: Vec<f32>, end: usize, on_event: &mut dyn FnMut(SttEvent)| {
        let duration = seg.len() as f64 / 16_000.0;
        let start = (end.saturating_sub(seg.len())) as f64 / 16_000.0;
        match engine.transcribe(&seg) {
            Ok(text) if !text.is_empty() => on_event(SttEvent::Transcript(Transcript {
                text,
                is_final: true,
                start,
                duration,
            })),
            Ok(_) => {}
            Err(e) => on_event(SttEvent::Error(e)),
        }
    };
    on_event(SttEvent::Connected);
    while let Some(chunk) = audio.blocking_recv() {
        consumed += chunk.len();
        for seg in segmenter.push(&chunk) {
            emit(seg, consumed, &mut on_event);
        }
    }
    if let Some(seg) = segmenter.flush() {
        emit(seg, consumed, &mut on_event);
    }
    on_event(SttEvent::Stopped);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_mapping() {
        assert_eq!(language_params("zh-TW").0, Some("zh"));
        assert!(language_params("zh-TW").1.unwrap().contains("繁體"));
        assert_eq!(language_params("multi"), (None, None));
        assert_eq!(language_params("en"), (Some("en"), None));
    }
}
