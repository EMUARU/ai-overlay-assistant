//! Diagnostic log on this computer (#39, ADR 0016).
//!
//! A few small files that are replaced in turn, written through `tracing`.
//! Two rules keep private things out:
//! - Code never logs what was said, seen or typed, only lengths and times.
//! - Every line goes through [`redact`] before it is written, in case a key
//!   is part of an error message.

use crate::settings::Settings;
use regex::Regex;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, RwLock};
use tracing::level_filters::LevelFilter;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::{reload, Registry};

/// Values of the `log_level` setting.
pub const LOG_LEVELS: [&str; 4] = ["off", "error", "info", "debug"];

/// Only these crates are logged: a library could log a request with its headers.
const OWN_CRATES: [&str; 2] = ["overlay_core", "ai_overlay_assistant_lib"];

const FILE_BYTES: u64 = 1_000_000;
/// The current file and the ones before it.
const FILES: usize = 3;
const HIDDEN: &str = "<hidden>";

// ---- keys ----------------------------------------------------------------------

static SECRETS: LazyLock<RwLock<Vec<String>>> = LazyLock::new(Default::default);

/// Never write this value: a key or password that the app has read or stored.
pub fn hide_secret(value: &str) {
    let value = value.trim();
    // Anything shorter would blank out ordinary words.
    if value.chars().count() < 4 {
        return;
    }
    if let Ok(mut all) = SECRETS.write() {
        if !all.iter().any(|s| s == value) {
            all.push(value.to_string());
            // A key that contains another one goes first.
            all.sort_by_key(|s| std::cmp::Reverse(s.len()));
        }
    }
}

/// `text` without keys, passwords and the Windows user name.
pub fn redact(text: &str) -> String {
    static PATTERNS: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
        [
            // Anthropic keys, `Authorization` values, Deepgram keys (40 hex digits).
            (r"sk-ant-[A-Za-z0-9_-]+", HIDDEN),
            (
                r"(?i)\b(token|bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}",
                "$1 <hidden>",
            ),
            (r"\b[0-9A-Fa-f]{32,}\b", HIDDEN),
            // `http://user:password@host`
            (r"://[^/\s@]+@", "://<hidden>@"),
            (r#"(?i)(\b[a-z]:[\\/]+users[\\/]+)[^\\/\s"]+"#, "$1<user>"),
        ]
        .into_iter()
        .map(|(re, with)| (Regex::new(re).expect("valid pattern"), with))
        .collect()
    });
    let mut out = text.to_string();
    if let Ok(all) = SECRETS.read() {
        for s in all.iter() {
            out = out.replace(s.as_str(), HIDDEN);
        }
    }
    for (re, with) in PATTERNS.iter() {
        if let Cow::Owned(changed) = re.replace_all(&out, *with) {
            out = changed;
        }
    }
    out
}

// ---- files ---------------------------------------------------------------------

/// `app.log`, then `app.1.log`, `app.2.log` … with older lines.
fn file_name(age: usize) -> String {
    match age {
        0 => "app.log".into(),
        n => format!("app.{n}.log"),
    }
}

/// Log file that starts over when it is full and keeps a few before it.
struct RotatingFile {
    dir: PathBuf,
    max_bytes: u64,
    files: usize,
    /// Opened at the first line, so with the log off there is no file.
    open: Option<(File, u64)>,
}

impl RotatingFile {
    fn write_line(&mut self, line: &[u8]) -> io::Result<()> {
        if let Some((_, size)) = &self.open {
            if *size > 0 && size + line.len() as u64 > self.max_bytes {
                self.open = None; // Windows does not rename an open file
                self.shift();
            }
        }
        if self.open.is_none() {
            fs::create_dir_all(&self.dir)?;
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join(file_name(0)))?;
            let size = file.metadata()?.len();
            self.open = Some((file, size));
        }
        let (file, size) = self.open.as_mut().expect("opened above");
        file.write_all(line)?;
        *size += line.len() as u64;
        Ok(())
    }

    fn shift(&self) {
        let path = |age| self.dir.join(file_name(age));
        let _ = fs::remove_file(path(self.files - 1));
        for age in (0..self.files - 1).rev() {
            let _ = fs::rename(path(age), path(age + 1));
        }
    }
}

/// Hands each finished line, redacted, to the file.
#[derive(Clone)]
struct LogWriter(Arc<Mutex<RotatingFile>>);

