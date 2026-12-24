//! The user's own answers (#114): "question + how I say it", written in
//! Settings or kept from a report or a mock interview. One JSON file on this
//! computer (as ADR 0014); only answers that fit a question go into a prompt.

use crate::knowledge_search::{Index, Snippet};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MAX_ANSWERS: usize = 200;
pub const MAX_QUESTION_CHARS: usize = 300;
/// About three minutes of speech.
pub const MAX_ANSWER_CHARS: usize = 1000;
/// Given to one answer at most.
pub const MAX_PICKED: usize = 2;
const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnAnswer {
    /// Made from the question, so the same question is there once.
    pub id: String,
    pub question: String,
    pub answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Saved {
    pub id: String,
    /// It took the place of an answer to the same question.
    pub replaced: bool,
}

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    answers: Vec<OwnAnswer>,
}

#[derive(Debug, thiserror::Error)]
pub enum BankError {
    #[error("題目和答案都要填")]
    Empty,
    #[error("題目最多 {MAX_QUESTION_CHARS} 字")]
    LongQuestion,
    #[error("答案最多 {MAX_ANSWER_CHARS} 字，這則有 {0} 字")]
    LongAnswer(usize),
    #[error("答案庫最多 {MAX_ANSWERS} 題，請先移除不需要的")]
    TooMany,
    #[error("答案庫的檔案讀不出來，已改名保留成 {0}，從空的開始")]
    Damaged(String),
    #[error("找不到這一題")]
    NotFound,
    #[error("無法存取答案庫：{0}")]
    Io(#[from] std::io::Error),
}

pub struct AnswerBank {
    path: PathBuf,
    /// Read at the first use, dropped after every change.
    index: Mutex<Option<Index>>,
}

impl AnswerBank {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            index: Mutex::new(None),
        }
    }

    /// Newest first.
    pub fn list(&self) -> Result<Vec<OwnAnswer>, BankError> {
        let _guard = self.lock();
        self.load_or_set_aside()
    }

    /// Adds an answer, or changes the one with the id `edited`. Another answer
    /// to the same question is replaced.
    pub fn save(&self, edited: Option<&str>, question: &str, answer: &str) -> Result<Saved, BankError> {
        let question = question.split_whitespace().collect::<Vec<_>>().join(" ");
        let answer = answer.trim();
        let id = question_id(&question);
        let Some(id) = id.filter(|_| !answer.is_empty()) else {
            return Err(BankError::Empty);
        };
        if question.chars().count() > MAX_QUESTION_CHARS {
            return Err(BankError::LongQuestion);
        }
        let chars = answer.chars().count();
        if chars > MAX_ANSWER_CHARS {
            return Err(BankError::LongAnswer(chars));
        }
        let mut index = self.lock();
        let mut answers = self.load_or_set_aside()?;
        let replaced = edited != Some(id.as_str()) && answers.iter().any(|a| a.id == id);
        // An edited answer stays where it was in the list.
        let place = edited
            .and_then(|e| answers.iter().position(|a| a.id == e))
            .unwrap_or(0);
        let before = answers[..place].iter().filter(|a| a.id == id).count();
        answers.retain(|a| a.id != id && Some(a.id.as_str()) != edited);
        if answers.len() >= MAX_ANSWERS {
            return Err(BankError::TooMany);
        }
        answers.insert(
            place - before,
            OwnAnswer {
                id: id.clone(),
                question,
                answer: answer.to_string(),
            },
        );
        self.store(answers)?;
        *index = None;
        Ok(Saved { id, replaced })
    }

    pub fn remove(&self, id: &str) -> Result<(), BankError> {
        let mut index = self.lock();
        let mut answers = self.load_or_set_aside()?;
        let before = answers.len();
        answers.retain(|a| a.id != id);
        if answers.len() == before {
            return Err(BankError::NotFound);
        }
        self.store(answers)?;
        *index = None;
        Ok(())
    }

    /// Answers to questions of the same kind, best first; none when nothing fits.
    pub fn search(&self, question: &str) -> Result<Vec<OwnAnswer>, BankError> {
        let mut index = self.lock();
        if index.is_none() {
            // A damaged file is left alone here: Settings tells the user.
            let answers = self.load()?.unwrap_or_default();
            *index = Some(Index::of(answers.into_iter().enumerate().map(|(i, a)| {
                let title = with_topics(&a.question, &topics(&a.question, true));
                let snippet = Snippet {
                    name: a.id,
                    heading: a.question,
                    passage: i + 1,
                    text: a.answer,
                };
                (title, snippet)
            })));
        }
        let asked = topics(question, false);
        let found = index
            .as_ref()
            .map(|i| i.search(&with_topics(question, &asked)))
            .unwrap_or_default();
        // An answer about the user is only for the same kind of question:
        // "這個架構的缺點" shares a word with "你的缺點", nothing else.
        let same = question_id(question);
        let fits = |saved: &Snippet| {
            let id = Some(&saved.name);
            let saved = topics(&saved.heading, true);
            saved.is_empty() || same.as_ref() == id || saved.iter().any(|t| asked.contains(t))
        };
        Ok(found
            .into_iter()
            .filter(fits)
            .take(MAX_PICKED)
            .map(|s| OwnAnswer {
                id: s.name,
                question: s.heading,
                answer: s.text,
            })
            .collect())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Index>> {
        self.index.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `None`: there is a file, but this version cannot read it.
    fn load(&self) -> Result<Option<Vec<OwnAnswer>>, BankError> {
        let bytes = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Some(Vec::new())),
            Err(e) => return Err(e.into()),
        };
        Ok(serde_json::from_slice::<File>(&bytes)
            .ok()
            .filter(|f| f.version == FORMAT_VERSION)
            .map(|f| f.answers))
    }

    /// The answers were written by hand: a file that cannot be read is
    /// renamed, never overwritten, and the user hears about it once.
    fn load_or_set_aside(&self) -> Result<Vec<OwnAnswer>, BankError> {
        if let Some(answers) = self.load()? {
            return Ok(answers);
        }
        let aside = (1..)
            .map(|n| self.path.with_extension(format!("damaged-{n}.json")))
            .find(|p| !p.exists())
            .unwrap_or_else(|| self.path.with_extension("damaged.json"));
        std::fs::rename(&self.path, &aside)?;
        let name = aside.file_name().unwrap_or_default().to_string_lossy();
        Err(BankError::Damaged(name.into_owned()))
    }

    fn store(&self, answers: Vec<OwnAnswer>) -> Result<(), BankError> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let file = File {
            version: FORMAT_VERSION,
            answers,
        };
        let tmp = self.path.with_extension("tmp");
        std::fs::write(
            &tmp,
            serde_json::to_vec_pretty(&file).map_err(std::io::Error::from)?,
        )?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

