//! Personal knowledge base (#51): notes, project documents and question banks
//! the user adds in Settings. Files are read and split into passages on this
//! computer (ADR 0014); nothing here talks to the network.

use crate::document::{self, DocError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Longer documents are cut, and the list says so.
pub const MAX_DOC_CHARS: usize = 200_000;
/// More documents than this are refused.
pub const MAX_DOCS: usize = 50;
/// A passage shorter than this takes in the next paragraph (a question line
/// and its answer, a short list). Longer paragraphs stand alone: small
/// passages are found more precisely and cost less in the prompt.
const MIN_PASSAGE_CHARS: usize = 80;
/// No passage is longer than this.
const MAX_PASSAGE_CHARS: usize = 600;
const FORMAT_VERSION: u32 = 1;

/// A piece of a document that can go into a prompt on its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    /// Markdown headings it stands under, outermost first ("專案 › 結帳系統").
    pub heading: String,
    pub text: String,
}

/// One added file, as stored (`<id>.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Doc {
    version: u32,
    pub name: String,
    /// Size of the original file in bytes.
    pub size: u64,
    pub truncated: bool,
    pub passages: Vec<Passage>,
}

/// A row in the Settings list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocInfo {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub passages: usize,
    pub truncated: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum KnowledgeError {
    #[error(transparent)]
    Document(#[from] DocError),
    #[error("知識庫最多 {MAX_DOCS} 個檔案，請先移除不需要的")]
    TooMany,
    #[error("無法存取知識庫：{0}")]
    Io(#[from] std::io::Error),
    #[error("找不到這個檔案")]
    NotFound,
}

/// The documents on disk: one JSON file each, in `dir`.
#[derive(Debug, Clone)]
pub struct Library {
    dir: PathBuf,
}

impl Library {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// Extract, split and store a file. Adding the same name again replaces it.
    pub fn add(&self, name: &str, bytes: &[u8]) -> Result<DocInfo, KnowledgeError> {
        let name = clean_name(name);
        let id = doc_id(&name);
        let path = self.path(&id);
        // Counts what the list shows: a damaged file could not be removed there.
        if !path.exists() && self.load()?.len() >= MAX_DOCS {
            return Err(KnowledgeError::TooMany);
        }
        let extracted = document::extract_up_to(&name, bytes, MAX_DOC_CHARS)?;
        let passages = split(&extracted.text);
        if passages.is_empty() {
            return Err(DocError::Empty.into());
        }
        let doc = Doc {
            version: FORMAT_VERSION,
            name,
            size: bytes.len() as u64,
            truncated: extracted.truncated,
            passages,
        };
        std::fs::create_dir_all(&self.dir)?;
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(&doc).map_err(std::io::Error::from)?)?;
        std::fs::rename(&tmp, &path)?;
        Ok(info(id, &doc))
    }

    pub fn remove(&self, id: &str) -> Result<(), KnowledgeError> {
        if !is_id(id) {
            return Err(KnowledgeError::NotFound);
        }
        match std::fs::remove_file(self.path(id)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(KnowledgeError::NotFound),
            other => Ok(other?),
        }
    }

    /// Every readable document by name. Files of another version or damaged
    /// ones are left out: they can be added again.
    pub fn load(&self) -> Result<Vec<(String, Doc)>, KnowledgeError> {
        let mut docs = Vec::new();
        for id in self.ids()? {
            let Ok(bytes) = std::fs::read(self.path(&id)) else {
                continue;
            };
            match serde_json::from_slice::<Doc>(&bytes) {
                Ok(doc) if doc.version == FORMAT_VERSION => docs.push((id, doc)),
                _ => {}
            }
        }
        docs.sort_by(|a, b| (&a.1.name, &a.0).cmp(&(&b.1.name, &b.0)));
        Ok(docs)
    }

    pub fn list(&self) -> Result<Vec<DocInfo>, KnowledgeError> {
        Ok(self.load()?.into_iter().map(|(id, doc)| info(id, &doc)).collect())
    }

    fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    fn ids(&self) -> Result<Vec<String>, KnowledgeError> {
        let entries = match std::fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut ids = Vec::new();
        for entry in entries {
            let path = entry?.path();
            if path.extension().is_some_and(|e| e == "json") {
                if let Some(id) = path.file_stem().and_then(|s| s.to_str()) {
                    if is_id(id) {
                        ids.push(id.to_string());
                    }
                }
            }
        }
        Ok(ids)
    }
}

fn info(id: String, doc: &Doc) -> DocInfo {
    DocInfo {
        id,
        name: doc.name.clone(),
        size: doc.size,
        passages: doc.passages.len(),
        truncated: doc.truncated,
    }
}

/// The name only (no folders), on one line.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let base: String = base.chars().filter(|c| !c.is_control()).collect();
    let base = base.trim();
    if base.is_empty() {
        "檔案".into()
    } else {
        base.into()
    }
}