impl Write for LogWriter {
    /// `tracing_subscriber::fmt` writes one whole line at a time.
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        let clean = redact(&String::from_utf8_lossy(line));
        if let Ok(mut file) = self.0.lock() {
            file.write_line(clean.as_bytes())?;
        }
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for LogWriter {
    type Writer = LogWriter;
    fn make_writer(&'a self) -> LogWriter {
        self.clone()
    }
}

fn filter(level: &str) -> Targets {
    let level = match level {
        "off" => LevelFilter::OFF,
        "error" => LevelFilter::WARN, // "errors only" includes warnings
        "debug" => LevelFilter::DEBUG,
        _ => LevelFilter::INFO,
    };
    Targets::new().with_targets(OWN_CRATES.map(|name| (name, level)))
}

/// Changes the level while the app runs.
pub struct LogControl {
    handle: reload::Handle<Targets, Registry>,
}

impl LogControl {
    pub fn set_level(&self, level: &str) {
        let _ = self.handle.reload(filter(level));
    }
}

fn subscriber_with(
    dir: &Path,
    level: &str,
    max_bytes: u64,
) -> (impl tracing::Subscriber + Send + Sync, LogControl) {
    let writer = LogWriter(Arc::new(Mutex::new(RotatingFile {
        dir: dir.to_path_buf(),
        max_bytes,
        files: FILES,
        open: None,
    })));
    let (filter, handle) = reload::Layer::new(filter(level));
    let subscriber = Registry::default().with(filter).with(
        tracing_subscriber::fmt::layer()
            .with_writer(writer)
            .with_ansi(false),
    );
    (subscriber, LogControl { handle })
}

/// A subscriber that writes to `dir` (created when there is something to write).
pub fn subscriber(dir: &Path, level: &str) -> (impl tracing::Subscriber + Send + Sync, LogControl) {
    subscriber_with(dir, level, FILE_BYTES)
}

// ---- what the log says about sound ----------------------------------------------

/// Turns the level meter's values into one log entry every 30 seconds: enough
/// to see a microphone that hears nothing.
#[derive(Default)]
pub struct LevelSummary {
    count: u32,
    sum: f32,
    max: f32,
}

impl LevelSummary {
    /// Meter values (one per 100 ms) in one entry.
    pub const EVERY: u32 = 300;

    /// The average and highest level when 30 seconds are full.
    pub fn push(&mut self, level: f32) -> Option<(f32, f32)> {
        self.count += 1;
        self.sum += level;
        self.max = self.max.max(level);
        if self.count < Self::EVERY {
            return None;
        }
        let done = std::mem::take(self);
        Some((done.sum / done.count as f32, done.max))
    }
}

// ---- export --------------------------------------------------------------------

/// Text settings that say nothing about the user. Any other text, also one that
/// is added later, is exported as its length only.
const PLAIN_TEXT: [&str; 10] = [
    "sttEngine",
    "sttLanguage",
    "deepgramModel",
    "whisperModel",
    "llmModel",
    "llmEffort",
    "promptPreset",
    "answerLanguage",
    "theme",
    "logLevel",
];

/// The settings for the export: switches, numbers and model names.
pub fn clean_settings(settings: &Settings) -> Value {
    let mut all = serde_json::to_value(settings).unwrap_or_default();
    if let Some(map) = all.as_object_mut() {
        for (name, value) in map.iter_mut() {
            if let (Some(text), false) = (value.as_str(), PLAIN_TEXT.contains(&name.as_str())) {
                *value = json!({ "chars": text.chars().count() });
            }
        }
    }
    all
}

/// Audio devices for the export: how many, and which one (from 1) is the
/// default. No names: Windows names a headset after its owner.
pub fn device_summary(names: &[String], default: Option<&str>) -> Value {
    json!({
        "count": names.len(),
        "default": default.and_then(|d| names.iter().position(|n| n == d)).map(|i| i + 1),
    })
}

/// A zip with the log files, the settings without private text, and `info`
/// (version and devices) and `latency` (numbers) as given.
pub fn diagnostics_zip(
    log_dir: &Path,
    settings: &Settings,
    info: &Value,
    latency: &str,
) -> io::Result<Vec<u8>> {
    let pretty = |v: &Value| serde_json::to_string_pretty(v).unwrap_or_default();
    let mut entries = vec![
        ("info.json".to_string(), pretty(info)),
        ("settings.json".to_string(), pretty(&clean_settings(settings))),
        ("latency.json".to_string(), latency.to_string()),
    ];
    for age in 0..FILES {
        let mut bytes = Vec::new();
        match File::open(log_dir.join(file_name(age))) {
            Ok(mut f) => f.read_to_end(&mut bytes)?,
            Err(_) => continue,
        };
        entries.push((file_name(age), String::from_utf8_lossy(&bytes).into_owned()));
    }
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in entries {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .map_err(io::Error::other)?;
        // Again: a key could have been stored after a line was written.
        zip.write_all(redact(&text).as_bytes())?;
    }
    Ok(zip.finish().map_err(io::Error::other)?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tracing::{debug, error, info};

    fn all_text(dir: &Path) -> String {
        (0..FILES)
            .rev()
            .filter_map(|age| fs::read_to_string(dir.join(file_name(age))).ok())
            .collect()
    }

    #[test]
    fn keys_never_reach_the_file() {
        let dir = tempfile::tempdir().unwrap();
        hide_secret("my proxy pass");
        hide_secret("abc"); // too short: would blank out words
        let deepgram = "0123456789abcdef0123456789abcdef01234567";
        let (sub, _control) = subscriber(dir.path(), "debug");
        tracing::subscriber::with_default(sub, || {
            error!("401 for key sk-ant-api03-Ab_c-9 (x-api-key)");
            error!(header = "Authorization: Token short-key-1", "refused {deepgram}");
            error!("proxy http://joe:hunter2@10.0.0.1:8080 refused, tried my proxy pass");
            error!(r"cannot open C:\Users\Joe Chen\AppData\x.json, abc");
        });
        let text = all_text(dir.path());
        for secret in [
            "sk-ant",
            "short-key-1",
            deepgram,
            "hunter2",
            "my proxy pass",
            r"Users\Joe",
        ] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        assert_eq!(text.lines().count(), 4);
        assert!(text.contains("10.0.0.1:8080 refused") && text.contains("abc"));
    }

    #[test]
    fn a_full_file_starts_over_and_old_ones_go() {
        let dir = tempfile::tempdir().unwrap();
        let (sub, _control) = subscriber_with(dir.path(), "info", 2_000);
        tracing::subscriber::with_default(sub, || {
            for n in 0..200 {
                info!(n, "line");
            }
        });
        let names: Vec<_> = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap()).collect();
        assert_eq!(names.len(), FILES);
        assert!(names.iter().all(|e| e.metadata().unwrap().len() <= 2_000));
        // The newest lines are there, in order.
        let text = all_text(dir.path());
        let numbers: Vec<u32> = text
            .lines()
            .map(|l| l.rsplit("n=").next().unwrap().parse().unwrap())
            .collect();
        assert_eq!(*numbers.last().unwrap(), 199);
        assert!(numbers.windows(2).all(|w| w[1] == w[0] + 1), "{numbers:?}");
    }

    #[test]
    fn the_level_can_change_and_off_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let (sub, control) = subscriber(dir.path(), "off");
        tracing::subscriber::with_default(sub, || {
            error!("one");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
            control.set_level("info");
            info!("two");
            debug!("three");
            control.set_level("debug");
            debug!("four");
            // A library's own messages stay out at every level.
            error!(target: "hyper::client", "five");
            control.set_level("error");
            info!("six");
        });
        let text = all_text(dir.path());
        let found: Vec<bool> = ["one", "two", "three", "four", "five", "six"]
            .iter()
            .map(|w| text.contains(w))
            .collect();
        assert_eq!(found, [false, true, false, true, false, false]);
    }