pub fn bank_path(data_dir: &Path) -> PathBuf {
    data_dir.join("answers.json")
}

/// The same for a question typed with other spaces, case or punctuation;
/// `None` without a single letter or digit.
fn question_id(question: &str) -> Option<String> {
    let plain: String = question
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    (!plain.is_empty()).then(|| hex::encode(&Sha256::digest(plain.as_bytes())[..8]))
}

/// One kind of personal question that interviews ask in many wordings and in
/// two languages. The search compares words, so each kind gets a word of its
/// own on both sides. English is matched as whole words.
struct Topic {
    name: &'static str,
    /// Enough on their own.
    sure: &'static [&'static str],
    /// Also said about systems ("這個架構的缺點"): they need [`PERSON`] and no [`THING`].
    unsure: &'static [&'static str],
}

#[rustfmt::skip]
const TOPICS: &[Topic] = &[
    Topic {
        name: "topicintro",
        sure: &["自我介紹", "介紹你自己", "介紹一下自己", "介紹一下你自己", "介紹自己", "about yourself", "introduce yourself"],
        unsure: &[],
    },
    Topic {
        name: "topicweakness",
        sure: &["不足的地方"],
        unsure: &["缺點", "弱點", "需要改進", "weakness", "weaknesses", "area of improvement", "areas for improvement"],
    },
    Topic {
        name: "topicstrength",
        sure: &["長處"],
        unsure: &["優點", "強項", "優勢", "strength", "strengths", "good at"],
    },
    Topic {
        name: "topicleaving",
        sure: &["離職", "換工作", "跳槽", "leave your", "leaving your", "left your", "change jobs", "changing jobs", "new job"],
        unsure: &["離開"],
    },
    Topic {
        name: "topicmotive",
        sure: &[
            "想加入", "想來我們", "選擇我們", "對我們公司", "對這個職位", "吸引你", "why do you want to work", "why do you want to join",
            "why us", "why this company", "why our company", "interested in this", "interested in our",
        ],
        unsure: &[],
    },
    Topic {
        name: "topicfailure",
        sure: &["搞砸", "挫折", "you failed", "犯過"],
        unsure: &["失敗", "犯錯", "failed", "failure", "failures", "mistake", "mistakes"],
    },
    Topic {
        name: "topicchallenge",
        sure: &[],
        unsure: &["挑戰", "困難", "難題", "最難", "challenge", "challenges", "challenging", "difficult", "hardest", "toughest"],
    },
    Topic {
        name: "topicconflict",
        sure: &["意見不合", "意見不同", "意見不一", "爭執", "吵架", "disagree", "disagreed", "disagreement"],
        unsure: &["衝突", "不同意", "conflict", "conflicts"],
    },
    Topic {
        name: "topicsalary",
        sure: &["薪水", "薪資", "年薪", "月薪", "salary"],
        unsure: &["待遇", "compensation"],
    },
    Topic {
        name: "topiccareer",
        sure: &["職涯", "生涯", "see yourself", "career goal", "career goals", "career plan", "career plans", "long-term goal", "long-term goals"],
        unsure: &["年後", "未來三", "未來五", "five years"],
    },
    Topic {
        name: "topicproud",
        sure: &["成就感", "自豪", "驕傲", "最大的成就", "proud", "proudest", "accomplishment", "accomplishments"],
        unsure: &["achievement", "achievements"],
    },
    Topic {
        name: "topicpressure",
        sure: &["抗壓", "很趕", "壓力大", "面對壓力", "under pressure", "under stress", "handle stress", "deal with stress", "tight deadline", "tight deadlines"],
        unsure: &["壓力", "stress", "pressure"],
    },
    Topic {
        name: "topicleading",
        sure: &["帶團隊", "帶人", "帶新人", "領導", "管理團隊", "lead a team", "leadership", "led a team"],
        unsure: &["指導", "mentor", "mentored"],
    },
];

