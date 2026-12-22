//! API keys and the proxy password: Windows Credential Manager first,
//! environment variables second (keys only).
//!
//! They never touch the settings file, and the log is told to hide them. The UI only learns whether a key is set.

use overlay_core::pending_secret::PendingSecret;
use serde::Serialize;

const SERVICE: &str = "dev.personal.ai-overlay-assistant";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretName {
    Anthropic,
    Deepgram,
    /// Password of the HTTP proxy (#28).
    Proxy,
}

impl SecretName {
    fn account(self) -> &'static str {
        match self {
            SecretName::Anthropic => "anthropic_api_key",
            SecretName::Deepgram => "deepgram_api_key",
            SecretName::Proxy => "proxy_password",
        }
    }

    fn env_var(self) -> Option<&'static str> {
        match self {
            SecretName::Anthropic => Some("ANTHROPIC_API_KEY"),
            SecretName::Deepgram => Some("DEEPGRAM_API_KEY"),
            SecretName::Proxy => None,
        }
    }

    fn env_value(self) -> Option<String> {
        let value = std::env::var(self.env_var()?)
            .ok()
            .filter(|s| !s.trim().is_empty())?;
        overlay_core::logs::hide_secret(&value);
        Some(value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretSource {
    Stored,
    Env,
    Missing,
}

#[cfg(windows)]
fn entry(name: SecretName) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name.account()).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn stored(name: SecretName) -> Option<String> {
    let value = entry(name).ok()?.get_password().ok().filter(|s| !s.is_empty())?;
    overlay_core::logs::hide_secret(&value);
    Some(value)
}

#[cfg(not(windows))]
fn stored(_name: SecretName) -> Option<String> {
    None
}

/// The proxy password of an older settings file while it cannot be stored.
static PENDING_PROXY: PendingSecret = PendingSecret::new();

/// Move the proxy password out of an older settings file (#28).
pub fn migrate_proxy(password: &str) -> Result<(), String> {
    overlay_core::logs::hide_secret(password);
    PENDING_PROXY.move_in(password, |p| store(SecretName::Proxy, p))
}

pub fn proxy_pending() -> bool {
    PENDING_PROXY.get().is_some()
}

/// Call before writing the settings file: an older one may hold the only copy
/// of the proxy password. `needed`: the new settings still log in to a proxy.
pub fn settle_proxy(needed: bool) -> Result<(), String> {
    if !needed {
        PENDING_PROXY.clear();
    }
    PENDING_PROXY
        .retry(|p| store(SecretName::Proxy, p))
        .map_err(|e| {
            format!("設定沒有儲存：Proxy 密碼存不進 Windows 認證管理員（{e}）。請重新輸入 Proxy 密碼，或把網址裡的帳號拿掉")
        })
}

/// The key to use: stored value, else the environment variable.
pub fn get(name: SecretName) -> Option<String> {
    // Newer than anything stored: it comes from the file read at this start.
    let pending = (name == SecretName::Proxy).then(|| PENDING_PROXY.get()).flatten();
    pending.or_else(|| stored(name)).or_else(|| name.env_value())
}

pub fn source(name: SecretName) -> SecretSource {
    if stored(name).is_some() {
        SecretSource::Stored
    } else if name.env_value().is_some() {
        SecretSource::Env
    } else {
        SecretSource::Missing
    }
}

/// Store a key; an empty value deletes the stored key.
pub fn set(name: SecretName, value: &str) -> Result<(), String> {
    overlay_core::logs::hide_secret(value);
    let result = store(name, value);
    if name == SecretName::Proxy && (result.is_ok() || value.is_empty()) {
        PENDING_PROXY.clear();
    }
    result
}

#[cfg(windows)]
fn store(name: SecretName, value: &str) -> Result<(), String> {
    let e = entry(name)?;
    // Keys are pasted, often with a line break; a password is taken as typed.
    let value = if name == SecretName::Proxy {
        value
    } else {
        value.trim()
    };
    if value.is_empty() {
        match e.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    } else {
        e.set_password(value).map_err(|e| e.to_string())
    }
}

#[cfg(not(windows))]
fn store(_name: SecretName, _value: &str) -> Result<(), String> {
    Err(format!(
        "credential storage is only implemented on Windows ({SERVICE})"
    ))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// Round trip through the real Windows Credential Manager.
    #[test]
    fn credential_manager_round_trip() {
        let e = keyring::Entry::new(SERVICE, "ci_test_key").unwrap();
        e.set_password("sk-test-值").unwrap();
        assert_eq!(e.get_password().unwrap(), "sk-test-值");
        e.delete_credential().unwrap();
        assert!(matches!(e.get_password(), Err(keyring::Error::NoEntry)));
    }
}
