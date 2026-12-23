//! Crash recovery (#75): the page saves the running meeting through these
//! commands; `overlay_core::recovery` keeps the file, DPAPI encrypts it.

use crate::AppState;
use overlay_core::recovery::{Cipher, Left, Recovery};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tauri::State;
use tracing::{info, warn};

pub type Shared = Arc<Mutex<Recovery>>;

/// Only this Windows account on this computer can read it back.
pub const DPAPI: Cipher = Cipher {
    seal: dpapi::seal,
    open: dpapi::open,
};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftBehind {
    /// The meeting the last run did not get to end; null = nothing.
    meeting: Option<String>,
    /// There was one, but it can't be read.
    damaged: bool,
}

async fn with<T: Send + 'static>(
    state: State<'_, AppState>,
    f: impl FnOnce(&mut Recovery) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let shared = state.recovery.clone();
    tauri::async_runtime::spawn_blocking(move || f(&mut *shared.lock().map_err(|_| "狀態鎖定失敗")?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recovery_load(state: State<'_, AppState>) -> Result<LeftBehind, String> {
    with(state, |r| {
        let left = r.load(SystemTime::now()).map_err(|e| e.to_string())?;
        Ok(match left {
            Left::Nothing => LeftBehind::default(),
            Left::Damaged => {
                warn!("the last run ended abnormally; its meeting can't be read");
                LeftBehind {
                    meeting: None,
                    damaged: true,
                }
            }
            Left::Meeting(text) => {
                info!(
                    bytes = text.len(),
                    "the last run ended abnormally; found its meeting"
                );
                LeftBehind {
                    meeting: Some(text),
                    damaged: false,
                }
            }
        })
    })
    .await
}

/// Empty = the meeting was cleared, so the file goes too.
#[tauri::command]
pub async fn recovery_save(state: State<'_, AppState>, content: String) -> Result<(), String> {
    with(state, move |r| {
        if content.is_empty() {
            return r.clear().map_err(|e| e.to_string());
        }
        r.save(&content)
            .inspect_err(|e| warn!("could not save the meeting: {e}"))
    })
    .await
}

#[tauri::command]
pub async fn recovery_decided(state: State<'_, AppState>) -> Result<(), String> {
    with(state, |r| {
        r.decided();
        Ok(())
    })
    .await
}

/// A normal exit deletes the file.
pub fn finish(shared: &Shared) {
    if let Ok(mut r) = shared.lock() {
        if let Err(e) = r.finish() {
            warn!("could not delete the saved meeting: {e}");
        }
    }
}

#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    pub fn seal(plain: &[u8]) -> Result<Vec<u8>, String> {
        convert(plain, true)
    }

    pub fn open(sealed: &[u8]) -> Result<Vec<u8>, String> {
        convert(sealed, false)
    }

    fn convert(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(data.len()).map_err(|e| e.to_string())?,
            pbData: data.as_ptr().cast_mut(),
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let (none, flags) = (std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN);
        // SAFETY: the calls only read `input`, which outlives them, and on
        // success give `output` a buffer that is copied and then freed here.
        unsafe {
            let ok = if seal {
                CryptProtectData(
                    &input,
                    none,
                    none.cast(),
                    none.cast(),
                    none.cast(),
                    flags,
                    &mut output,
                )
            } else {
                let no_name = std::ptr::null_mut();
                CryptUnprotectData(
                    &input,
                    no_name,
                    none.cast(),
                    none.cast(),
                    none.cast(),
                    flags,
                    &mut output,
                )
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(output.pbData.cast());
            Ok(copy)
        }
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn seal(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("encryption is only implemented on Windows".into())
    }

    pub fn open(_: &[u8]) -> Result<Vec<u8>, String> {
        seal(&[])
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// The real Windows encryption, through the file.
    #[test]
    fn a_meeting_survives_and_is_not_readable_on_disk() {
        let dir = std::env::temp_dir().join(format!("overlay-recovery-{}", std::process::id()));
        let text = "{\"text\":\"secret 計畫\"}";
        let r = Recovery::new(&dir, DPAPI);
        r.save(text).unwrap();
        drop(r);
        let on_disk = std::fs::read(dir.join("meeting.bin")).unwrap();
        assert!(!on_disk.windows(6).any(|w| w == b"secret"));
        let mut r = Recovery::new(&dir, DPAPI);
        assert_eq!(r.load(SystemTime::now()).unwrap(), Left::Meeting(text.into()));
        r.decided();
        r.finish().unwrap();
        assert!(!dir.join("meeting.bin").exists());
        drop(r);

        // One changed byte is noticed.
        let mut sealed = (DPAPI.seal)(b"abc").unwrap();
        *sealed.last_mut().unwrap() ^= 1;
        assert!((DPAPI.open)(&sealed).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
