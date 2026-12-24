//! Picks the passages of the knowledge base that fit a question (#52), by
//! keywords (BM25) on this computer. Only these passages go into the prompt.
//!
//! Chinese has no spaces, so runs of CJK characters are indexed as pairs of
//! neighbouring characters; Latin text is indexed by word.

use crate::knowledge::{Doc, DocInfo, KnowledgeError, Library};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// Passages given to one answer at most.
pub const MAX_SNIPPETS: usize = 4;
/// Characters of passage text given to one answer at most.
pub const MAX_SNIPPET_CHARS: usize = 1500;
/// A passage must score at least this share of the best one.
const KEEP_RATIO: f32 = 0.45;
/// …and the best one must match this much of the question (by term weight).
const MIN_COVERAGE: f32 = 0.2;
/// Only the end of a very long question counts.
const MAX_QUERY_CHARS: usize = 400;

/// Weight of a question term that is in no passage, as a share of the
/// heaviest one. Low, because most are pairs across two Chinese words.
const UNKNOWN_WEIGHT: f32 = 0.3;

const K1: f32 = 1.2;
const B: f32 = 0.6;
/// A term in the heading or file name counts like this many in the text.
const TITLE_WEIGHT: f32 = 2.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    /// File name.
    pub name: String,
    pub heading: String,
    /// Position in the file, counted from 1.
    pub passage: usize,
    pub text: String,
}

struct Entry {
    snippet: Snippet,
    /// Weighted count per term.
    terms: HashMap<String, f32>,
    length: f32,
}

/// All passages, ready to search. Built once and kept until files change.
#[derive(Default)]
pub struct Index {
    entries: Vec<Entry>,
    /// Number of passages each term is in.
    found_in: HashMap<String, usize>,
    average_length: f32,
}

impl Index {
    pub fn new<'a>(docs: impl IntoIterator<Item = &'a Doc>) -> Self {
        Self::of(docs.into_iter().flat_map(|doc| {
            let stem = doc.name.rsplit_once('.').map_or(&*doc.name, |(s, _)| s);
            doc.passages.iter().enumerate().map(move |(i, p)| {
                let snippet = Snippet {
                    name: doc.name.clone(),
                    heading: p.heading.clone(),
                    passage: i + 1,
                    text: p.text.clone(),
                };
                (format!("{} {stem}", p.heading), snippet)
            })
        }))
    }

    /// From (title, passage): terms of the title count [`TITLE_WEIGHT`] times.
    pub fn of(passages: impl IntoIterator<Item = (String, Snippet)>) -> Self {
        let mut index = Self::default();
        for (title, snippet) in passages {
            let mut counts: HashMap<String, f32> = HashMap::new();
            let mut length = 0.0;
            for t in terms(&snippet.text) {
                *counts.entry(t).or_default() += 1.0;
                length += 1.0;
            }
            for t in terms(&title).into_iter().collect::<HashSet<_>>() {
                *counts.entry(t).or_default() += TITLE_WEIGHT;
            }
            for t in counts.keys() {
                *index.found_in.entry(t.clone()).or_default() += 1;
            }
            index.entries.push(Entry {
                snippet,
                terms: counts,
                length,
            });
        }
        let total: f32 = index.entries.iter().map(|e| e.length).sum();
        index.average_length = (total / index.entries.len().max(1) as f32).max(1.0);
        index
    }

    /// The passages that fit the question, best first; none when nothing does.
    pub fn search(&self, question: &str) -> Vec<Snippet> {
        let skip = question.chars().count().saturating_sub(MAX_QUERY_CHARS);
        let question: String = question.chars().skip(skip).collect();
        let query: Vec<String> = {
            let mut seen = HashSet::new();
            let mut q = terms(&question);
            q.retain(|t| seen.insert(t.clone()));
            q
        };
        let n = self.entries.len() as f32;
        let idf = |t: &str| {
            let weight = |df: f32| (1.0 + (n - df + 0.5) / (df + 0.5)).ln();
            match self.found_in.get(t) {
                Some(&df) => weight(df as f32),
                None => weight(1.0) * UNKNOWN_WEIGHT,
            }
        };
        let whole: f32 = query.iter().map(|t| idf(t)).sum();
        let mut hits: Vec<(f32, f32, &Entry)> = self
            .entries
            .iter()
            .filter_map(|e| {
                let (mut score, mut covered) = (0.0, 0.0);
                for t in &query {
                    let Some(tf) = e.terms.get(t) else { continue };
                    let w = idf(t);
                    let norm = K1 * (1.0 - B + B * e.length / self.average_length);
                    score += w * tf * (K1 + 1.0) / (tf + norm);
                    covered += w;
                }
                (score > 0.0).then_some((score, covered / whole, e))
            })
            .collect();
        // Stable: equal scores keep the order of the files.
        hits.sort_by(|a, b| b.0.total_cmp(&a.0));
        let Some(best) = hits.first().filter(|h| h.1 >= MIN_COVERAGE) else {
            return Vec::new();
        };
        let least = best.0 * KEEP_RATIO;
        let mut room = MAX_SNIPPET_CHARS;
        let mut out = Vec::new();
        for (score, _, e) in &hits {
            if *score < least || out.len() == MAX_SNIPPETS {
                break;
            }
            let chars = e.snippet.text.chars().count();
            if chars <= room {
                room -= chars;
                out.push(e.snippet.clone());
            }
        }
        out
    }
}

