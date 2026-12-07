//! Deepgram live streaming speech-to-text over WebSocket.
//!
//! Protocol summary (https://developers.deepgram.com/docs/live-streaming-audio):
//! - connect to `wss://api.deepgram.com/v1/listen?<options>` with header
//!   `Authorization: Token <key>`;
//! - send raw `linear16` audio as binary frames;
//! - send `{"type":"KeepAlive"}` when no audio flows, or the server closes the
//!   socket after about 10 seconds;
//! - send `{"type":"CloseStream"}` to finish; the server flushes the final
//!   results and closes.

use crate::dsp::{f32_to_i16, i16_to_le_bytes};
use crate::stt::{SttEvent, Transcript};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest, http::HeaderValue, Message};

pub const DEFAULT_ENDPOINT: &str = "wss://api.deepgram.com/v1/listen";

#[derive(Debug, Clone)]
pub struct DeepgramConfig {
    pub api_key: String,
    /// Base URL; tests point this at a local mock server.
    pub endpoint: String,
    pub model: String,
    pub language: String,
    pub sample_rate: u32,
    /// Send KeepAlive when no audio was sent for this long.
    pub keepalive: Duration,
    /// After CloseStream, wait at most this long for the final results.
    pub close_timeout: Duration,
    /// Tunnel through this HTTP proxy when set.
    pub proxy: Option<crate::net::ProxyConfig>,
}

impl DeepgramConfig {
    pub fn new(api_key: impl Into<String>, model: impl Into<String>, language: impl Into<String>) -> Self {
        Self {
            api_key: api_key.into(),
            endpoint: DEFAULT_ENDPOINT.into(),
            model: model.into(),
            language: language.into(),
            sample_rate: crate::dsp::TARGET_RATE,
            keepalive: Duration::from_secs(4),
            close_timeout: Duration::from_secs(5),
            proxy: None,
        }
    }

    pub fn listen_url(&self) -> Result<url::Url, url::ParseError> {
        let mut url = url::Url::parse(&self.endpoint)?;
        url.query_pairs_mut()
            .append_pair("model", &self.model)
            .append_pair("language", &self.language)
            .append_pair("encoding", "linear16")
            .append_pair("sample_rate", &self.sample_rate.to_string())
            .append_pair("channels", "1")
            .append_pair("interim_results", "true")
            .append_pair("smart_format", "true")
            .append_pair("punctuate", "true")
            .append_pair("endpointing", "300")
            .append_pair("utterance_end_ms", "1000");
        Ok(url)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Backoff {
    pub initial: Duration,
    pub max: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self {
            initial: Duration::from_secs(1),
            max: Duration::from_secs(30),
        }
    }
}

impl Backoff {
    /// Delay before retry number `attempt` (1-based): initial, 2x, 4x... capped.
    pub fn delay(&self, attempt: u32) -> Duration {
        let factor = 1u32.checked_shl(attempt.saturating_sub(1)).unwrap_or(u32::MAX);
        self.initial.saturating_mul(factor).min(self.max)
    }
}

// ---- server messages -------------------------------------------------------

#[derive(Debug, Deserialize)]
struct Alternative {
    #[serde(default)]
    transcript: String,
}

#[derive(Debug, Deserialize)]
struct Channel {
    #[serde(default)]
    alternatives: Vec<Alternative>,
}

#[derive(Debug, Deserialize)]
struct ResultsMsg {
    #[serde(default)]
    is_final: bool,
    #[serde(default)]
    start: f64,
    #[serde(default)]
    duration: f64,
    channel: Channel,
}

#[derive(Debug, PartialEq)]
pub enum ServerMessage {
    Results(Transcript),
    UtteranceEnd,
    SpeechStarted,
    Metadata,
    Error(String),
    Other(String),
}

/// Parse one text frame from Deepgram.
pub fn parse_message(text: &str) -> Result<ServerMessage, serde_json::Error> {
    let value: serde_json::Value = serde_json::from_str(text)?;
    let kind = value
        .get("type")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();
    Ok(match kind.as_str() {
        "Results" => {
            let r: ResultsMsg = serde_json::from_value(value)?;
            let raw = r
                .channel
                .alternatives
                .into_iter()
                .next()
                .map(|a| a.transcript)
                .unwrap_or_default();
            ServerMessage::Results(Transcript {
                text: tidy_cjk_spacing(&raw),
                is_final: r.is_final,
                start: r.start,
                duration: r.duration,
                decode_secs: None,
            })
        }
        "UtteranceEnd" => ServerMessage::UtteranceEnd,
        "SpeechStarted" => ServerMessage::SpeechStarted,
        "Metadata" => ServerMessage::Metadata,
        "Error" => ServerMessage::Error(
            value
                .get("description")
                .or_else(|| value.get("message"))
                .and_then(|d| d.as_str())
                .unwrap_or("unknown error")
                .to_string(),
        ),
        _ => ServerMessage::Other(kind),
    })
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x3000..=0x303F   // CJK punctuation
        | 0x3040..=0x30FF // kana
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xAC00..=0xD7AF // hangul
        | 0xF900..=0xFAFF
        | 0xFF00..=0xFFEF) // full-width forms
}

