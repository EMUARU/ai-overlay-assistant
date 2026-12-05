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
        // whisper.cpp drops a segment as non-speech only when the no-speech
        // probability is high *and* the decode is unconfident (OpenAI's rule).
        // The no-speech probability alone is unreliable (an initial prompt or
        // the turbo model inflate it), so it must not be used on its own.
        params.set_no_speech_thold(0.6);
        params.set_logprob_thold(-1.0);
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
            if let Ok(s) = segment.to_str_lossy() {
                let s = s.trim();
                if !is_hallucination(s) {
                    text.push_str(s);
                }
            }
        }
        Ok(crate::deepgram::tidy_cjk_spacing(&text))
    }
}

/// Phrases Whisper is known to invent on music, noise or silence (learned from
/// video subtitles). A segment that is only one of these is dropped.
pub fn is_hallucination(s: &str) -> bool {
    const PHRASES: &[&str] = &[
        "字幕由Amara.org社群提供",
        "字幕由Amara.org社区提供",
        "請不吝點贊訂閱轉發打賞支持明鏡與點點欄目",
        "请不吝点赞订阅转发打赏支持明镜与点点栏目",
        "謝謝觀看",
        "谢谢观看",
        "感謝收看",
        "感谢收看",
        "訂閱",
        "Thank you for watching",
        "Thanks for watching",
        "以下是繁體中文的逐字稿",
        "以下是简体中文的逐字稿",
    ];
    fn norm(s: &str) -> String {
        s.chars()
            .filter(|c| !c.is_whitespace() && !matches!(c, '。' | '，' | '！' | '!' | '.' | ',' | '、' | '…'))
            .collect::<String>()
            .to_lowercase()
    }
    let n = norm(s);
    !n.is_empty() && PHRASES.iter().any(|p| norm(p) == n)
}

/// Shown on the transcript while an utterance is being transcribed.
pub const TRANSCRIBING: &str = "（辨識中…）";

/// Blocking loop: read audio until the channel closes, emit one final
/// transcript per detected utterance. Run it on a dedicated thread.
///
/// Segmentation runs on its own thread so the audio channel keeps draining
/// while an utterance is being transcribed; otherwise a slow model would let
/// the capture side drop audio. Finished utterances queue up without limit.
pub fn run_blocking(
    engine: &WhisperEngine,
    mut audio: tokio::sync::mpsc::Receiver<Vec<f32>>,
    mut on_event: impl FnMut(SttEvent),
) {
    on_event(SttEvent::Connected);
    let (seg_tx, seg_rx) = std::sync::mpsc::channel::<(Vec<f32>, usize)>();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let mut segmenter = Segmenter::new(VadConfig::default());
            let mut consumed = 0usize;
            while let Some(chunk) = audio.blocking_recv() {
                consumed += chunk.len();
                for seg in segmenter.push(&chunk) {
                    if seg_tx.send((seg, consumed)).is_err() {
                        return;
                    }
                }
            }
            if let Some(seg) = segmenter.flush() {
                let _ = seg_tx.send((seg, consumed));
            }
        });
        let mut slow_segments = 0u32;
        let mut warned_slow = false;
        for (seg, end) in seg_rx {
            let duration = seg.len() as f64 / 16_000.0;
            let start = end.saturating_sub(seg.len()) as f64 / 16_000.0;
            // Visible feedback: speech was heard and is being transcribed.
            on_event(SttEvent::Transcript(Transcript {
                text: TRANSCRIBING.into(),
                is_final: false,
                start,
                duration,
            }));
            let began = std::time::Instant::now();
            let result = engine.transcribe(&seg);
            // A final (even an empty one) replaces the "transcribing" line.
            let text = match result {
                Ok(text) => text,
                Err(e) => {
                    on_event(SttEvent::Error(e));
                    String::new()
                }
            };
            on_event(SttEvent::Transcript(Transcript {
                text,
                is_final: true,
                start,
                duration,
            }));
            // Falling behind real time: the transcript would lag more and more.
            if began.elapsed().as_secs_f64() > duration.max(1.0) * 1.5 {
                slow_segments += 1;
            } else {
                slow_segments = 0;
            }
            if slow_segments >= 2 && !warned_slow {
                warned_slow = true;
                on_event(SttEvent::Error(
                    "這台電腦跑目前的 Whisper 模型太慢，逐字稿會越來越延遲。建議改用較小的模型（small / base）或 Deepgram".into(),
                ));
            }
        }
    });
    on_event(SttEvent::Stopped);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_hallucinations_are_dropped() {
        assert!(is_hallucination("字幕由Amara.org社群提供"));
        assert!(is_hallucination(" 謝謝觀看。"));
        assert!(is_hallucination("Thanks for watching!"));
        assert!(!is_hallucination("謝謝觀看我們的產品介紹，接下來是價格"));
        assert!(!is_hallucination("你為什麼想換工作"));
        assert!(!is_hallucination(""));
    }

    #[test]
    fn language_mapping() {
        assert_eq!(language_params("zh-TW").0, Some("zh"));
        assert!(language_params("zh-TW").1.unwrap().contains("繁體"));
        assert_eq!(language_params("multi"), (None, None));
        assert_eq!(language_params("en"), (Some("en"), None));
    }
}
