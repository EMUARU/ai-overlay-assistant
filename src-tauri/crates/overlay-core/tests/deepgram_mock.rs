//! End-to-end tests of the Deepgram client against a local mock server that
//! speaks the same WebSocket protocol.

use futures_util::{SinkExt, StreamExt};
use overlay_core::deepgram::{run, Backoff, DeepgramConfig};
use overlay_core::stt::SttEvent;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

#[derive(Default, Debug)]
struct Seen {
    connections: usize,
    auth_headers: Vec<String>,
    queries: Vec<String>,
    audio_bytes: usize,
    texts: Vec<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// Answer every binary frame with a result; finish on CloseStream.
    Normal,
    /// Reject the handshake with 401.
    Unauthorized,
    /// Drop the first connection after the first audio frame.
    DropFirst,
}

fn results(text: &str, is_final: bool) -> String {
    serde_json::json!({
        "type": "Results", "is_final": is_final, "speech_final": is_final,
        "start": 0.0, "duration": 0.5,
        "channel": {"alternatives": [{"transcript": text, "confidence": 0.9}]}
    })
    .to_string()
}

async fn mock_server(mode: Mode) -> (String, Arc<Mutex<Seen>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let seen2 = seen.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let seen = seen2.clone();
            tokio::spawn(async move {
                let conn_no = {
                    let mut s = seen.lock().unwrap();
                    s.connections += 1;
                    s.connections
                };
                let seen_hs = seen.clone();
                let callback = move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                    let mut s = seen_hs.lock().unwrap();
                    s.auth_headers.push(
                        req.headers()
                            .get("authorization")
                            .map(|v| v.to_str().unwrap().to_string())
                            .unwrap_or_default(),
                    );
                    s.queries.push(req.uri().query().unwrap_or("").to_string());
                    if mode == Mode::Unauthorized {
                        let mut r = ErrorResponse::new(Some("invalid credentials".into()));
                        *r.status_mut() = StatusCode::UNAUTHORIZED;
                        return Err(r);
                    }
                    Ok(resp)
                };
                let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
                    return;
                };
                let mut n = 0;
                while let Some(Ok(msg)) = ws.next().await {
                    match msg {
                        Message::Binary(b) => {
                            seen.lock().unwrap().audio_bytes += b.len();
                            n += 1;
                            if mode == Mode::DropFirst && conn_no == 1 {
                                return; // abrupt drop, no close frame
                            }
                            let _ = ws.send(Message::text(results(&format!("片段 {n}"), false))).await;
                        }
                        Message::Text(t) => {
                            seen.lock().unwrap().texts.push(t.to_string());
                            if t.contains("CloseStream") {
                                let _ = ws.send(Message::text(results("最後 一句", true))).await;
                                let _ = ws.close(None).await;
                                return;
                            }
                        }
                        Message::Close(_) => return,
                        _ => {}
                    }
                }
            });
        }
    });
    (format!("ws://{addr}/v1/listen"), seen)
}

fn config(endpoint: String) -> DeepgramConfig {
    let mut cfg = DeepgramConfig::new("test-key-123", "nova-3", "zh-TW");
    cfg.endpoint = endpoint;
    cfg.keepalive = Duration::from_millis(200);
    cfg.close_timeout = Duration::from_secs(2);
    cfg
}

fn fast_backoff() -> Backoff {
    Backoff {
        initial: Duration::from_millis(50),
        max: Duration::from_millis(200),
    }
}

async fn collect(cfg: DeepgramConfig, rx: mpsc::Receiver<Vec<f32>>) -> Vec<SttEvent> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev = events.clone();
    tokio::time::timeout(
        Duration::from_secs(10),
        run(cfg, rx, move |e| ev.lock().unwrap().push(e), fast_backoff()),
    )
    .await
    .expect("client finished");
    let out = events.lock().unwrap().clone();
    out
}

