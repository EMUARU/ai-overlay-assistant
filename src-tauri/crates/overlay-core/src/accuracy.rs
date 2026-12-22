//! Error rates of a transcript against what was really said, for the Whisper
//! benchmark (#37): characters for Chinese (CER), words for English (WER).

use crate::transcript_fix::to_traditional_for_comparing;

/// What is compared: no case, punctuation or spacing. Chinese is one character
/// at a time in Traditional script, everything else one word at a time.
pub fn units(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut word = String::new();
    // `'` inside a word stays: "don't" is one word.
    for c in to_traditional_for_comparing(text).to_lowercase().chars() {
        if is_han(c) {
            out.extend((!word.is_empty()).then(|| std::mem::take(&mut word)));
            out.push(c.to_string());
        } else if c.is_alphanumeric() || (matches!(c, '\'' | '’') && !word.is_empty()) {
            word.push(if c == '’' { '\'' } else { c });
        } else if !word.is_empty() {
            out.push(std::mem::take(&mut word));
        }
    }
    out.extend((!word.is_empty()).then_some(word));
    out
}

fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
}

/// Fewest insertions, deletions and substitutions that turn `heard` into `said`.
pub fn errors(said: &[String], heard: &[String]) -> usize {
    let mut row: Vec<usize> = (0..=heard.len()).collect();
    for (i, s) in said.iter().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, h) in heard.iter().enumerate() {
            let substitute = diagonal + usize::from(s != h);
            diagonal = row[j + 1];
            row[j + 1] = substitute.min(diagonal + 1).min(row[j] + 1);
        }
    }
    row[heard.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(said: &str, heard: &str) -> (usize, usize) {
        let said = units(said);
        (errors(&said, &units(heard)), said.len())
    }

    #[test]
    fn script_case_punctuation_and_spacing_do_not_count() {
        assert_eq!(count("教堂墓地里，一些坟墓。", "教堂墓地裡一些墳墓"), (0, 9));
        assert_eq!(count("Hello, World! Don’t go.", "hello world don't go"), (0, 4));
        assert_eq!(count("我們用 Kafka 做", "我們用Kafka做"), (0, 5));
    }

    #[test]
    fn counts_each_kind_of_error() {
        assert_eq!(count("今天天氣很好", "今天天汽很好"), (1, 6)); // wrong
        assert_eq!(count("今天天氣很好", "今天氣很好"), (1, 6)); // missing
        assert_eq!(count("the cat sat", "the big cat sat"), (1, 3)); // extra
        assert_eq!(count("a b c", ""), (3, 3));
        assert_eq!(count("", "a b"), (2, 0));
    }
}
