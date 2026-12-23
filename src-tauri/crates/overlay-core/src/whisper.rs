//! Local speech-to-text with whisper.cpp (feature `whisper`).
//!
//! Whisper transcribes whole utterances, so audio is first cut into segments
//! by the energy VAD, then each segment is transcribed on the calling thread.

use crate::stt::{SttEvent, Transcript};
use crate::stt_queue::{self, PriorityGate, Utterance};
use crate::transcript_fix::{self, RepeatFilter};
use crate::tuning::Tuning;
use crate::vad::{Segmenter, VadConfig};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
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
    /// App language setting ("zh-TW" output is converted to Traditional).
    stt_language: String,
    threads: i32,
    /// Where the model runs, for the UI ("GPU：…" / "CPU（n 執行緒）").
    backend: String,
    /// Benchmarks only: decode like whisper.cpp's defaults (full 30 s
    /// encoder window, temperature fallback) to measure the speed-up.
    #[doc(hidden)]
    pub legacy_params: bool,
}

/// Temperature of the one retry after a decoder loop.
const LOOP_RETRY_TEMPERATURE: f32 = 0.4;

/// Token limit for one decode: 25 tokens per second of audio plus slack, at
/// most whisper's own per-segment limit (half the 448-token text context).
/// Fast Chinese is ~6 characters a second and a rarer Traditional character
/// can take 2-3 byte-level tokens, so real speech stays well below this; only
/// a loop reaches it.
pub fn max_tokens_for(samples: usize) -> i32 {
    let secs = samples.div_ceil(16_000);
    (secs * 25 + 32).min(224) as i32
}

/// Encoder frames per second of audio (whisper's mel hop is 10 ms, the
/// encoder halves it).
const ENCODER_FRAMES_PER_SEC: usize = 50;
/// Never shrink the encoder window below ~10 s: very small windows make the
/// decoder repeat itself.
const MIN_AUDIO_CTX: usize = 512;
/// The model's full window (30 s).
const FULL_AUDIO_CTX: usize = 1500;

/// Encoder window (in frames) for a clip: the clip plus one second of slack,
/// rounded up to a multiple of 64, within [MIN_AUDIO_CTX, FULL_AUDIO_CTX].
/// Whisper always encodes a 30 s window by default; a 3 s utterance then costs
/// as much as a 30 s one. Encoding only what is there is what makes it keep
/// up with live speech on a CPU.
pub fn audio_ctx_for(samples: usize) -> i32 {
    let frames = (samples * ENCODER_FRAMES_PER_SEC).div_ceil(16_000) + ENCODER_FRAMES_PER_SEC;
    frames
        .div_ceil(64)
        .saturating_mul(64)
        .clamp(MIN_AUDIO_CTX, FULL_AUDIO_CTX) as i32
}