#[tokio::test]
async fn streams_audio_and_receives_transcripts() {
    let (url, seen) = mock_server(Mode::Normal).await;
    let (tx, rx) = mpsc::channel(16);
    let feeder = tokio::spawn(async move {
        for _ in 0..3 {
            tx.send(vec![0.25f32; 1600]).await.unwrap();
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        // tx dropped here: the user stopped listening.
    });
    let events = collect(config(url), rx).await;
    feeder.await.unwrap();

    let s = seen.lock().unwrap();
    assert_eq!(s.connections, 1);
    assert_eq!(s.auth_headers, vec!["Token test-key-123".to_string()]);
    assert!(s.queries[0].contains("encoding=linear16") && s.queries[0].contains("language=zh-TW"));
    assert!(!s.queries[0].contains("test-key-123"), "key leaked into URL");
    assert_eq!(s.audio_bytes, 3 * 1600 * 2, "16-bit samples");
    assert!(s.texts.iter().any(|t| t.contains("CloseStream")));

    assert_eq!(events.first(), Some(&SttEvent::Connected));
    assert_eq!(events.last(), Some(&SttEvent::Stopped));
    let texts: Vec<(String, bool)> = events
        .iter()
        .filter_map(|e| match e {
            SttEvent::Transcript(t) => Some((t.text.clone(), t.is_final)),
            _ => None,
        })
        .collect();
    assert_eq!(
        texts.last(),
        Some(&("最後一句".to_string(), true)),
        "final result after CloseStream: {texts:?}"
    );
    assert!(texts.iter().any(|(t, f)| t == "片段1" && !f), "{texts:?}");
}

#[tokio::test]
async fn unauthorized_is_fatal_without_retry() {
    let (url, seen) = mock_server(Mode::Unauthorized).await;
    let (_tx, rx) = mpsc::channel::<Vec<f32>>(4);
    let events = collect(config(url), rx).await;
    assert_eq!(seen.lock().unwrap().connections, 1);
    match events.as_slice() {
        [SttEvent::Fatal(msg)] => assert!(msg.contains("401"), "{msg}"),
        other => panic!("unexpected events {other:?}"),
    }
}

#[tokio::test]
async fn reconnects_after_drop() {
    let (url, seen) = mock_server(Mode::DropFirst).await;
    let (tx, rx) = mpsc::channel(64);
    let feeder = tokio::spawn(async move {
        for _ in 0..30 {
            if tx.send(vec![0.1f32; 160]).await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    let events = collect(config(url), rx).await;
    feeder.await.unwrap();

    assert_eq!(seen.lock().unwrap().connections, 2);
    let connected = events.iter().filter(|e| **e == SttEvent::Connected).count();
    assert_eq!(connected, 2, "{events:?}");
    assert!(events
        .iter()
        .any(|e| matches!(e, SttEvent::Reconnecting { attempt: 1, .. })));
    assert_eq!(events.last(), Some(&SttEvent::Stopped));
    // Times restart at 0 on the new connection; the client reports them from
    // the session's first sample, so they include at least the 160 samples
    // the dropped connection took (#36: latency stays measurable).
    let starts: Vec<f64> = events
        .iter()
        .filter_map(|e| match e {
            SttEvent::Transcript(t) => Some(t.start),
            _ => None,
        })
        .collect();
    assert!(!starts.is_empty());
    assert!(starts.iter().all(|&s| s >= 160.0 / 16_000.0), "{starts:?}");
}

#[tokio::test]
async fn sends_keepalive_when_no_audio() {
    let (url, seen) = mock_server(Mode::Normal).await;
    let (tx, rx) = mpsc::channel::<Vec<f32>>(4);
    let stopper = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(900)).await;
        drop(tx);
    });
    let events = collect(config(url), rx).await;
    stopper.await.unwrap();
    let s = seen.lock().unwrap();
    let keepalives = s.texts.iter().filter(|t| t.contains("KeepAlive")).count();
    assert!(keepalives >= 2, "expected keepalives, got {:?}", s.texts);
    assert_eq!(s.audio_bytes, 0);
    assert_eq!(events.last(), Some(&SttEvent::Stopped));
}

#[tokio::test]
async fn stop_during_backoff_returns_promptly() {
    // Nothing listens on this port, so every connect fails.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let mut cfg = config(format!("ws://{addr}/v1/listen"));
    cfg.keepalive = Duration::from_secs(4);
    let (tx, rx) = mpsc::channel::<Vec<f32>>(4);
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev = events.clone();
    let slow = Backoff {
        initial: Duration::from_secs(30),
        max: Duration::from_secs(30),
    };
    let task = tokio::spawn(run(cfg, rx, move |e| ev.lock().unwrap().push(e), slow));
    tokio::time::sleep(Duration::from_millis(200)).await;
    drop(tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .expect("stopped promptly")
        .unwrap();
    let ev = events.lock().unwrap();
    assert!(matches!(ev.first(), Some(SttEvent::Reconnecting { .. })));
    assert_eq!(ev.last(), Some(&SttEvent::Stopped));
}

/// A minimal HTTP CONNECT proxy that records the CONNECT target and then
/// relays bytes both ways.
async fn connect_proxy() -> (u16, Arc<Mutex<Vec<String>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen2 = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut client, _) = listener.accept().await.unwrap();
            let seen = seen2.clone();
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut b = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if client.read(&mut b).await.unwrap() == 0 {
                        return;
                    }
                    head.push(b[0]);
                }
                let head = String::from_utf8(head).unwrap();
                seen.lock().unwrap().push(head.clone());
                let target = head.split_whitespace().nth(1).unwrap().to_string();
                let mut upstream = tokio::net::TcpStream::connect(target).await.unwrap();
                client
                    .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                    .await
                    .unwrap();
                let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn streams_through_http_proxy() {
    let (url, seen) = mock_server(Mode::Normal).await;
    let (proxy_port, proxy_seen) = connect_proxy().await;
    let mut cfg = config(url);
    cfg.proxy = overlay_core::net::parse_proxy(&format!("http://user:pw@127.0.0.1:{proxy_port}")).unwrap();
    let (tx, rx) = mpsc::channel(4);
    let feeder = tokio::spawn(async move {
        tx.send(vec![0.1f32; 160]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
    });
    let events = collect(cfg, rx).await;
    feeder.await.unwrap();
    let heads = proxy_seen.lock().unwrap();
    assert_eq!(heads.len(), 1);
    assert!(heads[0].starts_with("CONNECT 127.0.0.1:"), "{}", heads[0]);
    assert!(
        heads[0].contains("Proxy-Authorization: Basic dXNlcjpwdw=="),
        "{}",
        heads[0]
    );
    assert_eq!(seen.lock().unwrap().audio_bytes, 320);
    assert_eq!(events.last(), Some(&SttEvent::Stopped));
}

#[tokio::test]
async fn refuses_unencrypted_remote_endpoint() {
    let mut cfg = config("ws://api.deepgram.com/v1/listen".into());
    cfg.keepalive = Duration::from_secs(4);
    let (_tx, rx) = mpsc::channel::<Vec<f32>>(4);
    let events = collect(cfg, rx).await;
    match events.as_slice() {
        [SttEvent::Fatal(msg)] => assert!(msg.contains("未加密"), "{msg}"),
        other => panic!("{other:?}"),
    }
}
