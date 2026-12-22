//! Clean-ups applied to speech-to-text output before it reaches the UI
//! (SPEC F4b.12–F4b.14). Model free, so it is unit tested without Whisper.
//!
//! - Decoder loops ("跳針"): Whisper, the large models especially, can get
//!   stuck emitting the same phrase over and over. [`collapse_repeats`] keeps
//!   one copy; [`RepeatFilter`] drops a line that repeats the previous one.
//! - Script: Whisper's Chinese output drifts into Simplified characters even
//!   with a Traditional prompt. [`to_taiwan_traditional`] converts the clauses
//!   that drifted (OpenCC s2tw: Taiwan characters, the speaker's own words).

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

/// Numbers repeat digits legitimately ("0912121212", "1,000,000"): never
/// treat a run of digits as a loop.
fn is_numeric(c: char) -> bool {
    c.is_ascii_digit() || matches!(c, ',' | '.' | '，' | '%')
}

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
    let mut text = collapse_once(text);
    loop {
        // What is left can form a loop with its new neighbour.
        let next = collapse_once(&text);
        if next.len() == text.len() {
            return text;
        }
        text = next;
    }
}

fn collapse_once(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    'scan: while i < chars.len() {
        if !is_sep(chars[i]) {
            let max = MAX_UNIT.min((chars.len() - i) / 2);
            for len in MIN_UNIT..=max {
                let unit = &chars[i..i + len];
                // A run of one character ("嗯嗯嗯…") is handled below.
                if unit.iter().all(|&c| c == unit[0]) || unit.iter().all(|&c| is_numeric(c)) {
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
            if copies >= SINGLE_CHAR_REPEATS && !is_numeric(chars[i]) {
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

/// Drops a final line once it has come out three times in a row within a
/// short time: a model stuck on one phrase emits it for every following
/// utterance. A question asked again once is still shown.
#[derive(Debug, Default)]
pub struct RepeatFilter {
    last: Option<(String, Instant, u32)>,
}

/// Lines shorter than this may legitimately repeat ("好的", "對").
const MIN_REPEAT_LINE: usize = 6;
const REPEAT_WINDOW: Duration = Duration::from_secs(30);
/// Identical lines in a row that are still shown.
const REPEATS_SHOWN: u32 = 2;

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

    /// Returns the line to show: `text`, or empty if it is a stuck repeat.
    pub fn filter(&mut self, text: String, now: Instant) -> String {
        let key = bare(&text);
        if key.is_empty() {
            return text;
        }
        let count = match &self.last {
            Some((last, at, n)) if *last == key && now.duration_since(*at) < REPEAT_WINDOW => n + 1,
            _ => 1,
        };
        let stuck = count > REPEATS_SHOWN && key.chars().count() >= MIN_REPEAT_LINE;
        self.last = Some((key, now, count));
        if stuck {
            String::new()
        } else {
            text
        }
    }
}

/// Characters that Simplified -> Traditional conversion would change but
/// that are also correct Traditional (Taiwan) characters: 台, 范, 后, 里, 面,
/// 干, 系… Those listed in OpenCC's STCharacters with themselves among their
/// Traditional forms (OpenCC, Apache 2.0).
const SHARED: &str = "㐹万丑丰了于云亘仆仇价仿伙余佛佣俊修借僵克党冬准凌几凶出划刮制千升卜占卷厂厘只台叶吁吃合吊同后向周咨咸咽哄唇喂噪回困夫夸奸姜娘它家尸局岩岳巨布帘席干幸广庵弦彩征御志念恤愈愿戚才扎托扣折抵拐挂挨挽据搜斗旋昆暗曲朱朴杆杠杯杰松板极柜栗核梁欲沈沾泛注涂涌淀游漓熏玩璇症皂矩确私秋种筑系胄背胜胡腊腌膻致舍芸苔苹范荐蒙蔑虫蚝蜡蝎表谷跖辟适郁酸采里雕面";

fn converter() -> Option<&'static OpenCC> {
    static S2TW: OnceLock<Option<OpenCC>> = OnceLock::new();
    S2TW.get_or_init(|| OpenCC::from_config(BuiltinConfig::S2tw).ok())
        .as_ref()
}

/// A character that only exists in Simplified Chinese (这, 们, 欢…).
fn simplified_only(cc: &OpenCC, c: char) -> bool {
    if c.is_ascii() || SHARED.contains(c) {
        return false;
    }
    let mut buf = [0u8; 4];
    let s = c.encode_utf8(&mut buf);
    cc.convert(s) != *s
}

/// Simplified -> Traditional (Taiwan characters, OpenCC s2tw), clause by
/// clause: only a clause that contains a Simplified-only character is
/// converted, so Traditional text the model got right ("台灣的後台",
/// "范先生") is left alone, while a clause that drifted into Simplified
/// ("不喜欢特定的人") is converted whole, with OpenCC's phrase rules.
pub fn to_taiwan_traditional(text: &str) -> String {
    let Some(cc) = converter() else {
        return text.to_string();
    };
    let mut out = String::with_capacity(text.len());
    let mut clause = String::new();
    let flush = |clause: &mut String, out: &mut String| {
        if clause.chars().any(|c| simplified_only(cc, c)) {
            // OpenCC writes 台 as 臺 (the formal form); everyday Taiwan writing,
            // and the rest of the transcript, uses 台.
            out.push_str(&cc.convert(clause).replace('臺', "台"));
        } else {
            out.push_str(clause);
        }
        clause.clear();
    };
    for c in text.chars() {
        clause.push(c);
        if is_sep(c) {
            flush(&mut clause, &mut out);
        }
    }
    flush(&mut clause, &mut out);
    out
}

/// All of it, also clauses that could already be Traditional. Only to compare
/// two texts: it can change a correct "里" or "台".
pub(crate) fn to_traditional_for_comparing(text: &str) -> String {
    converter().map_or_else(|| text.to_string(), |cc| cc.convert(text))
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
    fn a_loop_left_by_removing_another_goes_too() {
        let once = collapse_repeats("ok ok ok kkkkk");
        assert_eq!(collapse_repeats(&once), once);
    }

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
            "我的電話是 0912121212",
            "大概 1,000,000,000 筆資料",
            "二進位 101010 是 42",
            "預算 10000000 元",
            "",
        ] {
            assert_eq!(collapse_repeats(s), s, "{s}");
            assert!(!has_loop(s));
        }
        assert!(has_loop("請訂閱請訂閱請訂閱"));
    }

    #[test]
    fn drops_a_line_stuck_on_repeat() {
        let mut f = RepeatFilter::new();
        let t0 = Instant::now();
        let s = |n: u64| t0 + Duration::from_secs(n);
        assert_eq!(
            f.filter("我們今天要講的是系統設計".into(), s(0)),
            "我們今天要講的是系統設計"
        );
        // Asked again once: still shown.
        assert_eq!(
            f.filter("我們今天要講的是系統設計。".into(), s(3)),
            "我們今天要講的是系統設計。"
        );
        // The third time in a row it is the model stuck.
        assert_eq!(f.filter("我們今天要講的是系統設計".into(), s(6)), "");
        assert_eq!(f.filter("我們今天要講的是系統設計".into(), s(9)), "");
        // Short replies may repeat; so may a line much later.
        for _ in 0..4 {
            assert_eq!(f.filter("好的".into(), s(10)), "好的");
        }
        f.filter("你為什麼想換工作".into(), s(10));
        f.filter("你為什麼想換工作".into(), s(11));
        assert_eq!(f.filter("你為什麼想換工作".into(), s(80)), "你為什麼想換工作");
        assert_eq!(f.filter(String::new(), s(80)), "");
    }

    #[test]
    fn converts_only_what_drifted_into_simplified() {
        assert_eq!(
            to_taiwan_traditional("记得我们难免这种事情"),
            "記得我們難免這種事情"
        );
        assert_eq!(
            to_taiwan_traditional("要怎麼辦如果是不喜欢特定的人,也记得我们"),
            "要怎麼辦如果是不喜歡特定的人,也記得我們"
        );
        // Correct Traditional is never rewritten.
        for s in [
            "台灣的後台",
            "范先生",
            "已經是繁體了",
            "面試的時候",
            "Redis and Kafka",
            "裡面有一千里",
        ] {
            assert_eq!(to_taiwan_traditional(s), s, "{s}");
        }
        // Shared characters in a Simplified clause follow the clause.
        assert_eq!(to_taiwan_traditional("这种干净的后面"), "這種乾淨的後面");
        assert_eq!(to_taiwan_traditional("我们在台湾的后台"), "我們在台灣的後台");
    }

    #[test]
    fn tidy_converts_only_for_traditional_chinese() {
        assert_eq!(tidy("记得我们", "zh-TW"), "記得我們");
        assert_eq!(tidy("记得我们", "zh-CN"), "记得我们");
        assert_eq!(tidy("hello hello hello world", "en"), "hello world");
    }
}