/// The question is about the user or something that happened to them.
#[rustfmt::skip]
const PERSON: &[&str] = &["你", "您", "自己", "經驗", "經歷", "遇過", "現在的公司", "目前的公司", "上一份工作", "you", "your", "yourself", "a time"];
/// The question is about something technical, also with 你 in it ("你覺得這個架構…").
#[rustfmt::skip]
const THING: &[&str] = &[
    "架構", "設計", "方案", "做法", "寫法", "這題", "這段", "演算法", "框架", "服務", "頁面", "畫面", "測試", "流量", "使用者", "優缺點",
    "合併", "版本", "雜湊", "資料庫", "索引", "快取", "節點", "伺服器", "architecture", "design", "approach", "solution", "algorithm",
    "framework", "service", "services", "server", "servers", "system", "systems", "test", "tests", "testing", "merge", "hash", "database",
    "cache", "node", "nodes",
];

/// `word` is in `text` (lowercase); English only as whole words, so that
/// "test" is not found in "latest".
fn contains(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(at, _)| {
        let edge = |c: Option<char>| !c.is_some_and(|c| c.is_ascii_alphanumeric());
        !word.is_ascii()
            || (edge(text[..at].chars().next_back()) && edge(text[at + word.len()..].chars().next()))
    })
}

/// "Redis 的缺點", also in "你覺得 Redis 的缺點": the weakness of something else.
fn owned_by_something(text: &str) -> bool {
    ["缺點", "弱點", "優點", "強項", "優勢"].iter().any(|word| {
        text.match_indices(word).any(|(at, _)| {
            let owner = text[..at].trim_end().trim_end_matches("最大的");
            owner.strip_suffix('的').is_some_and(|o| {
                let o = o.trim_end();
                !["你", "您", "自己", "本人", "個人", "身上", "工作上"]
                    .iter()
                    .any(|p| o.ends_with(p))
            })
        })
    })
}

/// The kinds a question belongs to. A saved question counts as being about the
/// user even when it does not say so ("壓力大的時候怎麼處理？").
fn topics(question: &str, saved: bool) -> Vec<&'static str> {
    let lower = question.to_lowercase();
    let any = |words: &[&str]| words.iter().any(|w| contains(&lower, w));
    let personal = (saved || any(PERSON)) && !any(THING) && !owned_by_something(&lower);
    TOPICS
        .iter()
        .filter(|t| any(t.sure) || (personal && any(t.unsure)))
        .map(|t| t.name)
        .collect()
}