/// File name on disk: never made from the user's file name directly, which
/// may hold characters Windows refuses. Windows names ignore case, so does this.
fn doc_id(name: &str) -> String {
    hex::encode(&Sha256::digest(name.to_lowercase().as_bytes())[..8])
}

fn is_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Split text into passages: at Markdown headings and blank lines, short
/// neighbours joined, long paragraphs cut at line or sentence ends.
pub fn split(text: &str) -> Vec<Passage> {
    let mut out: Vec<Passage> = Vec::new();
    let mut headings: Vec<(usize, String)> = Vec::new();
    let mut pending = String::new();
    let mut paragraph = String::new();
    let mut fenced = false;

    fn heading_path(headings: &[(usize, String)]) -> String {
        let names: Vec<&str> = headings.iter().map(|(_, t)| t.as_str()).collect();
        names.join(" › ")
    }
    fn flush(out: &mut Vec<Passage>, headings: &[(usize, String)], pending: &mut String) {
        let text = std::mem::take(pending);
        let text = text.trim();
        // Text without a letter or digit ("---", "* * *") says nothing.
        if text.chars().any(char::is_alphanumeric) {
            out.push(Passage {
                heading: heading_path(headings),
                text: text.to_string(),
            });
        }
    }
    fn end_paragraph(
        out: &mut Vec<Passage>,
        headings: &[(usize, String)],
        pending: &mut String,
        paragraph: &mut String,
    ) {
        let p = std::mem::take(paragraph);
        for piece in pieces(p.trim_matches('\n')) {
            let had = pending.chars().count();
            if had >= MIN_PASSAGE_CHARS || had + piece.chars().count() + 2 > MAX_PASSAGE_CHARS {
                flush(out, headings, pending);
            }
            if !pending.is_empty() {
                pending.push_str("\n\n");
            }
            pending.push_str(&piece);
        }
    }

    for line in text.lines() {
        let line = line.trim_end();
        if line.trim_start().starts_with("```") {
            fenced = !fenced;
        }
        if !fenced {
            if let Some((level, title)) = markdown_heading(line) {
                end_paragraph(&mut out, &headings, &mut pending, &mut paragraph);
                flush(&mut out, &headings, &mut pending);
                headings.retain(|(l, _)| *l < level);
                headings.push((level, title));
                continue;
            }
            if line.trim().is_empty() {
                end_paragraph(&mut out, &headings, &mut pending, &mut paragraph);
                continue;
            }
        }
        if !paragraph.is_empty() {
            paragraph.push('\n');
        }
        paragraph.push_str(line);
    }
    end_paragraph(&mut out, &headings, &mut pending, &mut paragraph);
    flush(&mut out, &headings, &mut pending);
    out
}

fn markdown_heading(line: &str) -> Option<(usize, String)> {
    let level = line.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let title = line[level..].strip_prefix([' ', '\t'])?;
    let title: String = title
        .trim()
        .trim_end_matches('#')
        .trim()
        .chars()
        .take(80)
        .collect();
    (!title.is_empty()).then_some((level, title))
}