/// The library with its search index, built at the first question and again
/// after the files change.
pub struct KnowledgeBase {
    library: Library,
    index: Mutex<Option<Index>>,
}

impl KnowledgeBase {
    pub fn new(library: Library) -> Self {
        Self {
            library,
            index: Mutex::new(None),
        }
    }

    pub fn list(&self) -> Result<Vec<DocInfo>, KnowledgeError> {
        self.library.list()
    }

    pub fn add(&self, name: &str, bytes: &[u8]) -> Result<DocInfo, KnowledgeError> {
        let added = self.library.add(name, bytes)?;
        self.forget_index();
        Ok(added)
    }

    pub fn remove(&self, id: &str) -> Result<(), KnowledgeError> {
        self.library.remove(id)?;
        self.forget_index();
        Ok(())
    }

    pub fn search(&self, question: &str) -> Result<Vec<Snippet>, KnowledgeError> {
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        if index.is_none() {
            let docs = self.library.load()?;
            *index = Some(Index::new(docs.iter().map(|(_, d)| d)));
        }
        Ok(index.as_ref().map(|i| i.search(question)).unwrap_or_default())
    }

    fn forget_index(&self) {
        *self.index.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
}

/// Search terms of a text, in order, with repeats.
fn terms(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut run: Vec<char> = Vec::new();
    let end_word = |word: &mut String, out: &mut Vec<String>| {
        let w = std::mem::take(word);
        if !w.is_empty() && !STOP_WORDS.contains(&w.as_str()) {
            out.push(singular(w));
        }
    };
    let end_run = |run: &mut Vec<char>, out: &mut Vec<String>| {
        for pair in run.windows(2) {
            // 的, 我, 你… join words that have nothing to do with each other.
            if pair.iter().any(|c| STOP_CHARS.contains(*c)) {
                continue;
            }
            let pair: String = pair.iter().collect();
            if !STOP_PAIRS.contains(&pair.as_str()) {
                out.push(pair);
            }
        }
        run.clear();
    };
    for c in text.chars().flat_map(char::to_lowercase) {
        if is_cjk(c) {
            end_word(&mut word, &mut out);
            run.push(c);
        } else {
            end_run(&mut run, &mut out);
            // "c++", "c#", "node.js" → "c++", "c#", "node", "js".
            if c.is_alphanumeric() || (matches!(c, '+' | '#') && !word.is_empty()) {
                word.push(c);
            } else {
                end_word(&mut word, &mut out);
            }
        }
    }
    end_word(&mut word, &mut out);
    end_run(&mut run, &mut out);
    out
}

/// "indexes" and "index", "queries" and "query" meet.
fn singular(w: String) -> String {
    if w.len() > 4 && w.is_ascii() {
        if let Some(s) = w.strip_suffix("ies") {
            return format!("{s}y");
        }
        if let Some(s) = w.strip_suffix("es") {
            if s.ends_with(['x', 's', 'h']) && s != "cach" {
                return s.to_string();
            }
        }
        if w.ends_with('s') && !w.ends_with("ss") && !w.ends_with("us") && !w.ends_with("is") {
            return w[..w.len() - 1].to_string();
        }
    }
    w
}

const STOP_CHARS: &str = "的了麼得嗎呢吧啊喔我你您他她們這那是在有就也都很還和跟把被讓";
/// Pairs that interview questions are full of.
const STOP_PAIRS: &[&str] = &[
    "什麼", "甚麼", "怎麼", "怎樣", "如何", "為什", "為何", "可以", "可不", "不可", "能不", "不能", "一下",
    "一個", "一些", "請問", "請說", "介紹", "說明", "解釋", "描述", "分享", "談談", "聊聊", "說說", "覺得",
    "認為", "知道", "時候", "哪些", "哪個", "多少", "幾個", "所以", "然後", "因為", "如果", "但是", "或是",
    "或者", "目前", "現在", "剛剛", "剛才", "曾經", "過去", "之前", "經驗", "做過", "會怎", "麼會", "麼做",
    "麼樣", "舉例", "例子", "比較", "簡單", "公司", "問題", "麻煩", "想請", "問一",
    // Small talk around the questions.
    "分鐘", "小時", "今天", "明天", "昨天", "謝謝", "感謝", "你好", "您好", "大家", "等等", "待會", "稍等",
];
const STOP_WORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "if", "of", "to", "in", "on", "at", "for", "from", "with", "by",
    "as", "about", "into", "is", "are", "was", "were", "be", "been", "do", "does", "did", "have", "has",
    "had", "can", "could", "would", "should", "will", "may", "might", "i", "you", "he", "she", "it", "we",
    "they", "me", "my", "your", "our", "their", "his", "her", "its", "us", "this", "that", "these", "those",
    "there", "here", "what", "why", "how", "when", "where", "which", "who", "tell", "explain", "describe",
    "walk", "through", "give", "example", "time", "please", "so", "then", "not", "no", "yes", "ok", "okay",
    "just", "like", "some", "any", "ever", "really", "very", "let", "s", "t", "re", "ve", "ll", "d", "m",
    // Small talk around the questions.
    "up", "down", "out", "off", "over", "again", "now", "also", "too", "more", "much", "many", "well", "good",
    "great", "nice", "sure", "maybe", "thank", "thanks", "hello", "hi", "sorry", "minute", "minutes",
    "today",
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::Library;