    #[test]
    fn sound_is_summed_up_every_30_seconds() {
        let mut s = LevelSummary::default();
        let done: Vec<_> = (0..600)
            .filter_map(|i| s.push(if i == 5 { 0.4 } else { 0.1 }))
            .collect();
        assert_eq!(done.len(), 2);
        assert!((done[0].0 - 0.101).abs() < 1e-4 && done[0].1 == 0.4);
        assert!(done[1].1 < 0.11);
    }

    #[test]
    fn devices_are_counted_not_named() {
        let names = [
            "喇叭 (Realtek)".to_string(),
            "Headphones (Joey's AirPods)".to_string(),
        ];
        let one = device_summary(&names, Some("Headphones (Joey's AirPods)"));
        assert_eq!(one, json!({ "count": 2, "default": 2 }));
        assert_eq!(device_summary(&[], None), json!({ "count": 0, "default": null }));
    }

    #[test]
    fn the_export_has_no_private_text() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("app.log"), "old line sk-ant-api03-zzz\n").unwrap();
        // Every text setting that is not known to be harmless.
        let mut all = serde_json::to_value(Settings::default()).unwrap();
        for (name, value) in all.as_object_mut().unwrap() {
            if value.is_string() && !PLAIN_TEXT.contains(&name.as_str()) {
                *value = json!("王小明的履歷");
            }
        }
        let settings: Settings = serde_json::from_value(all).unwrap();
        let bytes = diagnostics_zip(dir.path(), &settings, &json!({"version": "1"}), "{}").unwrap();

        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut names = Vec::new();
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).unwrap();
            let mut text = String::new();
            f.read_to_string(&mut text).unwrap();
            assert!(!text.contains("王小明") && !text.contains("sk-ant"), "{text}");
            let name = f.name().unwrap().to_string();
            if name == "settings.json" {
                let v: Value = serde_json::from_str(&text).unwrap();
                assert_eq!(v["userContext"], json!({ "chars": 6 }));
                assert_eq!(v["whisperModel"], json!(settings.whisper_model));
                assert_eq!(v["micGain"], json!(settings.mic_gain));
            }
            names.push(name);
        }
        assert_eq!(names, ["info.json", "settings.json", "latency.json", "app.log"]);
    }
}
