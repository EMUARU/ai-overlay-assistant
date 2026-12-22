//! Rules that must hold for any input, checked with random ones (#38).

use overlay_core::deepgram::{parse_message, tidy_cjk_spacing};
use overlay_core::dsp::{f32_to_i16, MonoResampler, TARGET_RATE};
use overlay_core::transcript_fix::{collapse_repeats, tidy, to_taiwan_traditional};
use overlay_core::vad::{Segment, Segmenter, VadConfig};
use proptest::prelude::*;

/// Splits `data` at the given places (any numbers; taken modulo the rest).
fn chunks<'a, T>(data: &'a [T], cuts: &[usize]) -> Vec<&'a [T]> {
    let mut out = Vec::new();
    let mut rest = data;
    for &c in cuts {
        let (a, b) = rest.split_at(c % (rest.len() + 1));
        out.push(a);
        rest = b;
    }
    out.push(rest);
    out
}

const RATES: [u32; 8] = [8_000, 16_000, 22_050, 32_000, 44_100, 48_000, 96_000, 192_000];

/// Stretches of silence, noise and speech-like tone at 16 kHz.
fn audio() -> impl Strategy<Value = Vec<f32>> {
    prop::collection::vec((0usize..9_000, 0.0f32..0.6, 60.0f32..900.0), 1..8).prop_map(|parts| {
        let mut out = Vec::new();
        for (len, amp, freq) in parts {
            // Quiet half of the time.
            let amp = if amp < 0.3 { amp * 0.01 } else { amp };
            out.extend(
                (0..len).map(|i| amp * (i as f32 * freq * std::f32::consts::TAU / TARGET_RATE as f32).sin()),
            );
        }
        out
    })
}

/// Text like a transcript: the pieces that the clean-ups look for, and anything else.
fn speech() -> impl Strategy<Value = String> {
    let piece = prop_oneof![
        4 => prop::sample::select(vec![
            "嗯", "哈", "好的", "谢谢", "謝謝", "我們的系統", "这个", "後台", "，", "。", " ", "Kafka", "ok ", "1", "12", "000", ",", ".",
        ]).prop_map(str::to_string),
        1 => any::<char>().prop_map(String::from),
    ];
    prop::collection::vec((piece, 1usize..8), 0..12)
        .prop_map(|v| v.into_iter().map(|(p, n)| p.repeat(n)).collect())
}

/// Runs of digits, as they were said.
fn digits(s: &str) -> String {
    s.chars().filter(char::is_ascii_digit).collect()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 200, ..ProptestConfig::default() })]

    #[test]
    fn resampling_keeps_the_length_and_stays_in_range(
        rate in prop::sample::select(RATES.to_vec()),
        channels in 1u16..=8,
        samples in prop::collection::vec(-1.0f32..=1.0, 0..40_000),
    ) {
        let out = MonoResampler::new(rate, channels).process(&samples);
        let frames = samples.len() / channels as usize;
        let want = frames as f64 * TARGET_RATE as f64 / rate as f64;
        // The filter holds back at most its 24 taps of input until more arrives.
        let held = 24.0 * TARGET_RATE as f64 / rate as f64 + 1.0;
        prop_assert!(out.len() as f64 <= want + 1.0 && out.len() as f64 >= want - held - 1.0, "{} for {want}", out.len());
        // Filtering a full-scale step rings a little past 1; the 16-bit samples are clamped.
        prop_assert!(out.iter().all(|x| x.is_finite() && x.abs() < 2.0));
        prop_assert_eq!(f32_to_i16(&out).len(), out.len());
        prop_assert!(f32_to_i16(&out).iter().all(|&s| s > i16::MIN));
    }

    #[test]
    fn resampling_does_not_depend_on_how_the_audio_arrives(
        rate in prop::sample::select(RATES.to_vec()),
        frames in prop::collection::vec((-1.0f32..=1.0, -1.0f32..=1.0), 0..8_000),
        cuts in prop::collection::vec(any::<usize>(), 0..12),
    ) {
        let interleaved: Vec<f32> = frames.iter().flat_map(|&(l, r)| [l, r]).collect();
        let whole = MonoResampler::new(rate, 2).process(&interleaved);
        let mut r = MonoResampler::new(rate, 2);
        // Devices deliver whole frames.
        let pieces: Vec<f32> = chunks(&frames, &cuts)
            .into_iter()
            .flat_map(|c| r.process(&c.iter().flat_map(|&(l, r)| [l, r]).collect::<Vec<_>>()))
            .collect();
        prop_assert_eq!(whole, pieces);
    }

    #[test]
    fn speech_is_cut_the_same_however_the_audio_arrives(
        samples in audio(),
        cuts in prop::collection::vec(any::<usize>(), 0..12),
    ) {
        let run = |parts: Vec<&[f32]>| {
            let mut v = Segmenter::new(VadConfig::default());
            let mut out: Vec<Segment> = parts.into_iter().flat_map(|p| v.push_timed(p)).collect();
            out.extend(v.flush_timed());
            out
        };
        let whole = run(vec![&samples]);
        prop_assert_eq!(&whole, &run(chunks(&samples, &cuts)));
        // Segments are pieces of the stream, in order, at the place they say.
        let mut last_end = 0;
        for s in &whole {
            let at = s.start as usize;
            prop_assert_eq!(&s.samples[..], &samples[at..at + s.samples.len()]);
            prop_assert!(s.speech_end > s.start && s.speech_end <= samples.len() as u64);
            prop_assert!(s.speech_end >= last_end);
            last_end = s.speech_end;
        }
    }

    #[test]
    fn removing_loops_only_removes_and_never_touches_numbers(text in speech()) {
        let out = collapse_repeats(&text);
        prop_assert!(out.chars().count() <= text.chars().count());
        let mut rest = text.chars();
        prop_assert!(out.chars().all(|c| rest.any(|r| r == c)), "{out:?} is not what is left of {text:?}");
    }

    #[test]
    fn numbers_alone_are_never_shortened(text in "[0-9]{1,40}([.,][0-9]{1,20}){0,4}%?") {
        prop_assert_eq!(collapse_repeats(&text), text.clone());
        prop_assert_eq!(tidy(&text, "zh-TW"), text);
    }

    #[test]
    fn cleaned_text_is_clean(text in speech()) {
        let once = collapse_repeats(&text);
        prop_assert_eq!(collapse_repeats(&once), once);
    }

    #[test]
    fn script_conversion_leaves_latin_text_and_numbers(text in "[ -~]{0,80}") {
        prop_assert_eq!(to_taiwan_traditional(&text), text);
    }

    #[test]
    fn script_conversion_is_stable_and_keeps_numbers(text in speech()) {
        let once = to_taiwan_traditional(&text);
        prop_assert_eq!(digits(&once), digits(&text));
        prop_assert_eq!(to_taiwan_traditional(&once), once);
    }

    #[test]
    fn spacing_only_removes_spaces(text in speech()) {
        let out = tidy_cjk_spacing(&text);
        let solid = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        prop_assert_eq!(solid(&out), solid(&text));
        prop_assert_eq!(tidy_cjk_spacing(&out), out);
    }

    #[test]
    fn any_message_is_parsed_or_refused(text in ".{0,200}", kind in "Results|UtteranceEnd|Error|[A-Za-z]{0,9}") {
        let _ = parse_message(&text);
        let _ = parse_message(&serde_json::json!({ "type": kind, "channel": { "alternatives": [{ "transcript": text }] } }).to_string());
    }
}
