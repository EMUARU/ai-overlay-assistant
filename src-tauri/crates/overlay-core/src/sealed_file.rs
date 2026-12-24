//! One encrypted text file: the running meeting (`recovery.rs`) and the
//! questions to practise again (#79). Without encryption nothing is written,
//! because the content is what other people said.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::PathBuf;

/// First bytes of the file, with the format version.
const MAGIC: &[u8] = b"AOAM1\n";
/// Far more than hours of speech; more means something is wrong.
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

type Convert = fn(&[u8]) -> Result<Vec<u8>, String>;

/// Encryption for this Windows account (DPAPI in the app).
#[derive(Clone, Copy)]
pub struct Cipher {
    pub seal: Convert,
    pub open: Convert,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Content {
    Nothing,
    /// There is a file, but it can't be read.
    Damaged,
    Text(String),
}

pub struct SealedFile {
    pub path: PathBuf,
    cipher: Cipher,
}

impl SealedFile {
    pub fn new(path: PathBuf, cipher: Cipher) -> Self {
        Self { path, cipher }
    }

    pub fn temp(&self) -> PathBuf {
        self.path.with_extension("tmp")
    }

    pub fn read(&self) -> io::Result<Content> {
        let bytes = match fs::read(&self.path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Content::Nothing),
            read => read?,
        };
        let text = bytes
            .strip_prefix(MAGIC)
            .and_then(|sealed| (self.cipher.open)(sealed).ok())
            .and_then(|plain| String::from_utf8(plain).ok());
        Ok(text.map_or(Content::Damaged, Content::Text))
    }

    /// Replaces the file as a whole: a crash in between leaves the old one.
    pub fn save(&self, content: &str) -> Result<(), String> {
        if content.len() > MAX_BYTES {
            return Err("內容太大".into());
        }
        let sealed = (self.cipher.seal)(content.as_bytes())?;
        let write = || -> io::Result<()> {
            if let Some(dir) = self.path.parent() {
                fs::create_dir_all(dir)?;
            }
            let mut f = File::create(self.temp())?;
            f.write_all(MAGIC)?;
            f.write_all(&sealed)?;
            f.sync_all()?;
            drop(f);
            fs::rename(self.temp(), &self.path)
        };
        write().map_err(|e| {
            let _ = fs::remove_file(self.temp());
            e.to_string()
        })
    }

    pub fn delete(&self) -> io::Result<()> {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_replaces_and_deletes_one_text() {
        let flip: Convert = |b| Ok(b.iter().map(|b| b ^ 0x5a).collect());
        let dir = tempfile::tempdir().unwrap();
        let f = SealedFile::new(
            dir.path().join("new").join("practice.bin"),
            Cipher {
                seal: flip,
                open: flip,
            },
        );
        assert_eq!(f.read().unwrap(), Content::Nothing);
        f.delete().unwrap();
        f.save("第一題").unwrap();
        f.save("第二題").unwrap();
        assert_eq!(f.read().unwrap(), Content::Text("第二題".into()));
        assert!(!f.temp().exists());
        assert!(!fs::read(&f.path)
            .unwrap()
            .windows(3)
            .any(|w| w == "二".as_bytes()));
        fs::write(&f.path, b"x").unwrap();
        assert_eq!(f.read().unwrap(), Content::Damaged);
        f.delete().unwrap();
        assert_eq!(f.read().unwrap(), Content::Nothing);
    }
}