impl WhisperEngine {
    /// Load a model. With `use_gpu` (and a GPU build), whisper.cpp runs on the
    /// first GPU it finds and falls back to the CPU when there is none.
    pub fn load(model_path: &Path, stt_language: &str, use_gpu: bool) -> Result<Self, String> {
        let path = model_path.to_str().ok_or("模型路徑含有無法處理的字元")?;
        let mut ctx_params = WhisperContextParameters::default();
        ctx_params.use_gpu(use_gpu && cfg!(feature = "vulkan"));
        // Faster attention on the CPU; costs nothing in accuracy.
        ctx_params.flash_attn(true);
        let ctx = WhisperContext::new_with_params(path, ctx_params)
            .map_err(|e| format!("無法載入 Whisper 模型：{e}"))?;
        let state = ctx
            .create_state()
            .map_err(|e| format!("無法初始化 Whisper：{e}"))?;
        let (language, prompt) = language_params(stt_language);
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8) as i32)
            .unwrap_or(4);
        let gpu = if use_gpu && cfg!(feature = "vulkan") {
            first_gpu()
        } else {
            None
        };
        let backend = match gpu {
            Some(name) => format!("GPU：{name}"),
            None => format!("CPU（{threads} 執行緒）"),
        };
        Ok(Self {
            state: Mutex::new(state),
            _ctx: ctx,
            language,
            prompt,
            stt_language: stt_language.to_string(),
            threads,
            backend,
            legacy_params: false,
        })
    }

    /// Where the model runs, e.g. "GPU：NVIDIA GeForce RTX 3060" or "CPU（8 執行緒）".
    pub fn backend(&self) -> &str {
        &self.backend
    }

    /// Runs on a GPU.
    pub fn on_gpu(&self) -> bool {
        self.backend.starts_with("GPU")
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
        let first = self.decode(audio, 0.0)?;
        // Decoder loop ("跳針", common with the large models): decode once more
        // with some randomness, which usually breaks it; otherwise keep one
        // copy of the repeated phrase.
        let text = if transcript_fix::has_loop(&first) {
            match self.decode(audio, LOOP_RETRY_TEMPERATURE) {
                Ok(retry) if !transcript_fix::has_loop(&retry) && !retry.is_empty() => retry,
                _ => first,
            }
        } else {
            first
        };
        Ok(transcript_fix::tidy(
            &crate::deepgram::tidy_cjk_spacing(&text),
            &self.stt_language,
        ))
    }

    fn decode(&self, audio: &[f32], temperature: f32) -> Result<String, String> {
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_temperature(temperature);
        // A loop runs until the token limit: cap it at what this much speech
        // can plausibly hold.
        params.set_max_tokens(max_tokens_for(audio.len()));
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
        if !self.legacy_params {
            params.set_audio_ctx(audio_ctx_for(audio.len()));
            // No re-decoding at higher temperatures when a decode looks
            // unconfident: on noise or music that fallback runs the decoder up
            // to six times per clip. The no-speech rule above still applies.
            params.set_temperature_inc(0.0);
            // One utterance in, one line out: no timestamp tokens to decode.
            params.set_single_segment(true);
            params.set_no_timestamps(true);
        }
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
        Ok(text)
    }
}

/// The device whisper.cpp picks for `use_gpu`: the first GPU or integrated
/// GPU that ggml registered (none when Vulkan has no driver or no device).
pub fn first_gpu() -> Option<String> {
    use whisper_rs::whisper_rs_sys as sys;
    // SAFETY: plain queries of ggml's backend registry; the returned strings
    // are owned by ggml and live for the whole process.
    unsafe {
        for i in 0..sys::ggml_backend_dev_count() {
            let dev = sys::ggml_backend_dev_get(i);
            let kind = sys::ggml_backend_dev_type(dev);
            if kind == sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_GPU
                || kind == sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_IGPU
            {
                let desc = sys::ggml_backend_dev_description(dev);
                let name = if desc.is_null() {
                    sys::ggml_backend_dev_name(dev)
                } else {
                    desc
                };
                if name.is_null() {
                    return Some("GPU".into());
                }
                return Some(
                    std::ffi::CStr::from_ptr(name)
                        .to_string_lossy()
                        .trim()
                        .to_string(),
                );
            }
        }
    }
    None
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
/// the capture side drop audio. Finished utterances queue up without limit and
/// are ordered and batched by [`stt_queue`]: `gate` is shared by the two
/// workers of one listening session, and the high-priority one goes first.
pub fn run_blocking(
    engine: &WhisperEngine,
    mut audio: tokio::sync::mpsc::Receiver<Vec<f32>>,
    gate: &PriorityGate,
    high_priority: bool,
    tuning: &Tuning,
    mut on_event: impl FnMut(SttEvent),
) {
    on_event(SttEvent::Connected);
    let (seg_tx, seg_rx) = std::sync::mpsc::channel::<Utterance>();
    std::thread::scope(|scope| {
        // Threads do not inherit the caller's span.
        let span = tracing::debug_span!("vad", high_priority);
        scope.spawn(move || {
            let _in_vad = span.enter();
            let mut segmenter = Segmenter::new(VadConfig::default());
            while let Some(chunk) = audio.blocking_recv() {
                // Sensitivity can change while listening.
                segmenter.set_min_rms(tuning.min_rms.get());
                let segments = segmenter.push_timed(&chunk);
                // Show the real threshold on the meter (it rises with noise).
                tuning.threshold.set(segmenter.threshold());
                // Positions count the samples received, which is what the
                // capture clock records: the latency is measured from the end
                // of the speech, not from when the VAD's pause wait ran out.
                for seg in segments {
                    let end = seg.speech_end as usize;
                    tracing::debug!(
                        seconds = seg.samples.len() as f64 / 16_000.0,
                        threshold = segmenter.threshold(),
                        "speech found"
                    );
                    if !stt_queue::enqueue(&seg_tx, gate, high_priority, (seg.samples, end)) {
                        return;
                    }
                }
            }
            if let Some(seg) = segmenter.flush_timed() {
                let end = seg.speech_end as usize;
                stt_queue::enqueue(&seg_tx, gate, high_priority, (seg.samples, end));
            }
        });
        let mut slow_segments = 0u32;
        let mut warned_slow = false;
        let mut repeats = RepeatFilter::new();
        stt_queue::drain(
            seg_rx,
            gate,
            high_priority,
            || std::thread::sleep(Duration::from_millis(30)),
            |seg, end| {
                // `duration` is all the audio decoded (for the real-time factor);
                // `start + duration` is where the speech ended (for latency).
                let duration = seg.len() as f64 / 16_000.0;
                let start = end as f64 / 16_000.0 - duration;
                // Visible feedback: speech was heard and is being transcribed.
                on_event(SttEvent::Transcript(Transcript {
                    text: TRANSCRIBING.into(),
                    is_final: false,
                    start,
                    duration,
                    decode_secs: None,
                }));
                let began = std::time::Instant::now();
                // A final (even an empty one) replaces the "transcribing" line.
                let text = match engine.transcribe(&seg) {
                    // A model stuck on one phrase repeats it for every utterance.
                    Ok(text) => repeats.filter(text, std::time::Instant::now()),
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
                    decode_secs: Some(began.elapsed().as_secs_f64()),
                }));
                // Falling behind real time: the transcript would lag more and more.
                if began.elapsed().as_secs_f64() > duration.max(1.0) * 1.5 {
                    slow_segments += 1;
                } else {
                    slow_segments = 0;
                }
                if slow_segments >= 2 && !warned_slow {
                    warned_slow = true;
                    on_event(SttEvent::Error(slow_warning(engine.on_gpu())));
                }
            },
        );
    });
    on_event(SttEvent::Stopped);
}

