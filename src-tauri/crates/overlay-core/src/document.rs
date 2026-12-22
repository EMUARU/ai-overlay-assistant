//! Text extraction from resumes and job descriptions (#16): PDF, DOCX, TXT
//! and MD. Everything runs locally on the bytes the user picked; nothing is
//! uploaded anywhere.

use std::io::Read;

/// Files bigger than this are refused before parsing.
pub const MAX_FILE_BYTES: usize = 20 * 1024 * 1024;
/// Extracted text longer than this is cut (the whole background field holds 50,000).
pub const MAX_TEXT_CHARS: usize = 20_000;
/// `word/document.xml` bigger than this (uncompressed) is treated as invalid.
const MAX_DOCX_XML_BYTES: u64 = 30 * 1024 * 1024;
/// Fewer letters than this per page means the PDF is (almost) only images.
const MIN_LETTERS_PER_PAGE: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extracted {
    pub text: String,
    /// Page count for PDFs.
    pub pages: Option<usize>,
    /// The text was longer than the limit and was cut.
    pub truncated: bool,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DocError {
    #[error("只支援 PDF、Word（.docx）、TXT、MD 檔")]
    Unsupported,
    #[error("檔案超過 20 MB")]
    TooLarge,
    #[error("這個 PDF 看起來是掃描的圖片，沒有可以抽出的文字。請改用 Word 或文字檔，或把內容貼進背景資料")]
    Scanned,
    #[error("這個 PDF 有密碼保護，請先解除密碼再匯入")]
    Encrypted,
    #[error("看不懂這個文字檔的編碼，請用記事本另存成 UTF-8 再匯入")]
    Encoding,
    #[error("檔案裡沒有文字")]
    Empty,
    #[error("檔案讀不出來（可能已損壞）：{0}")]
    Invalid(String),
}

enum Kind {
    Pdf,
    Docx,
    Text,
}

fn kind(file_name: &str, bytes: &[u8]) -> Result<Kind, DocError> {
    let lower = file_name.to_lowercase();
    if bytes.starts_with(b"%PDF") {
        return Ok(Kind::Pdf);
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return if lower.ends_with(".docx") {
            Ok(Kind::Docx)
        } else {
            Err(DocError::Unsupported)
        };
    }
    if lower.ends_with(".pdf") || lower.ends_with(".docx") {
        return Err(DocError::Invalid("檔案內容和副檔名不符".into()));
    }
    if [".txt", ".md", ".markdown", ".text"]
        .iter()
        .any(|e| lower.ends_with(e))
    {
        return Ok(Kind::Text);
    }
    Err(DocError::Unsupported)
}

/// Extracts plain text from a picked file. `file_name` decides TXT/MD/DOCX;
/// PDFs are recognised by their header.
pub fn extract(file_name: &str, bytes: &[u8]) -> Result<Extracted, DocError> {
    extract_up_to(file_name, bytes, MAX_TEXT_CHARS)
}

/// [`extract`] with another length limit (the knowledge base keeps more, #51).
pub fn extract_up_to(file_name: &str, bytes: &[u8], max_chars: usize) -> Result<Extracted, DocError> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(DocError::TooLarge);
    }
    let (raw, pages) = match kind(file_name, bytes)? {
        Kind::Pdf => {
            let (text, pages) = pdf_text(bytes)?;
            (text, Some(pages))
        }
        Kind::Docx => (docx_text(bytes)?, None),
        Kind::Text => (decode_text(bytes)?, None),
    };
    let text = tidy(&raw);
    if let Some(pages) = pages {
        let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
        if letters < MIN_LETTERS_PER_PAGE * pages.max(1) {
            return Err(DocError::Scanned);
        }
    }
    if text.is_empty() {
        return Err(DocError::Empty);
    }
    let truncated = text.chars().count() > max_chars;
    let text = if truncated {
        text.chars().take(max_chars).collect()
    } else {
        text
    };
    Ok(Extracted {
        text,
        pages,
        truncated,
    })
}

