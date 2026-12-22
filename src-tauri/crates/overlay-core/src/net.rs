//! Network policy shared by every outbound connection the Rust side makes:
//! encrypted transport only, and an optional user-configured HTTP proxy.

use base64::Engine as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// An HTTP proxy that supports `CONNECT` tunnelling.
#[derive(Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub host: String,
    pub port: u16,
    /// `user:password`, sent as Basic auth.
    pub credentials: Option<String>,
    /// The original URL, for clients (reqwest, WebView2) that take one.
    pub url: String,
}

/// Without the login: `{cfg:?}` must be safe to print.
impl std::fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("login", &self.credentials.is_some())
            .finish()
    }
}

/// Parse the proxy setting: empty means "no explicit proxy".
/// Accepts `http://host:port` and `http://user:pass@host:port`.
pub fn parse_proxy(s: &str) -> Result<Option<ProxyConfig>, String> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(None);
    }
    let url = url::Url::parse(s).map_err(|e| format!("Proxy 網址無效：{e}"))?;
    if url.scheme() != "http" {
        return Err("Proxy 只支援 http://主機:連接埠 格式（連線本身仍以 TLS 加密）".into());
    }
    let host = url.host_str().ok_or("Proxy 網址缺少主機")?.to_string();
    let port = url
        .port()
        .ok_or("Proxy 網址缺少連接埠，例如 http://127.0.0.1:7890")?;
    let credentials = (!url.username().is_empty()).then(|| {
        let user = percent_decode(url.username());
        let pass = percent_decode(url.password().unwrap_or(""));
        format!("{user}:{pass}")
    });
    Ok(Some(ProxyConfig {
        host,
        port,
        credentials,
        url: s.to_string(),
    }))
}

/// Take the password out of a proxy URL (#28): it belongs in the credential
/// store, not in the settings file. `None` when there is none.
pub fn split_password(setting: &str) -> Option<(String, String)> {
    let mut url = url::Url::parse(setting.trim()).ok()?;
    let password = url.password().filter(|p| !p.is_empty()).map(percent_decode)?;
    url.set_password(None).ok()?;
    // A bare host gains a "/"; the setting never had one.
    Some((url.as_str().trim_end_matches('/').to_string(), password))
}

/// The proxy to use: the setting (`http://user@host:port`) plus the stored password.
pub fn proxy_with_password(setting: &str, password: Option<&str>) -> Result<Option<ProxyConfig>, String> {
    let Some(proxy) = parse_proxy(setting)? else {
        return Ok(None);
    };
    let mut url = url::Url::parse(&proxy.url).map_err(|e| e.to_string())?;
    match password {
        Some(p) if !url.username().is_empty() => {
            url.set_password(Some(p)).map_err(|()| "Proxy 密碼無效")?;
            parse_proxy(url.as_str())
        }
        _ => Ok(Some(proxy)),
    }
}

/// Decodes `encodeURIComponent` / URL user-info text.
pub fn percent_decode(s: &str) -> String {
    percent_encoding::percent_decode_str(s)
        .decode_utf8_lossy()
        .into_owned()
}

/// True for hosts that never leave this machine (used only by tests and
/// local tools; everything else must be encrypted).
pub fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

/// Enforce encrypted transport: `https`/`wss` everywhere, plain only to loopback.
pub fn require_encrypted(url: &url::Url) -> Result<(), String> {
    match url.scheme() {
        "https" | "wss" => Ok(()),
        "http" | "ws" if url.host_str().map(is_loopback).unwrap_or(false) => Ok(()),
        other => Err(format!(
            "拒絕未加密的連線（{other}://{}）",
            url.host_str().unwrap_or("?")
        )),
    }
}

/// Open a TCP tunnel to `host:port` through the proxy with HTTP `CONNECT`.
/// TLS (if any) is then negotiated end-to-end through the tunnel, so the proxy
/// only sees encrypted bytes.
pub async fn connect_via_proxy(proxy: &ProxyConfig, host: &str, port: u16) -> Result<TcpStream, String> {
    let mut stream = TcpStream::connect((proxy.host.as_str(), proxy.port))
        .await
        .map_err(|e| format!("無法連線到 Proxy {}:{}：{e}", proxy.host, proxy.port))?;
    let mut req = format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n");
    if let Some(cred) = &proxy.credentials {
        let token = base64::engine::general_purpose::STANDARD.encode(cred);
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    // Read the response head byte by byte so no tunnelled data is consumed.
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 8192 {
            return Err("Proxy 回應過長".into());
        }
        let n = stream.read(&mut byte).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("Proxy 關閉了連線".into());
        }
        head.push(byte[0]);
    }
    let status_line = String::from_utf8_lossy(&head);
    let status_line = status_line.lines().next().unwrap_or("");
    let code = status_line.split_whitespace().nth(1).unwrap_or("");
    if code != "200" {
        return Err(format!("Proxy 拒絕連線：{status_line}"));
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_leaves_the_setting_and_comes_back_for_the_connection() {
        let (setting, password) = split_password(" http://me:p%40s+s&%E5%AF%86@proxy.local:3128 ").unwrap();
        assert_eq!(setting, "http://me@proxy.local:3128");
        assert_eq!(password, "p@s+s&密");
        let p = proxy_with_password(&setting, Some(&password)).unwrap().unwrap();
        assert_eq!(p.credentials.as_deref(), Some("me:p@s+s&密"));
        assert!(
            !format!("{p:?}").contains("p@s") && !format!("{p:?}").contains("p%40"),
            "{p:?}"
        );
        // What reqwest gets carries it too, encoded.
        assert_eq!(split_password(&p.url).unwrap().1, password);

        assert_eq!(split_password("http://me@proxy.local:3128"), None);
        assert_eq!(split_password("http://proxy.local:3128"), None);
        assert_eq!(split_password(""), None);
        // No user name: a password left over from another proxy is not sent.
        let p = proxy_with_password("http://proxy.local:3128", Some("x"))
            .unwrap()
            .unwrap();
        assert_eq!(p.credentials, None);
        assert_eq!(proxy_with_password("", Some("x")).unwrap(), None);
    }

    #[test]
    fn parses_proxy_settings() {
        assert_eq!(parse_proxy("  ").unwrap(), None);
        let p = parse_proxy("http://127.0.0.1:7890").unwrap().unwrap();
        assert_eq!(
            (p.host.as_str(), p.port, p.credentials),
            ("127.0.0.1", 7890, None)
        );
        let p = parse_proxy("http://me:p%40ss@proxy.local:3128").unwrap().unwrap();
        assert_eq!(p.credentials.as_deref(), Some("me:p@ss"));
        assert!(parse_proxy("socks5://127.0.0.1:1080").is_err());
        assert!(parse_proxy("http://127.0.0.1").is_err());
        assert!(parse_proxy("not a url").is_err());
    }

    #[test]
    fn only_encrypted_or_loopback() {
        let ok = |s: &str| require_encrypted(&url::Url::parse(s).unwrap()).is_ok();
        assert!(ok("wss://api.deepgram.com/v1/listen"));
        assert!(ok("https://huggingface.co/x"));
        assert!(ok("ws://127.0.0.1:9000/x"));
        assert!(!ok("ws://api.deepgram.com/v1/listen"));
        assert!(!ok("http://huggingface.co/x"));
    }
}