    fn index(files: &[(&str, &str)]) -> Index {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(dir.path());
        for (name, text) in files {
            lib.add(name, text.as_bytes()).unwrap();
        }
        let docs = lib.load().unwrap();
        Index::new(docs.iter().map(|(_, d)| d))
    }

    #[test]
    fn terms_of_mixed_text() {
        assert_eq!(
            terms("你怎麼用 Redis 快取？C++ and indexes, node.js"),
            ["redis", "快取", "c++", "index", "node", "js"]
        );
        assert_eq!(
            terms("queries caches process status"),
            ["query", "cache", "process", "status"]
        );
    }

    #[test]
    fn nothing_to_search_or_nothing_found() {
        assert!(Index::default().search("Redis").is_empty());
        let ix = index(&[("a.md", "結帳系統的快取")]);
        assert!(ix.search("").is_empty());
        assert!(ix.search("可以介紹一下嗎？").is_empty());
        assert!(ix.search("Kubernetes").is_empty());
    }

    #[test]
    fn says_where_the_passage_is() {
        let ix = index(&[("notes.md", "# 前言\n大綱\n# 專案\n## 搜尋\n改用倒排索引")]);
        let hit = &ix.search("倒排索引是什麼")[0];
        assert_eq!(
            (hit.name.as_str(), hit.heading.as_str(), hit.passage),
            ("notes.md", "專案 › 搜尋", 2)
        );
    }

    #[test]
    fn heading_and_file_name_count() {
        let ix = index(&[
            ("支付專案.txt", "負責串接三家銀行。"),
            ("b.md", "# 推薦系統\n用協同過濾。\n# 其他\n讀書會。"),
        ]);
        assert_eq!(ix.search("聊聊支付專案")[0].text, "負責串接三家銀行。");
        assert_eq!(ix.search("推薦系統怎麼做的")[0].text, "用協同過濾。");
    }

    #[test]
    fn number_and_length_are_limited() {
        let section = |i: usize| format!("# 第{i}節\n快取{}\n", "說明文字。".repeat(100));
        let text: String = (0..20).map(section).collect();
        let hits = index(&[("a.md", &text)]).search("快取");
        assert!(!hits.is_empty() && hits.len() <= MAX_SNIPPETS);
        let total: usize = hits.iter().map(|h| h.text.chars().count()).sum();
        assert!(total <= MAX_SNIPPET_CHARS, "{total}");
    }

    #[test]
    fn knowledge_base_follows_the_files() {
        let dir = tempfile::tempdir().unwrap();
        let kb = KnowledgeBase::new(Library::new(dir.path().join("knowledge")));
        assert!(kb.search("快取").unwrap().is_empty());
        let doc = kb.add("a.md", "快取用 Redis".as_bytes()).unwrap();
        assert_eq!(kb.search("快取").unwrap()[0].text, "快取用 Redis");
        kb.add("a.md", "快取用 Memcached".as_bytes()).unwrap();
        assert_eq!(kb.search("快取").unwrap()[0].text, "快取用 Memcached");
        kb.remove(&doc.id).unwrap();
        assert!(kb.search("快取").unwrap().is_empty());
    }

    #[test]
    fn same_question_same_order() {
        let ix = index(&[("a.md", "# 一\n快取甲\n# 二\n快取乙\n# 三\n快取丙")]);
        let first = ix.search("快取");
        assert_eq!(first.len(), 3);
        for _ in 0..5 {
            assert_eq!(ix.search("快取"), first);
        }
        assert_eq!(first[0].passage, 1);
    }
}