/// Shown once when transcription cannot keep up. Starts with SLOW_PREFIX so
/// the UI can offer one-click fixes. It names none itself: only the UI knows
/// which ones are left (base is no advice to someone who already uses it).
pub fn slow_warning(on_gpu: bool) -> String {
    let why = if on_gpu {
        "即使用 GPU，目前的模型還是跟不上"
    } else {
        "這台電腦只能用 CPU 跑 Whisper，目前的模型跟不上"
    };
    format!("{SLOW_PREFIX}{why}。建議換成較快的辨識方式：")
}

/// Every slow-transcription warning starts with this.
pub const SLOW_PREFIX: &str = "語音辨識太慢：";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_warning_leaves_the_advice_to_the_buttons() {
        for on_gpu in [true, false] {
            let text = slow_warning(on_gpu);
            assert!(text.starts_with(SLOW_PREFIX));
            assert!(!text.contains("base") && !text.contains("Deepgram"));
        }
    }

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
    fn token_limit_follows_clip_length() {
        assert_eq!(max_tokens_for(16_000), 57); // 1 s
        assert_eq!(max_tokens_for(16_000 * 5), 157);
        assert_eq!(max_tokens_for(16_000 * 8), 224);
        assert_eq!(max_tokens_for(16_000 * 30), 224);
        // 6 characters a second at 3 tokens each still fits.
        for secs in 1..=15 {
            assert!(max_tokens_for(16_000 * secs) as usize >= (secs * 18).min(224));
        }
    }

    #[test]
    fn audio_ctx_follows_clip_length() {
        assert_eq!(audio_ctx_for(16_000), MIN_AUDIO_CTX as i32); // 1 s
        assert_eq!(audio_ctx_for(16_000 * 12), 704); // 12 s + 1 s slack = 650 -> 704
        assert_eq!(audio_ctx_for(16_000 * 29), FULL_AUDIO_CTX as i32);
        assert_eq!(audio_ctx_for(16_000 * 60), FULL_AUDIO_CTX as i32);
    }

    #[test]
    fn language_mapping() {
        assert_eq!(language_params("zh-TW").0, Some("zh"));
        assert!(language_params("zh-TW").1.unwrap().contains("繁體"));
        assert_eq!(language_params("multi"), (None, None));
        assert_eq!(language_params("en"), (Some("en"), None));
    }
}
