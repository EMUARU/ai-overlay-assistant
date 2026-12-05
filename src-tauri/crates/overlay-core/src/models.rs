//! Whisper model catalog and a verified downloader.
//!
//! Models are the official whisper.cpp GGML files on Hugging Face. Each
//! download is hashed while it streams and only moved into place when the
//! SHA-256 matches the value pinned here.

use crate::settings::WhisperModel;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::AsyncWriteExt;

pub const BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: WhisperModel,
    pub file: &'static str,
    pub size: u64,
    pub sha256: &'static str,
    pub label: &'static str,
}

pub const MODELS: [ModelInfo; 3] = [
    ModelInfo {
        id: WhisperModel::Base,
        file: "ggml-base.bin",
        size: 147_951_465,
        sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
        label: "base（148 MB，最快，準確度較低）",
    },
    ModelInfo {
        id: WhisperModel::Small,
        file: "ggml-small.bin",
        size: 487_601_967,
        sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
        label: "small（488 MB，速度與準確度平衡）",
    },
    ModelInfo {
        id: WhisperModel::LargeV3TurboQ5,
        file: "ggml-large-v3-turbo-q5_0.bin",
        size: 574_041_195,
        sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
        label: "large-v3-turbo（574 MB，最準，需要較快的 CPU）",
    },
];

pub fn info(model: WhisperModel) -> &'static ModelInfo {
    MODELS
        .iter()
        .find(|m| m.id == model)
        .expect("every model has catalog info")
}

pub fn url(model: WhisperModel) -> String {
    format!("{BASE_URL}/{}", info(model).file)
}

pub fn path_in(dir: &Path, model: WhisperModel) -> PathBuf {
    dir.join(info(model).file)
}

/// Cheap check used at startup: the file exists with the expected size.
/// (The full hash was verified when it was downloaded.)
pub fn is_installed(dir: &Path, model: WhisperModel) -> bool {
    std::fs::metadata(path_in(dir, model))
        .map(|m| m.len() == info(model).size)
        .unwrap_or(false)
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    #[error("下載失敗：{0}")]
    Http(String),
    #[error("下載的檔案雜湊不符（預期 {expected}，實際 {actual}），已刪除")]
    HashMismatch { expected: String, actual: String },
    #[error("已取消下載")]
    Cancelled,
    #[error("寫入檔案失敗：{0}")]
    Io(#[from] std::io::Error),
}

/// Download `url` to `dest`, verifying SHA-256. Writes to `dest.part` first, so
/// an interrupted or corrupt download never looks like an installed model.
/// `progress(done, total)` is called as bytes arrive.
pub async fn download(
    url: &str,
    dest: &Path,
    expected_sha256: &str,
    proxy: Option<&crate::net::ProxyConfig>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<(), DownloadError> {
    if let Some(dir) = dest.parent() {
        tokio::fs::create_dir_all(dir).await?;
    }
    let part = dest.with_extension("part");
    let result = async {
        let parsed = url::Url::parse(url).map_err(|e| DownloadError::Http(e.to_string()))?;
        crate::net::require_encrypted(&parsed).map_err(DownloadError::Http)?;
        let mut builder = reqwest::Client::builder();
        if let Some(p) = proxy {
            builder =
                builder.proxy(reqwest::Proxy::all(&p.url).map_err(|e| DownloadError::Http(e.to_string()))?);
        }
        let client = builder.build().map_err(|e| DownloadError::Http(e.to_string()))?;
        let resp = client
            .get(url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| DownloadError::Http(e.to_string()))?;
        let total = resp.content_length();
        let mut file = tokio::fs::File::create(&part).await?;
        let mut hasher = Sha256::new();
        let mut done = 0u64;
        let mut stream = resp.bytes_stream();
        progress(0, total);
        while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::Relaxed) {
                return Err(DownloadError::Cancelled);
            }
            let chunk = chunk.map_err(|e| DownloadError::Http(e.to_string()))?;
            hasher.update(&chunk);
            file.write_all(&chunk).await?;
            done += chunk.len() as u64;
            progress(done, total);
        }
        file.flush().await?;
        drop(file);
        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(expected_sha256) {
            return Err(DownloadError::HashMismatch {
                expected: expected_sha256.to_string(),
                actual,
            });
        }
        tokio::fs::rename(&part, dest).await?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_complete_and_well_formed() {
        for m in [
            WhisperModel::Base,
            WhisperModel::Small,
            WhisperModel::LargeV3TurboQ5,
        ] {
            let i = info(m);
            assert_eq!(i.sha256.len(), 64);
            assert!(i.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(url(m).starts_with("https://huggingface.co/") && url(m).ends_with(".bin"));
        }
    }

    #[test]
    fn installed_requires_exact_size() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!is_installed(dir.path(), WhisperModel::Base));
        std::fs::write(path_in(dir.path(), WhisperModel::Base), b"short").unwrap();
        assert!(!is_installed(dir.path(), WhisperModel::Base));
    }
}