/// Remove the spaces some engines put between CJK characters
/// ("我 今天 很 好" -> "我今天很好") while keeping spaces next to Latin words.
pub fn tidy_cjk_spacing(s: &str) -> String {
    let chars: Vec<char> = s.trim().chars().collect();
    let mut out = String::with_capacity(s.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' {
            let prev = out.chars().last();
            let next = chars[i + 1..].iter().find(|&&n| n != ' ').copied();
            match (prev, next) {
                (Some(p), Some(n)) if is_cjk(p) || is_cjk(n) => continue,
                (Some(' '), _) => continue,
                _ => {}
            }
        }
        out.push(c);
    }
    out
}

// ---- client ----------------------------------------------------------------

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum DgError {
    #[error("Deepgram 金鑰無效或沒有權限（HTTP {0}）")]
    Auth(u16),
    #[error("Deepgram 拒絕了連線參數（HTTP {0}）：{1}")]
    BadRequest(u16, String),
    #[error("無法連線到 Deepgram：{0}")]
    Connect(String),
    #[error("Deepgram 連線中斷：{0}")]
    Socket(String),
}

impl DgError {
    fn is_fatal(&self) -> bool {
        matches!(self, DgError::Auth(_) | DgError::BadRequest(..))
    }
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(cfg: &DeepgramConfig) -> Result<Ws, DgError> {
    let url = cfg.listen_url().map_err(|e| DgError::Connect(e.to_string()))?;
    crate::net::require_encrypted(&url).map_err(|e| DgError::BadRequest(0, e))?;
    let host = url.host_str().unwrap_or_default().to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|e| DgError::Connect(e.to_string()))?;
    let auth = HeaderValue::from_str(&format!("Token {}", cfg.api_key)).map_err(|_| DgError::Auth(0))?;
    request.headers_mut().insert("Authorization", auth);
    let result = match &cfg.proxy {
        Some(proxy) => {
            let tcp = crate::net::connect_via_proxy(proxy, &host, port)
                .await
                .map_err(DgError::Connect)?;
            // TLS is negotiated end-to-end inside the tunnel.
            tokio_tungstenite::client_async_tls(request, tcp).await
        }
        None => tokio_tungstenite::connect_async(request).await,
    };
    match result {
        Ok((ws, _)) => Ok(ws),
        Err(tungstenite::Error::Http(resp)) => {
            let status = resp.status().as_u16();
            let body = resp
                .body()
                .as_ref()
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_default();
            Err(match status {
                401 | 403 => DgError::Auth(status),
                400..=499 => DgError::BadRequest(status, body),
                _ => DgError::Connect(format!("HTTP {status}")),
            })
        }
        Err(e) => Err(DgError::Connect(e.to_string())),
    }
}

enum PumpEnd {
    /// The audio channel closed and the stream was finished cleanly.
    AudioEnded,
    /// The server or network ended the stream while audio was still flowing.
    Dropped(String),
}

