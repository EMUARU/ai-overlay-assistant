//! Clean-ups applied to speech-to-text output before it reaches the UI
//! (SPEC F4b.12–F4b.14). Model free, so it is unit tested without Whisper.
//!
//! - Decoder loops ("跳針"): Whisper, the large models especially, can get
//!   stuck emitting the same phrase over and over. [`collapse_repeats`] keeps
//!   one copy; [`RepeatFilter`] drops a line that repeats the previous one.
//! - Script: Whisper's Chinese output drifts into Simplified characters even
//!   with a Traditional prompt. [`to_taiwan_traditional`] converts it (OpenCC
//!   s2twp: characters and Taiwan phrasing, e.g. 软件 -> 軟體).

use ferrous_opencc::config::BuiltinConfig;
use ferrous_opencc::OpenCC;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// A phrase of at least this many characters repeated this many times in a
/// row is a decoder loop, not speech.
const MIN_UNIT: usize = 2;
const MAX_UNIT: usize = 40;
const LOOP_REPEATS: usize = 3;
/// Single characters: "哈哈哈" is speech, ten of them is a loop.
const SINGLE_CHAR_REPEATS: usize = 6;

/// Separators ignored when comparing repeated phrases.
fn is_sep(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '，' | ',' | '。' | '.' | '、' | '！' | '!' | '？' | '?' | '…' | '；' | ';'
        )
}

/// Length (in chars) of `unit` repeated back to back starting at `i`,
/// allowing separators between copies; returns (copies, end index).
fn run_of(chars: &[char], i: usize, len: usize) -> (usize, usize) {
    let unit = &chars[i..i + len];
    let mut copies = 1;
    let mut end = i + len;
    loop {
        let mut j = end;
        while j < chars.len() && is_sep(chars[j]) {
            j += 1;
        }
        if j + len <= chars.len() && chars[j..j + len] == *unit {
            copies += 1;
            end = j + len;
        } else {
            return (copies, end);
        }
    }
}