/// A paragraph in parts of at most [`MAX_PASSAGE_CHARS`], cut at the best
/// place in the second half of the part: a line end, else a sentence end,
/// else a space, else anywhere.
fn pieces(paragraph: &str) -> Vec<String> {
    let chars: Vec<char> = paragraph.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    while chars.len() - start > MAX_PASSAGE_CHARS {
        let end = start + MAX_PASSAGE_CHARS;
        let half = start + MAX_PASSAGE_CHARS / 2;
        let last = |want: &dyn Fn(usize) -> bool| (half..end).rev().find(|&i| want(i));
        let cut = last(&|i| chars[i] == '\n')
            .or_else(|| {
                last(&|i| {
                    matches!(chars[i], '。' | '！' | '？' | '；')
                        // "3.5" and "e.g." in the middle of a word are no sentence end.
                        || (matches!(chars[i], '.' | '!' | '?' | ';')
                            && chars.get(i + 1).is_some_and(|c| c.is_whitespace()))
                })
            })
            .or_else(|| last(&|i| chars[i].is_whitespace()))
            .map_or(end, |i| i + 1);
        out.push(chars[start..cut].iter().collect::<String>());
        start = cut;
    }
    out.push(chars[start..].iter().collect::<String>());
    out.iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Where the library lives inside the app's data folder.
pub fn library_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("knowledge")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lens(ps: &[Passage]) -> Vec<usize> {
        ps.iter().map(|p| p.text.chars().count()).collect()
    }
    /// Everything but white space, to check that no text is lost.
    fn squash<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
        parts
            .into_iter()
            .flat_map(str::chars)
            .filter(|c| !c.is_whitespace())
            .collect()
    }

    #[test]
    fn empty_and_decoration_only_text_has_no_passages() {
        assert!(split("").is_empty());
        assert!(split(" \n\n\t\n").is_empty());
        assert!(split("# 只有標題\n\n---\n").is_empty());
    }

    #[test]
    fn headings_start_passages_and_give_the_path() {
        let ps = split(
            "前言\n# 專案\n## 結帳系統\n延遲降了 40%。\n## 搜尋\n換成倒排索引。\n# 其他\n#hashtag 不是標題\n",
        );
        let got: Vec<(&str, &str)> = ps.iter().map(|p| (p.heading.as_str(), p.text.as_str())).collect();
        assert_eq!(
            got,
            [
                ("", "前言"),
                ("專案 › 結帳系統", "延遲降了 40%。"),
                ("專案 › 搜尋", "換成倒排索引。"),
                ("其他", "#hashtag 不是標題"),
            ]
        );
    }

    #[test]
    fn short_paragraphs_are_joined_until_long_enough() {
        let text = vec!["這是一段大約二十個字的短段落，用來測試合併。"; 60].join("\n\n");
        let ps = split(&text);
        assert!(ps.len() > 1);
        for n in &lens(&ps)[..ps.len() - 1] {
            assert!((MIN_PASSAGE_CHARS..MIN_PASSAGE_CHARS * 2).contains(n), "{n}");
        }
        assert_eq!(
            squash(ps.iter().map(|p| p.text.as_str())),
            squash([text.as_str()])
        );
    }

    #[test]
    fn long_mixed_paragraph_is_cut_at_sentence_ends() {
        let s = "我們用 Kafka 把 order events 切成 3.5 MB 的批次。Then the consumer retries twice. ";
        let text = s.repeat(40);
        let ps = split(&text);
        assert!(ps.len() > 3);
        for p in &ps {
            assert!(p.text.chars().count() <= MAX_PASSAGE_CHARS);
            assert!(p.text.ends_with(['。', '.']), "{}", p.text);
            assert!(!p.text.ends_with("3."));
        }
        assert_eq!(
            squash(ps.iter().map(|p| p.text.as_str())),
            squash([text.as_str()])
        );
    }

    #[test]
    fn text_without_any_break_is_still_cut() {
        let text = "字".repeat(MAX_PASSAGE_CHARS * 2 + 1);
        let ps = split(&text);
        assert_eq!(lens(&ps), [MAX_PASSAGE_CHARS, MAX_PASSAGE_CHARS, 1]);
        // Emoji and other characters of several bytes are never cut in half.
        split(&"👩‍💻".repeat(900));
    }

    #[test]
    fn code_blocks_keep_their_comments_and_blank_lines() {
        let ps = split("## 部署\n```sh\n# not a heading\n\nmake deploy\n```\n完成。");
        assert_eq!(ps.len(), 1);
        assert_eq!(ps[0].heading, "部署");
        assert!(ps[0].text.contains("# not a heading\n\nmake deploy"));
    }

    fn library() -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(library_dir(dir.path()));
        (dir, lib)
    }

    #[test]
    fn add_list_replace_remove() {
        let (_dir, lib) = library();
        assert!(lib.list().unwrap().is_empty());
        let b = lib.add("題庫.md", "# Q\n為什麼離職？".as_bytes()).unwrap();
        let a = lib.add("C:\\文件\\Notes.txt", b"checkout project").unwrap();
        assert_eq!(a.name, "Notes.txt");
        assert_eq!(a.size, 16);
        assert_eq!(lib.list().unwrap(), [a.clone(), b.clone()]);

        // The same name again (Windows ignores case) replaces the old text.
        let a2 = lib.add("notes.TXT", b"search project").unwrap();
        assert_eq!(a2.id, a.id);
        let docs = lib.load().unwrap();
        assert_eq!(docs.len(), 2);
        assert!(docs.iter().any(|(_, d)| d.passages[0].text == "search project"));

        lib.remove(&b.id).unwrap();
        assert!(matches!(lib.remove(&b.id), Err(KnowledgeError::NotFound)));
        assert_eq!(lib.list().unwrap().len(), 1);
    }

    #[test]
    fn failed_add_keeps_the_old_version() {
        let (_dir, lib) = library();
        lib.add("a.md", "舊內容".as_bytes()).unwrap();
        assert!(matches!(
            lib.add("a.md", b"   "),
            Err(KnowledgeError::Document(DocError::Empty))
        ));
        assert!(matches!(
            lib.add("a.exe", b"MZ"),
            Err(KnowledgeError::Document(DocError::Unsupported))
        ));
        assert_eq!(lib.load().unwrap()[0].1.passages[0].text, "舊內容");
    }

    #[test]
    fn remove_cannot_leave_the_folder() {
        let (dir, lib) = library();
        let outside = dir.path().join("settings.json");
        std::fs::write(&outside, "{}").unwrap();
        assert!(lib.remove("../settings").is_err());
        assert!(outside.exists());
    }

    #[test]
    fn damaged_and_foreign_files_are_left_out() {
        let (_dir, lib) = library();
        lib.add("a.md", b"hello").unwrap();
        std::fs::write(lib.dir.join("0123456789abcdef.json"), "{ broken").unwrap();
        std::fs::write(lib.dir.join("readme.txt"), "x").unwrap();
        assert_eq!(lib.list().unwrap().len(), 1);
    }

    #[test]
    fn number_of_documents_is_limited_but_replacing_still_works() {
        let (_dir, lib) = library();
        // A damaged file is not listed, so it must not take a place either.
        std::fs::create_dir_all(&lib.dir).unwrap();
        std::fs::write(lib.dir.join("0123456789abcdef.json"), "{ broken").unwrap();
        for i in 0..MAX_DOCS {
            lib.add(&format!("{i}.txt"), b"text").unwrap();
        }
        assert!(matches!(
            lib.add("one-more.txt", b"text"),
            Err(KnowledgeError::TooMany)
        ));
        lib.add("0.txt", b"new text").unwrap();
    }

    #[test]
    fn long_documents_are_cut_and_say_so() {
        let (_dir, lib) = library();
        let text = "專案紀錄。\n".repeat(MAX_DOC_CHARS / 5);
        let doc = lib.add("long.txt", text.as_bytes()).unwrap();
        assert!(doc.truncated);
        // Far more than an imported resume may hold.
        let kept: usize = lib.load().unwrap()[0]
            .1
            .passages
            .iter()
            .map(|p| p.text.chars().count())
            .sum();
        assert!(kept > document::MAX_TEXT_CHARS * 5, "{kept}");
    }
}
