//! Real files (#16): a Word resume, the same resume printed to PDF by
//! LibreOffice, a two-page job description printed by Chromium (CID fonts,
//! like Word's PDFs), a scanned PDF and a Big5 text file. All sample data.

use overlay_core::document::{extract, DocError};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/tests/fixtures/documents/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

#[test]
fn word_resume_keeps_paragraphs_and_table_rows() {
    let e = extract("resume-sample.docx", &fixture("resume-sample.docx")).unwrap();
    assert!(
        e.text
            .starts_with("王小明 履歷（範例）\n後端工程師，五年 Go 與 Rust 經驗。"),
        "{}",
        e.text
    );
    assert!(e.text.contains("p95 延遲從 800 ms 降到 120 ms"));
    assert!(
        e.text.contains("技能 | Rust、Kubernetes\n語言 | 中文、English"),
        "{}",
        e.text
    );
    assert_eq!(e.pages, None);
}

#[test]
fn pdf_resume_from_libreoffice() {
    let e = extract("resume-sample.pdf", &fixture("resume-sample.pdf")).unwrap();
    assert_eq!(e.pages, Some(1));
    for want in [
        "王小明 履歷（範例）\n",
        "五年 Go 與 Rust 經驗。",
        "從 800 ms 降到 120 ms",
        "技能 Rust、Kubernetes",
    ] {
        assert!(e.text.contains(want), "missing {want} in {}", e.text);
    }
}

#[test]
fn pdf_job_description_with_cid_fonts_two_pages() {
    let e = extract("jd-sample.pdf", &fixture("jd-sample.pdf")).unwrap();
    assert_eq!(e.pages, Some(2));
    let flat: String = e.text.split_whitespace().collect();
    for want in ["職缺說明（範例）", "熟悉Rust、gRPC", "第二頁：福利年終2個月"] {
        assert!(flat.contains(want), "missing {want} in {}", e.text);
    }
}

#[test]
fn scanned_pdf_is_reported() {
    assert_eq!(
        extract("scan.pdf", &fixture("scanned-sample.pdf")),
        Err(DocError::Scanned)
    );
}

#[test]
fn big5_text_file() {
    let e = extract("notes-big5.txt", &fixture("notes-big5.txt")).unwrap();
    assert_eq!(e.text, "職缺：資深後端工程師\n需要 Rust 經驗");
}