/// Keep one copy of any phrase that repeats [`LOOP_REPEATS`] or more times
/// in a row (three copies of a single character are kept: "哈哈哈").
pub fn collapse_repeats(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    'scan: while i < chars.len() {
        if !is_sep(chars[i]) {
            let max = MAX_UNIT.min((chars.len() - i) / 2);
            for len in MIN_UNIT..=max {
                let unit = &chars[i..i + len];
                // A run of one character ("嗯嗯嗯…") is handled below.
                if unit.iter().all(|&c| c == unit[0]) {
                    continue;
                }
                let (copies, end) = run_of(&chars, i, len);
                if copies >= LOOP_REPEATS {
                    out.extend(unit);
                    i = end;
                    continue 'scan;
                }
            }
            let (copies, end) = run_of(&chars, i, 1);
            if copies >= SINGLE_CHAR_REPEATS {
                out.extend(std::iter::repeat_n(chars[i], 3));
                i = end;
                continue 'scan;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Does this output contain a decoder loop?
pub fn has_loop(text: &str) -> bool {
    collapse_repeats(text).chars().count() < text.chars().count()
}

/// Drops a final line that repeats the previous one within a short time: a
/// model stuck on one phrase emits it for every following utterance.
#[derive(Debug, Default)]
pub struct RepeatFilter {
    last: Option<(String, Instant)>,
}

/// Lines shorter than this may legitimately repeat ("好的", "對").
const MIN_REPEAT_LINE: usize = 6;
const REPEAT_WINDOW: Duration = Duration::from_secs(30);

fn bare(s: &str) -> String {
    s.chars()
        .filter(|&c| !is_sep(c))
        .collect::<String>()
        .to_lowercase()
}

impl RepeatFilter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the line to show: `text`, or empty if it repeats the last one.
    pub fn filter(&mut self, text: String, now: Instant) -> String {
        let key = bare(&text);
        if key.is_empty() {
            return text;
        }
        let repeat = matches!(&self.last, Some((last, at))
            if *last == key && key.chars().count() >= MIN_REPEAT_LINE && now.duration_since(*at) < REPEAT_WINDOW);
        self.last = Some((key, now));
        if repeat {
            String::new()
        } else {
            text
        }
    }
}

/// Simplified -> Traditional with Taiwan phrasing. Already-Traditional text
/// and other scripts pass through unchanged.
pub fn to_taiwan_traditional(text: &str) -> String {
    static S2TWP: OnceLock<Option<OpenCC>> = OnceLock::new();
    match S2TWP.get_or_init(|| OpenCC::from_config(BuiltinConfig::S2twp).ok()) {
        Some(cc) => cc.convert(text),
        None => text.to_string(),
    }
}

/// Everything applied to one final line, for the given language setting.
pub fn tidy(text: &str, stt_language: &str) -> String {
    let text = collapse_repeats(text);
    if stt_language == "zh-TW" {
        to_taiwan_traditional(&text)
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collapses_decoder_loops() {
        assert_eq!(
            collapse_repeats("我們今天要講的是，我們今天要講的是，我們今天要講的是"),
            "我們今天要講的是"
        );
        assert_eq!(
            collapse_repeats("好的好的好的好的好的，那我們開始"),
            "好的，那我們開始"
        );
        assert_eq!(
            collapse_repeats("I think that I think that I think that we should go"),
            "I think that we should go"
        );
        assert_eq!(collapse_repeats("嗯嗯嗯嗯嗯嗯嗯嗯嗯嗯"), "嗯嗯嗯");
    }

    #[test]
    fn keeps_normal_speech() {
        for s in [
            "哈哈哈，好笑",
            "謝謝謝謝",
            "你為什麼想離開現在的公司？",
            "對，對，所以我們用 Redis",
            "the the cat",
            "1000 筆，2000 筆",
            "",
        ] {
            assert_eq!(collapse_repeats(s), s, "{s}");
            assert!(!has_loop(s));
        }
        assert!(has_loop("請訂閱請訂閱請訂閱"));
    }

    #[test]
    fn drops_a_line_that_repeats_the_last_one() {
        let mut f = RepeatFilter::new();
        let t0 = Instant::now();
        assert_eq!(
            f.filter("我們今天要講的是系統設計".into(), t0),
            "我們今天要講的是系統設計"
        );
        assert_eq!(
            f.filter("我們今天要講的是系統設計。".into(), t0 + Duration::from_secs(3)),
            ""
        );
        // Short replies may repeat; so may a line much later.
        assert_eq!(f.filter("好的".into(), t0), "好的");
        assert_eq!(f.filter("好的".into(), t0), "好的");
        f.filter("你為什麼想換工作".into(), t0);
        let later = t0 + Duration::from_secs(60);
        assert_eq!(f.filter("你為什麼想換工作".into(), later), "你為什麼想換工作");
        // Empty lines pass through and do not reset anything.
        assert_eq!(f.filter(String::new(), later), "");
    }

    #[test]
    fn converts_to_taiwan_traditional() {
        assert_eq!(
            to_taiwan_traditional("记得我们难免这种事情"),
            "記得我們難免這種事情"
        );
        assert_eq!(
            to_taiwan_traditional("这个软件的内存不够"),
            "這個軟體的記憶體不夠"
        );
        assert_eq!(to_taiwan_traditional("已經是繁體了"), "已經是繁體了");
        assert_eq!(to_taiwan_traditional("Redis and Kafka"), "Redis and Kafka");
    }

    #[test]
    fn tidy_converts_only_for_traditional_chinese() {
        assert_eq!(tidy("记得我们", "zh-TW"), "記得我們");
        assert_eq!(tidy("记得我们", "zh-CN"), "记得我们");
        assert_eq!(tidy("hello hello hello world", "en"), "hello world");
    }
}
