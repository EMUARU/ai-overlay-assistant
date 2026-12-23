//! The running meeting, kept in one file so it survives a crash (#75, ADR 0017).
//!
//! A normal exit deletes the file, so a file found at the start means the last
//! run ended abnormally. The content is opaque here (the page writes and reads
//! it) and encrypted by the caller's [`Cipher`]. Without encryption nothing is
//! written: this is what other people said.

use std::fs::{self, File, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

const FILE: &str = "meeting.bin";
const LOCK: &str = "meeting.lock";
/// First bytes of the file, with the format version.
const MAGIC: &[u8] = b"AOAM1\n";
/// Nobody continues a meeting this old; it is deleted unread.
pub const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Windows frees the lock of a crashed process a little later, so a quick
/// restart has to wait before it takes the lock for another running copy.
const LOCK_WAIT: Duration = Duration::from_secs(2);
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
pub enum Left {
    /// The last run ended normally, or had nothing to keep.
    Nothing,
    /// There was a file, but it can't be read. It is gone now.
    Damaged,
    Meeting(String),
}

pub struct Recovery {
    dir: PathBuf,
    cipher: Cipher,
    /// Held while the app runs. None: another copy of the app has it, so the
    /// file is that one's meeting and this copy leaves it alone.
    lock: Option<File>,
    /// An earlier meeting was found and the user has not chosen yet.
    undecided: bool,
    /// The app is leaving: a late save must not bring the file back.
    finished: bool,
}

impl Recovery {
    pub fn new(dir: &Path, cipher: Cipher) -> Self {
        Self {
            lock: lock(dir),
            dir: dir.to_path_buf(),
            cipher,
            undecided: false,
            finished: false,
        }
    }

    fn file(&self) -> PathBuf {
        self.dir.join(FILE)
    }

    fn temp(&self) -> PathBuf {
        self.dir.join(FILE).with_extension("tmp")
    }

    fn active(&self) -> bool {
        self.lock.is_some() && !self.finished
    }

    /// What the last run left behind. Blocks up to [`LOCK_WAIT`].
    pub fn load(&mut self, now: SystemTime) -> io::Result<Left> {
        let began = Instant::now();
        while self.lock.is_none() && !self.finished && began.elapsed() < LOCK_WAIT {
            std::thread::sleep(Duration::from_millis(50));
            self.lock = lock(&self.dir);
        }
        if !self.active() {
            return Ok(Left::Nothing);
        }
        let _ = fs::remove_file(self.temp()); // a crash in the middle of a save
        let changed = match fs::metadata(self.file()) {
            Ok(m) => m.modified()?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Left::Nothing),
            Err(e) => return Err(e),
        };
        // A clock that was set back gives an error here: then it is not old.
        if now.duration_since(changed).is_ok_and(|age| age > MAX_AGE) {
            self.delete()?;
            return Ok(Left::Nothing);
        }
        let bytes = fs::read(self.file())?;
        let text = bytes
            .strip_prefix(MAGIC)
            .and_then(|sealed| (self.cipher.open)(sealed).ok())
            .and_then(|plain| String::from_utf8(plain).ok());
        match text {
            Some(text) => {
                self.undecided = true;
                Ok(Left::Meeting(text))
            }
            None => {
                self.delete()?;
                Ok(Left::Damaged)
            }
        }
    }

    /// The user took the earlier meeting back or threw it away.
    pub fn decided(&mut self) {
        self.undecided = false;
    }

    /// Replace the file. The old one stays whole until the new one is on disk.
    pub fn save(&self, content: &str) -> Result<(), String> {
        if !self.active() {
            return Ok(());
        }
        if content.len() > MAX_BYTES {
            return Err("內容太大".into());
        }
        let sealed = (self.cipher.seal)(content.as_bytes())?;
        let write = || -> io::Result<()> {
            let mut f = File::create(self.temp())?;
            f.write_all(MAGIC)?;
            f.write_all(&sealed)?;
            // A power cut after the rename must not leave an empty file.
            f.sync_all()?;
            drop(f);
            fs::rename(self.temp(), self.file())
        };
        write().map_err(|e| {
            let _ = fs::remove_file(self.temp());
            e.to_string()
        })
    }

    /// The meeting was cleared: nothing to come back to.
    pub fn clear(&self) -> io::Result<()> {
        if self.active() {
            self.delete()?;
        }
        Ok(())
    }

    /// A normal exit. An earlier meeting nobody decided about stays for the next start.
    pub fn finish(&mut self) -> io::Result<()> {
        if !self.active() {
            return Ok(());
        }
        self.finished = true;
        if self.undecided {
            return Ok(());
        }
        self.delete()
    }

    fn delete(&self) -> io::Result<()> {
        match fs::remove_file(self.file()) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

/// The lock goes away with the process, however it ends.
fn lock(dir: &Path) -> Option<File> {
    let open = || -> io::Result<Option<File>> {
        fs::create_dir_all(dir)?;
        let f = File::create(dir.join(LOCK))?;
        match f.try_lock() {
            Ok(()) => Ok(Some(f)),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(e)) => Err(e),
        }
    };
    open().unwrap_or_else(|e| {
        tracing::warn!("no crash recovery: {e}");
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flip(b: &[u8]) -> Result<Vec<u8>, String> {
        Ok(b.iter().map(|b| b ^ 0x5a).collect())
    }
    const FLIP: Cipher = Cipher {
        seal: flip,
        open: flip,
    };

    fn meeting(text: &str) -> Left {
        Left::Meeting(text.into())
    }

    /// Ends without `finish`, like a crash: only the lock is released.
    fn crash(r: Recovery) {
        drop(r);
    }

    #[test]
    fn a_crash_leaves_the_last_save_and_a_normal_exit_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let mut r = Recovery::new(dir.path(), FLIP);
        assert_eq!(r.load(now).unwrap(), Left::Nothing);
        r.save("第一句").unwrap();
        r.save("第一句，第二句").unwrap();
        crash(r);

        let mut r = Recovery::new(dir.path(), FLIP);
        assert_eq!(r.load(now).unwrap(), meeting("第一句，第二句"));
        r.decided();
        r.finish().unwrap();
        r.save("太晚了").unwrap(); // a timer of the page fires while the app is leaving
        crash(r);
        assert_eq!(Recovery::new(dir.path(), FLIP).load(now).unwrap(), Left::Nothing);
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn the_file_is_not_readable_text() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recovery::new(dir.path(), FLIP);
        r.save("secret plan").unwrap();
        let bytes = fs::read(dir.path().join(FILE)).unwrap();
        assert!(!bytes.windows(6).any(|w| w == b"secret"));
    }

    #[test]
    fn nothing_is_written_when_it_cannot_be_encrypted() {
        let dir = tempfile::tempdir().unwrap();
        let broken = Cipher {
            seal: |_| Err("no key".into()),
            open: flip,
        };
        let r = Recovery::new(dir.path(), broken);
        assert_eq!(r.save("x"), Err("no key".into()));
        assert!(!dir.path().join(FILE).exists() && !r.temp().exists());
    }

    #[test]
    fn a_damaged_file_is_reported_once() {
        let dir = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let closed = Cipher {
            seal: flip,
            open: |_| Err("wrong account".into()),
        };
        for (bytes, cipher) in [
            (&b""[..], FLIP),
            (b"AOAM1", FLIP),
            (b"{\"lines\":[]}", FLIP),
            (b"AOAM1\n\xff\x00", FLIP), // 0xa5 0x5a is not UTF-8
            (b"AOAM1\nabc", closed),
        ] {
            fs::write(dir.path().join(FILE), bytes).unwrap();
            let mut r = Recovery::new(dir.path(), cipher);
            assert_eq!(r.load(now).unwrap(), Left::Damaged, "{bytes:?}");
            assert_eq!(r.load(now).unwrap(), Left::Nothing);
        }
    }

    #[test]
    fn an_unanswered_question_is_asked_again_and_old_meetings_go() {
        let dir = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        crash({
            let r = Recovery::new(dir.path(), FLIP);
            r.save("a").unwrap();
            r
        });
        for _ in 0..2 {
            let mut r = Recovery::new(dir.path(), FLIP);
            assert_eq!(r.load(now).unwrap(), meeting("a"));
            r.finish().unwrap(); // closed without choosing
        }
        let later = now + MAX_AGE + Duration::from_secs(60);
        assert_eq!(
            Recovery::new(dir.path(), FLIP).load(later).unwrap(),
            Left::Nothing
        );
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn a_second_copy_of_the_app_leaves_the_file_alone() {
        let dir = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let first = Recovery::new(dir.path(), FLIP);
        first.save("first").unwrap();
        let mut second = Recovery::new(dir.path(), FLIP);
        assert_eq!(second.load(now).unwrap(), Left::Nothing);
        second.save("second").unwrap();
        second.clear().unwrap();
        second.finish().unwrap();
        crash(first);
        assert_eq!(
            Recovery::new(dir.path(), FLIP).load(now).unwrap(),
            meeting("first")
        );
    }

    #[test]
    fn a_lock_that_is_freed_a_moment_late_is_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let first = Recovery::new(dir.path(), FLIP);
        first.save("a").unwrap();
        let mut second = Recovery::new(dir.path(), FLIP);
        let late = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            crash(first);
        });
        assert_eq!(second.load(SystemTime::now()).unwrap(), meeting("a"));
        late.join().unwrap();
    }

    #[test]
    fn a_crash_while_saving_keeps_the_save_before() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recovery::new(dir.path(), FLIP);
        r.save("whole").unwrap();
        fs::write(r.temp(), b"AOAM1\nhal").unwrap();
        crash(r);
        let mut r = Recovery::new(dir.path(), FLIP);
        assert_eq!(r.load(SystemTime::now()).unwrap(), meeting("whole"));
        assert!(!r.temp().exists());
    }

    #[test]
    fn clearing_deletes_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let r = Recovery::new(dir.path(), FLIP);
        r.save("a").unwrap();
        r.clear().unwrap();
        r.clear().unwrap();
        assert!(!dir.path().join(FILE).exists());
    }
}