fn pdf_text(bytes: &[u8]) -> Result<(String, usize), DocError> {
    // The PDF parser can panic on malformed files; a bad file must not take the app down.
    // This needs the default `panic = "unwind"`; `abort` would end the app here.
    let result = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem_by_pages(bytes));
    match result {
        Ok(Ok(pages)) => {
            let count = pages.len();
            Ok((pages.join("\n\n"), count))
        }
        Ok(Err(e)) => {
            let msg = e.to_string();
            let low = msg.to_lowercase();
            if low.contains("decrypt") || low.contains("password") || low.contains("encrypt") {
                Err(DocError::Encrypted)
            } else {
                Err(DocError::Invalid(msg))
            }
        }
        Err(_) => Err(DocError::Invalid("PDF 格式無法解析".into())),
    }
}

fn docx_text(bytes: &[u8]) -> Result<String, DocError> {
    let invalid = |e: &dyn std::fmt::Display| DocError::Invalid(e.to_string());
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| invalid(&e))?;
    let file = archive
        .by_name("word/document.xml")
        .map_err(|_| DocError::Invalid("不是 Word 文件".into()))?;
    if file.size() > MAX_DOCX_XML_BYTES {
        return Err(DocError::TooLarge);
    }
    let mut xml = String::new();
    file.take(MAX_DOCX_XML_BYTES)
        .read_to_string(&mut xml)
        .map_err(|e| invalid(&e))?;
    docx_xml_text(&xml).map_err(|e| invalid(&e))
}

