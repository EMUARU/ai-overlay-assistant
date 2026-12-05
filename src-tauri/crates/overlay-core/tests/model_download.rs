//! Downloader tests against a local HTTP server, plus an opt-in network test
//! that checks the pinned hashes against Hugging Face.

use overlay_core::models::{self, download, DownloadError};
use sha2::{Digest, Sha256};
use std::sync::atomic::AtomicBool;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn serve(body: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = listener.accept().await.unwrap();
            let body = body.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let _ = s.read(&mut buf).await;
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(head.as_bytes()).await;
                for chunk in body.chunks(8192) {
                    let _ = s.write_all(chunk).await;
                }
            });
        }
    });
    format!("http://{addr}/model.bin")
}

fn sha(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

#[tokio::test]
async fn verified_download_lands_in_place_with_progress() {
    let body: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    let url = serve(body.clone()).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("models").join("m.bin");
    let mut calls = Vec::new();
    download(&url, &dest, &sha(&body), None, &AtomicBool::new(false), |d, t| {
        calls.push((d, t))
    })
    .await
    .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), body);
    assert!(!dest.with_extension("part").exists());
    assert_eq!(calls.first(), Some(&(0, Some(200_000))));
    assert_eq!(calls.last(), Some(&(200_000, Some(200_000))));
}

#[tokio::test]
async fn hash_mismatch_deletes_file() {
    let url = serve(b"tampered".to_vec()).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let err = download(
        &url,
        &dest,
        &sha(b"original"),
        None,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .await
    .unwrap_err();
    assert!(matches!(err, DownloadError::HashMismatch { .. }), "{err}");
    assert!(!dest.exists());
    assert!(!dest.with_extension("part").exists());
}

#[tokio::test]
async fn cancel_stops_and_cleans_up() {
    let url = serve(vec![7u8; 500_000]).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let err = download(
        &url,
        &dest,
        &"0".repeat(64),
        None,
        &AtomicBool::new(true),
        |_, _| {},
    )
    .await
    .unwrap_err();
    assert!(matches!(err, DownloadError::Cancelled));
    assert!(!dest.exists() && !dest.with_extension("part").exists());
}

#[tokio::test]
async fn http_error_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let err = download(
        "http://127.0.0.1:9/none",
        &dir.path().join("m.bin"),
        &"0".repeat(64),
        None,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .await
    .unwrap_err();
    assert!(matches!(err, DownloadError::Http(_)));
}

#[tokio::test]
async fn refuses_unencrypted_remote_urls() {
    let dir = tempfile::tempdir().unwrap();
    let err = download(
        "http://example.com/m.bin",
        &dir.path().join("m.bin"),
        &"0".repeat(64),
        None,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("未加密"), "{err}");
}

/// Network: run with `cargo test -- --ignored`. Hugging Face reports each LFS
/// file's SHA-256 and size in `x-linked-etag` / `x-linked-size` on the redirect.
#[tokio::test]
#[ignore = "needs network access to huggingface.co"]
async fn pinned_hashes_match_hugging_face() {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    for m in models::MODELS {
        let url = format!("{}/{}", models::BASE_URL, m.file);
        let resp = client.head(&url).send().await.unwrap();
        let h = resp.headers();
        let etag = h
            .get("x-linked-etag")
            .expect("x-linked-etag")
            .to_str()
            .unwrap()
            .trim_matches('"')
            .to_string();
        let size: u64 = h
            .get("x-linked-size")
            .expect("x-linked-size")
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(etag, m.sha256, "{}", m.file);
        assert_eq!(size, m.size, "{}", m.file);
    }
}
