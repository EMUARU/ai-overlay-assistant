//! The local diagnostic log (#39): start it, errors from the page, the export.

use crate::{audio, AppState};
use overlay_core::logs::{self, LogControl};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tracing::{error, info};

pub struct Log {
    dir: PathBuf,
    /// None: another logger was there first, so the level cannot change.
    control: Option<LogControl>,
}

impl Log {
    pub fn set_level(&self, level: &str) {
        if let Some(c) = &self.control {
            c.set_level(level);
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }
}

pub fn start(dir: PathBuf, level: &str) -> Log {
    let (subscriber, control) = logs::subscriber(&dir, level);
    let control = tracing::subscriber::set_global_default(subscriber)
        .ok()
        .map(|()| control);
    // Only where it happened: the message can quote the text it was handling.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |p| {
        let at = p.location().map(|l| format!("{}:{}", l.file(), l.line()));
        error!(at = at.unwrap_or_default(), "panic");
        default_hook(p);
    }));
    info!(version = env!("CARGO_PKG_VERSION"), os = os_version(), "started");
    Log { dir, control }
}

/// Windows version and build, e.g. "Windows 10.0.26100".
#[cfg(windows)]
fn os_version() -> String {
    use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    // SAFETY: a zeroed struct with its size set, as the API requires.
    let v = unsafe {
        let mut v: OSVERSIONINFOW = std::mem::zeroed();
        v.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
        RtlGetVersion(&mut v);
        v
    };
    format!(
        "Windows {}.{}.{}",
        v.dwMajorVersion, v.dwMinorVersion, v.dwBuildNumber
    )
}

#[cfg(not(windows))]
fn os_version() -> String {
    std::env::consts::OS.into()
}

/// An error nobody handled in the page. `src/errorLog.ts` has already taken
/// out quoted text.
#[tauri::command]
pub fn log_frontend_error(message: String) {
    let message: String = message.chars().take(2_000).collect();
    error!(message = message.replace('\n', " | "), "page error");
}

/// Write the diagnostics zip to the Downloads folder; resolves with its path.
/// No save dialog: that is a window of Windows, which a shared screen shows.
/// `stamp` is the local date and time for the name.
#[tauri::command]
pub async fn export_diagnostics(app: AppHandle, stamp: String, latency: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let settings = state.settings.lock().map_err(|_| "狀態鎖定失敗")?.clone();
        let bytes = logs::diagnostics_zip(state.log.dir(), &settings, &device_info(), &latency)
            .map_err(|e| format!("無法打包診斷資料：{e}"))?;
        let stamp: String = stamp
            .chars()
            .filter(|c| c.is_ascii_digit() || *c == '-')
            .take(20)
            .collect();
        let dir = app
            .path()
            .download_dir()
            .map_err(|e| format!("找不到「下載」資料夾：{e}"))?;
        let path = dir.join(format!("ai-overlay-diagnostics-{stamp}.zip"));
        std::fs::write(&path, bytes).map_err(|e| format!("無法寫入「下載」資料夾：{e}"))?;
        info!("diagnostics exported");
        Ok(path.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn device_info() -> Value {
    let audio = audio::list_devices();
    let monitors: Vec<String> = crate::screen::list()
        .unwrap_or_default()
        .into_iter()
        .map(|m| m.label)
        .collect();
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "os": os_version(),
        "arch": std::env::consts::ARCH,
        "webview": tauri::webview_version().ok(),
        "gpu": crate::gpu_name(),
        "audio": {
            "outputs": logs::device_summary(&audio.outputs, audio.default_output.as_deref()),
            "inputs": logs::device_summary(&audio.inputs, audio.default_input.as_deref()),
        },
        "monitors": monitors,
    })
}