/// Text of WordprocessingML: paragraphs become lines, table cells are joined
/// with " | " and rows become lines.
fn docx_xml_text(xml: &str) -> Result<String, quick_xml::Error> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut out = String::new();
    let mut in_text = false;
    // Open table cells and rows, innermost last: a cell can hold another table.
    let mut cells: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    loop {
        let event = reader.read_event()?;
        // Text goes into the current cell when inside a table.
        let in_cell = !cells.is_empty();
        let sink = cells.last_mut().unwrap_or(&mut out);
        match event {
            Event::Start(e) => match e.local_name().as_ref() {
                "t" => in_text = true,
                "tr" => rows.push(Vec::new()),
                "tc" => cells.push(String::new()),
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                "tab" => sink.push('\t'),
                "br" | "cr" => sink.push(if in_cell { ' ' } else { '\n' }),
                _ => {}
            },
            Event::Text(t) if in_text => {
                sink.push_str(&t.xml10_content());
            }
            Event::GeneralRef(r) if in_text => {
                // `&#x4E2D;` as well as the five named ones.
                let c = match r.as_ref() {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ => r.resolve_char_ref().ok().flatten(),
                };
                sink.extend(c);
            }
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => sink.push(if in_cell { ' ' } else { '\n' }),
                "tc" => {
                    let cell = cells.pop().unwrap_or_default();
                    if let Some(row) = rows.last_mut() {
                        row.push(cell.trim().to_string());
                    }
                }
                "tr" => {
                    sink.push_str(&rows.pop().unwrap_or_default().join(" | "));
                    sink.push(if in_cell { ' ' } else { '\n' });
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(out)
}

/// UTF-8 (with or without BOM) or UTF-16 with BOM; anything else is read as
/// Big5, the usual legacy encoding for Traditional Chinese text files.
fn decode_text(bytes: &[u8]) -> Result<String, DocError> {
    if let Some((enc, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        return Ok(enc.decode_without_bom_handling(&bytes[bom..]).0.into_owned());
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Ok(s.to_string());
    }
    let (text, had_errors) = encoding_rs::BIG5.decode_without_bom_handling(bytes);
    if had_errors {
        return Err(DocError::Encoding);
    }
    Ok(text.into_owned())
}

/// Normalises line endings, drops control characters, collapses runs of
/// spaces, trims each line and
/// keeps at most one blank line in a row.
fn tidy(raw: &str) -> String {
    let unified = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(unified.len());
    let mut blank = 0;
    for line in unified.lines() {
        let mut line: String = line.chars().filter(|c| !c.is_control() || *c == '\t').collect();
        // PDF text often has runs of spaces where glyphs were positioned apart.
        while line.contains("  ") {
            line = line.replace("  ", " ");
        }
        let line = line.trim();
        if line.is_empty() {
            blank += 1;
            if blank == 1 && !out.is_empty() {
                out.push('\n');
            }
            continue;
        }
        blank = 0;
        out.push_str(line);
        out.push('\n');
    }
    out.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_utf8_bom_utf16_and_big5() {
        assert_eq!(
            extract("a.txt", "\u{feff}你好\r\n\r\n\r\n世界".as_bytes())
                .unwrap()
                .text,
            "你好\n\n世界"
        );
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain("履歷".encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(extract("a.md", &utf16).unwrap().text, "履歷");
        let (big5, _, _) = encoding_rs::BIG5.encode("資深工程師");
        assert_eq!(extract("NOTES.TXT", &big5).unwrap().text, "資深工程師");
    }

    #[test]
    fn refuses_other_files_and_mismatched_contents() {
        assert_eq!(extract("photo.png", b"\x89PNG"), Err(DocError::Unsupported));
        assert_eq!(
            extract("old.doc", b"\xD0\xCF\x11\xE0"),
            Err(DocError::Unsupported)
        );
        assert_eq!(extract("x.xlsx", b"PK\x03\x04rest"), Err(DocError::Unsupported));
        assert!(matches!(extract("cv.pdf", b"hello"), Err(DocError::Invalid(_))));
        assert_eq!(extract("blank.txt", b"  \n\t\n"), Err(DocError::Empty));
        assert_eq!(
            extract("big.txt", &vec![b'a'; MAX_FILE_BYTES + 1]),
            Err(DocError::TooLarge)
        );
    }

    #[test]
    fn long_text_is_cut_and_flagged() {
        let long = "字".repeat(MAX_TEXT_CHARS + 5);
        let e = extract("a.txt", long.as_bytes()).unwrap();
        assert!(e.truncated);
        assert_eq!(e.text.chars().count(), MAX_TEXT_CHARS);
    }

    #[test]
    fn docx_xml_paragraphs_breaks_tables_and_entities() {
        let xml = r#"<w:document xmlns:w="x"><w:body>
<w:p><w:r><w:t>第一段</w:t></w:r><w:r><w:t xml:space="preserve"> A &amp; B</w:t></w:r></w:p>
<w:p><w:r><w:t>上</w:t><w:br/><w:t>下</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>技能</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Rust</w:t></w:r></w:p><w:p><w:r><w:t>Go</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>"#;
        assert_eq!(
            tidy(&docx_xml_text(xml).unwrap()),
            "第一段 A & B\n上\n下\n技能 | Rust Go"
        );
    }

    #[test]
    fn docx_numeric_references_and_nested_tables() {
        let xml = r#"<w:document xmlns:w="x"><w:body>
<w:p><w:r><w:t>&#x4E2D;&#25991; &unknown;ok</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>外</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>內一</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>內二</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>後</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>右</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>"#;
        assert_eq!(
            tidy(&docx_xml_text(xml).unwrap()),
            "中文 ok\n外 內一 | 內二 後 | 右"
        );
    }

    #[test]
    fn text_in_an_unknown_encoding_is_refused_not_garbled() {
        // 0xFF starts no Big5 character.
        assert_eq!(extract("a.txt", b"abc\xFF\xFFdef"), Err(DocError::Encoding));
    }

    #[test]
    fn a_broken_zip_or_pdf_is_an_error_not_a_panic() {
        assert!(matches!(
            extract("cv.docx", b"PK\x03\x04garbage"),
            Err(DocError::Invalid(_))
        ));
        assert!(matches!(
            extract("cv.pdf", b"%PDF-1.7\n%garbage"),
            Err(DocError::Invalid(_))
        ));
    }
}