async fn pump(
    ws: &mut Ws,
    cfg: &DeepgramConfig,
    audio: &mut mpsc::Receiver<Vec<f32>>,
    on_event: &mut (dyn FnMut(SttEvent) + Send),
    consumed: &mut u64,
) -> PumpEnd {
    // Deepgram counts `start` from this connection's first audio; report it
    // from the session's first sample instead, so times stay comparable
    // across reconnects (and map onto the capture clock, #36).
    let offset = *consumed as f64 / 16_000.0;
    let mut keepalive = tokio::time::interval(cfg.keepalive.max(Duration::from_millis(10)) / 2);
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_sent = Instant::now();
    let mut audio_open = true;
    let mut close_deadline = Instant::now() + Duration::from_secs(3600 * 24 * 365);

    loop {
        tokio::select! {
            chunk = audio.recv(), if audio_open => match chunk {
                Some(samples) => {
                    if samples.is_empty() { continue; }
                    *consumed += samples.len() as u64;
                    if let Err(e) = ws.send(Message::binary(i16_to_le_bytes(&f32_to_i16(&samples)))).await {
                        return PumpEnd::Dropped(e.to_string());
                    }
                    last_sent = Instant::now();
                }
                None => {
                    audio_open = false;
                    let _ = ws.send(Message::text(r#"{"type":"CloseStream"}"#)).await;
                    close_deadline = Instant::now() + cfg.close_timeout;
                }
            },
            _ = keepalive.tick(), if audio_open => {
                if last_sent.elapsed() >= cfg.keepalive {
                    if let Err(e) = ws.send(Message::text(r#"{"type":"KeepAlive"}"#)).await {
                        return PumpEnd::Dropped(e.to_string());
                    }
                    last_sent = Instant::now();
                }
            },
            msg = ws.next() => match msg {
                Some(Ok(Message::Text(text))) => match parse_message(text.as_str()) {
                    Ok(ServerMessage::Results(mut t)) => {
                        t.start += offset;
                        // Empty finals still matter: they clear an interim line.
                        if t.is_final || !t.text.is_empty() {
                            on_event(SttEvent::Transcript(t));
                        }
                    }
                    Ok(ServerMessage::Error(e)) if audio_open => return PumpEnd::Dropped(e),
                    _ => {}
                },
                Some(Ok(Message::Close(_))) if !audio_open => return PumpEnd::AudioEnded,
                Some(Ok(Message::Close(frame))) => {
                    let reason = frame
                        .map(|f| format!("{} {}", u16::from(f.code), f.reason))
                        .unwrap_or_else(|| "closed".into());
                    return PumpEnd::Dropped(reason);
                }
                Some(Ok(_)) => {}
                Some(Err(e)) => {
                    return if audio_open { PumpEnd::Dropped(e.to_string()) } else { PumpEnd::AudioEnded };
                }
                None => {
                    return if audio_open { PumpEnd::Dropped("connection closed".into()) } else { PumpEnd::AudioEnded };
                }
            },
            _ = tokio::time::sleep_until(close_deadline), if !audio_open => return PumpEnd::AudioEnded,
        }
    }
}

/// Stream 16 kHz mono audio until the sender side of `audio` is dropped, reconnecting on
/// network errors. Returns after emitting `Stopped` or `Fatal`.
pub async fn run(
    cfg: DeepgramConfig,
    mut audio: mpsc::Receiver<Vec<f32>>,
    mut on_event: impl FnMut(SttEvent) + Send,
    backoff: Backoff,
) {
    let mut attempt = 0u32;
    // Samples taken from `audio` so far, sent or dropped while offline.
    let mut consumed = 0u64;
    loop {
        let reason = match connect(&cfg).await {
            Ok(mut ws) => {
                attempt = 0;
                on_event(SttEvent::Connected);
                match pump(&mut ws, &cfg, &mut audio, &mut on_event, &mut consumed).await {
                    PumpEnd::AudioEnded => {
                        let _ = ws.close(None).await;
                        on_event(SttEvent::Stopped);
                        return;
                    }
                    PumpEnd::Dropped(reason) => reason,
                }
            }
            Err(e) if e.is_fatal() => {
                on_event(SttEvent::Fatal(e.to_string()));
                return;
            }
            Err(e) => e.to_string(),
        };

        attempt += 1;
        let delay = backoff.delay(attempt);
        on_event(SttEvent::Reconnecting {
            attempt,
            delay_ms: delay.as_millis() as u64,
            reason,
        });
        // Wait, but stop at once if the user stops listening meanwhile.
        let deadline = Instant::now() + delay;
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => break,
                chunk = audio.recv() => {
                    let Some(chunk) = chunk else {
                        on_event(SttEvent::Stopped);
                        return;
                    };
                    consumed += chunk.len() as u64;
                    // Audio spoken while offline is dropped: replaying it late
                    // would only confuse the live transcript.
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_has_expected_parameters() {
        let cfg = DeepgramConfig::new("SECRET123", "nova-3", "zh-TW");
        let url = cfg.listen_url().unwrap();
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(url.host_str(), Some("api.deepgram.com"));
        assert_eq!(q["model"], "nova-3");
        assert_eq!(q["language"], "zh-TW");
        assert_eq!(q["encoding"], "linear16");
        assert_eq!(q["sample_rate"], "16000");
        assert_eq!(q["channels"], "1");
        assert_eq!(q["interim_results"], "true");
        assert!(!url.as_str().contains("SECRET123"), "key must not be in URL");
    }

    #[test]
    fn parses_results() {
        let msg = r#"{"type":"Results","channel_index":[0,1],"duration":1.5,"start":2.25,
            "is_final":true,"speech_final":true,
            "channel":{"alternatives":[{"transcript":"你好 世界","confidence":0.9,"words":[]}]}}"#;
        assert_eq!(
            parse_message(msg).unwrap(),
            ServerMessage::Results(Transcript {
                text: "你好世界".into(),
                is_final: true,
                start: 2.25,
                duration: 1.5,
                decode_secs: None,
            })
        );
    }

    #[test]
    fn parses_interim_and_other_types() {
        let interim = r#"{"type":"Results","is_final":false,"start":0,"duration":0.5,
            "channel":{"alternatives":[{"transcript":"hello"}]}}"#;
        match parse_message(interim).unwrap() {
            ServerMessage::Results(t) => assert!(!t.is_final && t.text == "hello"),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            parse_message(r#"{"type":"UtteranceEnd","last_word_end":1.0}"#).unwrap(),
            ServerMessage::UtteranceEnd
        );
        assert_eq!(
            parse_message(r#"{"type":"Metadata","request_id":"x"}"#).unwrap(),
            ServerMessage::Metadata
        );
        assert_eq!(
            parse_message(r#"{"type":"SpeechStarted"}"#).unwrap(),
            ServerMessage::SpeechStarted
        );
        assert_eq!(
            parse_message(r#"{"type":"Error","description":"bad"}"#).unwrap(),
            ServerMessage::Error("bad".into())
        );
        assert!(parse_message("not json").is_err());
    }

    #[test]
    fn results_without_alternatives_are_empty() {
        let msg = r#"{"type":"Results","is_final":true,"channel":{"alternatives":[]}}"#;
        match parse_message(msg).unwrap() {
            ServerMessage::Results(t) => assert_eq!(t.text, ""),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn cjk_spacing() {
        assert_eq!(tidy_cjk_spacing("我 今天 很 好"), "我今天很好");
        assert_eq!(tidy_cjk_spacing("我 用 Rust 寫 code"), "我用Rust寫code");
        assert_eq!(tidy_cjk_spacing("hello  world"), "hello world");
        assert_eq!(tidy_cjk_spacing("  你好，  世界 "), "你好，世界");
        assert_eq!(tidy_cjk_spacing("Use React and Vue"), "Use React and Vue");
    }

    #[test]
    fn backoff_doubles_and_caps() {
        let b = Backoff::default();
        let secs: Vec<u64> = (1..=7).map(|a| b.delay(a).as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 16, 30, 30]);
        assert_eq!(b.delay(100).as_secs(), 30);
    }
}