fn with_topics(question: &str, topics: &[&str]) -> String {
    format!("{question} {}", topics.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bank() -> (tempfile::TempDir, AnswerBank) {
        let dir = tempfile::tempdir().unwrap();
        let bank = AnswerBank::new(bank_path(&dir.path().join("new")));
        (dir, bank)
    }

    fn questions(bank: &AnswerBank) -> Vec<String> {
        bank.list().unwrap().into_iter().map(|a| a.question).collect()
    }

    #[test]
    fn saves_lists_and_removes() {
        let (_dir, bank) = bank();
        assert!(bank.list().unwrap().is_empty());
        assert!(bank.search("缺點").unwrap().is_empty());
        let a = bank.save(None, " 你的缺點\n是什麼？ ", " 我太急。 ").unwrap();
        bank.save(None, "為什麼離職？", "想做產品。").unwrap();
        assert!(!a.replaced);
        assert_eq!(questions(&bank), ["為什麼離職？", "你的缺點 是什麼？"]);
        assert_eq!(bank.list().unwrap()[1].answer, "我太急。");
        bank.remove(&a.id).unwrap();
        assert!(matches!(bank.remove(&a.id), Err(BankError::NotFound)));
        assert!(bank.search("缺點").unwrap().is_empty());
    }

    #[test]
    fn the_same_question_is_there_once() {
        let (_dir, bank) = bank();
        bank.save(None, "Why us?", "old").unwrap();
        bank.save(None, "你的缺點是什麼？", "a").unwrap();
        assert!(bank.save(None, "why US", "new").unwrap().replaced);
        let all = bank.list().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(
            (all[0].question.as_str(), all[0].answer.as_str()),
            ("why US", "new")
        );
    }

    #[test]
    fn editing_keeps_the_place_and_can_change_the_question() {
        let (_dir, bank) = bank();
        for q in ["c", "b", "a"] {
            bank.save(None, q, "x").unwrap();
        }
        let b = bank.list().unwrap()[1].id.clone();
        assert!(!bank.save(Some(&b), "b", "y").unwrap().replaced);
        assert!(!bank.save(Some(&b), "b2", "y").unwrap().replaced);
        assert_eq!(questions(&bank), ["a", "b2", "c"]);
        // Into a question that is there already, above or below: one is left.
        let b2 = bank.list().unwrap()[1].id.clone();
        assert!(bank.save(Some(&b2), "A", "z").unwrap().replaced);
        assert_eq!(questions(&bank), ["A", "c"]);
        // Removed in the meantime: added again.
        bank.save(Some(&b2), "d", "z").unwrap();
        assert_eq!(questions(&bank), ["d", "A", "c"]);
    }

    #[test]
    fn refuses_what_cannot_be_used() {
        let (_dir, bank) = bank();
        assert!(matches!(bank.save(None, "？", "x"), Err(BankError::Empty)));
        assert!(matches!(bank.save(None, "q", " \n"), Err(BankError::Empty)));
        let long = |n: usize| "字".repeat(n);
        assert!(matches!(
            bank.save(None, &long(301), "x"),
            Err(BankError::LongQuestion)
        ));
        assert!(matches!(
            bank.save(None, "q", &long(1001)),
            Err(BankError::LongAnswer(1001))
        ));
        bank.save(None, &long(300), &long(1000)).unwrap();
        for i in 1..MAX_ANSWERS {
            bank.save(None, &format!("q{i}"), "x").unwrap();
        }
        assert!(matches!(
            bank.save(None, "one more", "x"),
            Err(BankError::TooMany)
        ));
        bank.save(None, "q1", "changed").unwrap(); // no new one
    }

    #[test]
    fn a_damaged_file_is_kept_and_reported_once() {
        let (_dir, bank) = bank();
        bank.save(None, "q", "x").unwrap();
        for n in 1..=2 {
            std::fs::write(&bank.path, "{broken").unwrap();
            assert!(bank.search("q").unwrap().is_empty());
            *bank.lock() = None;
            let Err(BankError::Damaged(name)) = bank.save(None, "new", "x") else {
                panic!("not reported");
            };
            assert_eq!(name, format!("answers.damaged-{n}.json"));
            assert_eq!(std::fs::read(bank.path.with_file_name(name)).unwrap(), b"{broken");
            assert!(bank.list().unwrap().is_empty());
        }
        std::fs::write(&bank.path, r#"{"version":2,"answers":[]}"#).unwrap();
        assert!(matches!(bank.list(), Err(BankError::Damaged(_))));
    }

    /// Questions as a user would save them. [`TOPICS`] was written with these
    /// in mind, so the share right is a guard, not a measure of real use.
    const SAVED: &[&str] = &[
        "請自我介紹",
        "你最大的缺點是什麼？",
        "你的優勢是什麼？",
        "為什麼想離開現在的公司？",
        "為什麼想加入我們？",
        "說一個失敗的經驗",
        "遇過最困難的技術問題是什麼？",
        "和主管意見不合怎麼辦？",
        "期望薪資多少？",
        "五年後的職涯規劃",
        "最有成就感的專案",
        "壓力大的時候怎麼處理？",
        "有帶人的經驗嗎？",
        "為什麼選 Rust 不選 Go？",
        "結帳系統的快取怎麼設計？",
    ];
    /// (asked, the saved question it belongs to; -1 = none)
    const ASKED: &[(&str, i32)] = &[
        ("可以先簡單介紹一下你自己嗎？", 0),
        ("Could you tell me a little about yourself?", 0),
        ("你覺得自己有什麼弱點？", 1),
        ("What would you say is your biggest weakness?", 1),
        ("跟其他人比，你的強項在哪裡？", 2),
        ("What are your strengths?", 2),
        ("這次換工作的原因是什麼？", 3),
        ("Why are you leaving your current job?", 3),
        ("我們公司哪裡吸引你？", 4),
        ("Why do you want to work here?", 4),
        ("有沒有搞砸過什麼事？", 5),
        ("Tell me about a time you failed.", 5),
        ("你解決過最難的 bug 是什麼？", 6),
        ("What's the most challenging problem you've solved?", 6),
        ("跟同事起衝突的時候你會怎麼做？", 7),
        ("Tell me about a time you disagreed with your manager.", 7),
        ("你希望的待遇大概是多少？", 8),
        ("What are your salary expectations?", 8),
        ("Where do you see yourself in five years?", 9),
        ("What accomplishment are you most proud of?", 10),
        ("時程很趕的時候你怎麼安排？", 11),
        ("How do you handle stress?", 11),
        ("Have you ever led a team?", 12),
        ("你們當初為什麼用 Rust？", 13),
        ("快取的部分你是怎麼設計的？", 14),
        ("你們的測試流程長什麼樣子？", -1),
        ("TCP 和 UDP 差在哪裡？", -1),
        ("How does garbage collection work?", -1),
        ("聽得到我的聲音嗎？", -1),
        ("資料庫的索引怎麼選？", -1),
        // Personal words about technical things (review of PR 115).
        ("這個架構的缺點是什麼？", -1),
        ("你覺得這個架構的缺點是什麼？", -1),
        ("微服務跟單體各有什麼優缺點？", -1),
        ("Redis 的缺點是什麼？", -1),
        ("What are the weaknesses of this design?", -1),
        ("你會怎麼做 stress test？", -1),
        ("壓力測試要怎麼設計？", -1),
        ("How do you handle failover in this design?", -1),
        ("How do you deal with server failures?", -1),
        ("這題最困難的部分在哪？", -1),
        ("如果使用者離開頁面要怎麼存狀態？", -1),
        ("三年後的流量怎麼估？", -1),
        ("雜湊衝突怎麼處理？", -1),
        ("git merge conflict 你怎麼解？", -1),
        // Still found, not only in the words of the list above.
        ("為什麼想離開現在的公司？", 3),
        ("說一次失敗的經驗。", 5),
        ("你有什麼需要改進的地方？", 1),
        ("壓力大怎麼辦？", 11),
        // Nouns that no list can name (second review).
        ("你覺得 Redis 的缺點是什麼？", -1),
        ("遞迴的缺點是什麼？", -1),
        ("樂觀鎖跟悲觀鎖哪個比較好，各自的缺點？", -1),
        ("多執行緒最難的地方在哪？", -1),
        ("分散式交易有什麼挑戰？", -1),
        ("你自己最大的弱點呢？", 1),
        ("你工作上的優點是什麼？", 2),
    ];

    #[test]
    fn finds_the_same_kind_of_question_in_other_words_and_in_english() {
        let (_dir, bank) = bank();
        for (i, q) in SAVED.iter().enumerate() {
            bank.save(None, q, &format!("答案{i}")).unwrap();
        }
        let mut wrong = Vec::new();
        for (asked, want) in ASKED {
            let got = bank.search(asked).unwrap();
            assert!(got.len() <= MAX_PICKED);
            let first = got.first().map(|a| a.question.as_str());
            let want = usize::try_from(*want).ok().map(|i| SAVED[i]);
            if first != want {
                wrong.push(format!("{asked}: {first:?}, not {want:?}"));
            }
        }
        // Words only, so not all: the gate keeps it from getting worse.
        assert!(wrong.len() * 10 <= ASKED.len(), "{wrong:#?}");
        eprintln!(
            "{} of {} right; wrong: {wrong:#?}",
            ASKED.len() - wrong.len(),
            ASKED.len()
        );
    }
}
