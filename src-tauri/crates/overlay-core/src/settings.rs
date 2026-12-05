//! User settings: model, persistence and validation.
//!
//! Settings live in a JSON file in the app's config directory. API keys are
//! deliberately *not* part of this struct: they are kept in the OS credential
//! store by the app layer, so the settings file never contains a secret.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const LLM_MODELS: &[&str] = &["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
pub const LLM_EFFORTS: &[&str] = &["low", "medium", "high"];
/// Deepgram language codes offered in the UI. `multi` is code-switching.
pub const STT_LANGUAGES: &[&str] = &["zh-TW", "zh-CN", "en", "multi", "ja", "ko"];
/// Deepgram streaming models offered in the UI, with the language settings
/// each supports (Deepgram docs, models overview, 2026-12). Any other model
/// name may still be typed in ("custom"); it is then not checked.
pub const DEEPGRAM_MODELS: &[(&str, &[&str])] = &[
    ("nova-3", &["zh-TW", "zh-CN", "en", "multi", "ja", "ko"]),
    ("nova-2", &["zh-TW", "zh-CN", "en", "ja", "ko"]),
    ("nova-3-medical", &["en", "multi"]),
];

/// Whether a known Deepgram model supports the language setting; `None` for
/// a custom model name.
pub fn deepgram_supports(model: &str, stt_language: &str) -> Option<bool> {
    DEEPGRAM_MODELS
        .iter()
        .find(|(m, _)| *m == model)
        .map(|(_, langs)| langs.contains(&stt_language))
}

/// Built-in answer styles; the instructions for each live in the frontend (`src/prompt.ts`).
pub const PROMPT_PRESETS: &[&str] = &["interview", "coding", "sales", "meeting", "custom"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SttEngine {
    Deepgram,
    Whisper,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WhisperModel {
    Base,
    Small,
    LargeV3TurboQ5,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Hotkeys {
    pub toggle_overlay: String,
    pub assist: String,
    pub toggle_listening: String,
    pub toggle_click_through: String,
    pub clear_session: String,
    pub move_up: String,
    pub move_down: String,
    pub move_left: String,
    pub move_right: String,
    pub toggle_stealth: String,
    pub restart_listening: String,
}

impl Default for Hotkeys {
    fn default() -> Self {
        Self {
            toggle_overlay: "Ctrl+Backslash".into(),
            assist: "Ctrl+Shift+Enter".into(),
            toggle_listening: "Ctrl+Shift+L".into(),
            toggle_click_through: "Ctrl+Shift+X".into(),
            clear_session: "Ctrl+Shift+R".into(),
            move_up: "Ctrl+Alt+ArrowUp".into(),
            move_down: "Ctrl+Alt+ArrowDown".into(),
            move_left: "Ctrl+Alt+ArrowLeft".into(),
            move_right: "Ctrl+Alt+ArrowRight".into(),
            toggle_stealth: "Ctrl+Shift+H".into(),
            restart_listening: "Ctrl+Alt+R".into(),
        }
    }
}

/// Every hotkey action, in a fixed order, so the app can register them in a loop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    ToggleOverlay,
    Assist,
    ToggleListening,
    ToggleClickThrough,
    ClearSession,
    MoveUp,
    MoveDown,
    MoveLeft,
    MoveRight,
    ToggleStealth,
    RestartListening,
}

impl Hotkeys {
    pub fn entries(&self) -> [(HotkeyAction, &str); 11] {
        use HotkeyAction::*;
        [
            (ToggleOverlay, &self.toggle_overlay),
            (Assist, &self.assist),
            (ToggleListening, &self.toggle_listening),
            (ToggleClickThrough, &self.toggle_click_through),
            (ClearSession, &self.clear_session),
            (MoveUp, &self.move_up),
            (MoveDown, &self.move_down),
            (MoveLeft, &self.move_left),
            (MoveRight, &self.move_right),
            (ToggleStealth, &self.toggle_stealth),
            (RestartListening, &self.restart_listening),
        ]
    }

    /// A settings file from before `restart_listening` existed gets its
    /// default; if the user already gave that combination to another action,
    /// pick a free fallback instead of failing validation (which would
    /// discard the whole file).
    fn migrate_restart_listening(&mut self) {
        let taken = |h: &Hotkeys, combo: &str| {
            h.entries().iter().any(|(a, c)| {
                *a != HotkeyAction::RestartListening && normalize_hotkey(c) == normalize_hotkey(combo)
            })
        };
        if !taken(self, &self.restart_listening) {
            return;
        }
        for combo in ["Ctrl+Alt+R", "Ctrl+Shift+Alt+R", "Ctrl+Alt+F5"] {
            if !taken(self, combo) {
                self.restart_listening = combo.into();
                return;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub stt_engine: SttEngine,
    pub stt_language: String,
    pub deepgram_model: String,
    pub whisper_model: WhisperModel,
    /// Run Whisper on the GPU when there is one (falls back to the CPU).
    pub whisper_gpu: bool,
    pub capture_mic: bool,
    /// System-audio (loopback) device name; empty = Windows default output.
    pub output_device: String,
    /// Microphone device name; empty = Windows default input.
    pub input_device: String,
    /// Microphone gain (×), applied before speech detection and STT.
    pub mic_gain: f32,
    /// Microphone speech-detection sensitivity, 1 (loud only) .. 10 (whispers).
    pub mic_sensitivity: u8,
    /// System-audio gain (×).
    pub system_gain: f32,
    /// System-audio speech-detection sensitivity, 1 .. 10.
    pub system_sensitivity: u8,
    pub llm_model: String,
    pub llm_effort: String,
    /// Claude Console workspace ID (`wrkspc_...`), sent as `anthropic-workspace-id`.
    /// Needed only for an API key scoped to the whole organization; empty = none.
    pub anthropic_workspace_id: String,
    /// How much of the most recent transcript goes into each prompt.
    pub transcript_context_chars: u32,
    /// Answer style: one of `PROMPT_PRESETS`.
    pub prompt_preset: String,
    /// The user's own instructions, added after the preset (or used alone with `custom`).
    pub custom_prompt: String,
    /// Free text the user wants the AI to know: resume, job description, notes.
    pub user_context: String,
    pub answer_language: String,
    /// Answer automatically when the other side finishes a question.
    pub auto_answer: bool,
    /// Pause after the question before answering automatically.
    pub auto_answer_delay_ms: u32,
    pub opacity: f32,
    pub font_size: u32,
    /// Font size of the transcript pane (px).
    pub transcript_font_size: u32,
    /// Hide the overlay from screen capture, sharing and recording.
    pub stealth: bool,
    /// Optional HTTP proxy for every connection (`http://host:port`); empty = system default.
    pub proxy: String,
    pub hotkeys: Hotkeys,
}

/// Input gain limits (×).
pub const MIN_GAIN: f32 = 0.5;
pub const MAX_MIC_GAIN: f32 = 8.0;
pub const MAX_SYSTEM_GAIN: f32 = 4.0;

/// Empty, or a Console workspace ID: `wrkspc_` followed by letters and digits.
/// (It goes into an HTTP header, so nothing else is allowed.)
pub fn valid_workspace_id(id: &str) -> bool {
    id.is_empty()
        || id
            .strip_prefix("wrkspc_")
            .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric()))
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            stt_engine: SttEngine::Deepgram,
            stt_language: "zh-TW".into(),
            deepgram_model: "nova-3".into(),
            whisper_model: WhisperModel::Small,
            whisper_gpu: true,
            capture_mic: false,
            output_device: String::new(),
            input_device: String::new(),
            mic_gain: 1.0,
            mic_sensitivity: crate::tuning::DEFAULT_SENSITIVITY,
            system_gain: 1.0,
            system_sensitivity: crate::tuning::DEFAULT_SENSITIVITY,
            llm_model: "claude-opus-5-5".into(),
            llm_effort: "low".into(),
            anthropic_workspace_id: String::new(),
            transcript_context_chars: 6_000,
            prompt_preset: "interview".into(),
            custom_prompt: String::new(),
            user_context: String::new(),
            answer_language: "繁體中文".into(),
            auto_answer: true,
            auto_answer_delay_ms: 1_200,
            opacity: 0.85,
            font_size: 13,
            transcript_font_size: 12,
            stealth: true,
            proxy: String::new(),
            hotkeys: Hotkeys::default(),
        }
    }
}

/// Normalise an accelerator for duplicate detection: modifiers in a fixed
/// order, case-insensitive, common aliases folded together.
pub fn normalize_hotkey(s: &str) -> String {
    let mut mods: Vec<&str> = Vec::new();
    let mut key = String::new();
    for part in s.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "commandorcontrol" | "cmdorctrl" => mods.push("ctrl"),
            "shift" => mods.push("shift"),
            "alt" | "option" => mods.push("alt"),
            "super" | "win" | "meta" | "cmd" | "command" => mods.push("super"),
            other => key = other.trim_start_matches("arrow").to_string(),
        }
    }
    mods.sort_unstable();
    mods.dedup();
    mods.push(&key);
    mods.join("+")
}

impl Settings {
    /// Check value ranges and hotkey uniqueness. Whether each hotkey string
    /// parses as an OS accelerator is checked by the app layer.
    pub fn validate(&self) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if !LLM_MODELS.contains(&self.llm_model.as_str()) {
            errors.push(format!("不支援的模型：{}", self.llm_model));
        }
        if !LLM_EFFORTS.contains(&self.llm_effort.as_str()) {
            errors.push(format!("不支援的思考深度：{}", self.llm_effort));
        }
        if !STT_LANGUAGES.contains(&self.stt_language.as_str()) {
            errors.push(format!("不支援的語言：{}", self.stt_language));
        }
        if self.deepgram_model.trim().is_empty() {
            errors.push("Deepgram 模型不可為空".into());
        } else if self.stt_engine == SttEngine::Deepgram
            && deepgram_supports(&self.deepgram_model, &self.stt_language) == Some(false)
        {
            errors.push(format!(
                "Deepgram {} 不支援目前的語言（{}），請改用 nova-3",
                self.deepgram_model, self.stt_language
            ));
        }
        for (gain, max, name) in [
            (self.mic_gain, MAX_MIC_GAIN, "麥克風"),
            (self.system_gain, MAX_SYSTEM_GAIN, "系統聲音"),
        ] {
            if !(MIN_GAIN..=max).contains(&gain) || gain.is_nan() {
                errors.push(format!("{name}增益必須介於 {MIN_GAIN} 與 {max} 倍之間"));
            }
        }
        for (s, name) in [
            (self.mic_sensitivity, "麥克風"),
            (self.system_sensitivity, "系統聲音"),
        ] {
            if !(crate::tuning::MIN_SENSITIVITY..=crate::tuning::MAX_SENSITIVITY).contains(&s) {
                errors.push(format!("{name}靈敏度必須介於 1 與 10 之間"));
            }
        }
        if !(0.3..=1.0).contains(&self.opacity) || self.opacity.is_nan() {
            errors.push("透明度必須介於 30% 與 100% 之間".into());
        }
        if !(500..=50_000).contains(&self.transcript_context_chars) {
            errors.push("逐字稿上下文長度必須介於 500 與 50000 字之間".into());
        }
        if !(300..=5_000).contains(&self.auto_answer_delay_ms) {
            errors.push("自動回答等待時間必須介於 300 與 5000 毫秒之間".into());
        }
        if !(11..=22).contains(&self.font_size) {
            errors.push("字體大小必須介於 11 與 22 之間".into());
        }
        if !(10..=22).contains(&self.transcript_font_size) {
            errors.push("逐字稿字體大小必須介於 10 與 22 之間".into());
        }
        if !valid_workspace_id(&self.anthropic_workspace_id) {
            errors.push("Workspace ID 格式應為 wrkspc_ 開頭（可留空）".into());
        }
        if let Err(e) = crate::net::parse_proxy(&self.proxy) {
            errors.push(e);
        }
        if !PROMPT_PRESETS.contains(&self.prompt_preset.as_str()) {
            errors.push(format!("不支援的回答情境：{}", self.prompt_preset));
        }
        if self.custom_prompt.chars().count() > 20_000 {
            errors.push("自訂指示最多 20000 字".into());
        }
        if self.user_context.chars().count() > 50_000 {
            errors.push("背景資料最多 50000 字".into());
        }
        if self.answer_language.trim().is_empty() {
            errors.push("回答語言不可為空".into());
        }
        let mut seen: Vec<(String, HotkeyAction)> = Vec::new();
        for (action, combo) in self.hotkeys.entries() {
            if combo.trim().is_empty() {
                errors.push(format!("快捷鍵 {action:?} 不可為空"));
                continue;
            }
            let norm = normalize_hotkey(combo);
            if let Some((_, other)) = seen.iter().find(|(n, _)| *n == norm) {
                errors.push(format!("快捷鍵 {combo} 同時用在 {other:?} 與 {action:?}"));
            } else {
                seen.push((norm, action));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }
}

#[derive(Debug)]
pub struct Loaded {
    pub settings: Settings,
    /// Set when the file was unreadable and was moved aside to this path.
    pub backup: Option<PathBuf>,
}

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("設定無效：{}", .0.join("；"))]
    Invalid(Vec<String>),
    #[error("無法寫入設定檔：{0}")]
    Io(#[from] std::io::Error),
    #[error("無法序列化設定：{0}")]
    Json(#[from] serde_json::Error),
}

/// Load settings. A missing file gives defaults; a corrupt or invalid file is
/// renamed to `settings.json.bak` (so nothing is lost) and defaults are used.
pub fn load(path: &Path) -> Loaded {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => {
            return Loaded {
                settings: Settings::default(),
                backup: None,
            }
        }
    };
    let parsed = serde_json::from_str::<Settings>(&text).map(|mut s| {
        // The model field used to be free text: a file from before the
        // language check may hold a pair it now refuses. Switch that model
        // to nova-3 (supports every language) instead of discarding the file.
        if deepgram_supports(&s.deepgram_model, &s.stt_language) == Some(false) {
            s.deepgram_model = "nova-3".into();
        }
        s.hotkeys.migrate_restart_listening();
        s
    });
    match parsed {
        Ok(s) if s.validate().is_ok() => Loaded {
            settings: s,
            backup: None,
        },
        _ => {
            let backup = path.with_extension("json.bak");
            let moved = std::fs::rename(path, &backup).is_ok();
            Loaded {
                settings: Settings::default(),
                backup: moved.then_some(backup),
            }
        }
    }
}

/// Validate and write atomically (temp file + rename), creating the directory.
pub fn save(path: &Path, settings: &Settings) -> Result<(), SettingsError> {
    settings.validate().map_err(SettingsError::Invalid)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_valid() {
        Settings::default().validate().unwrap();
    }

    #[test]
    fn default_hotkeys_are_unique() {
        let h = Hotkeys::default();
        let mut norms: Vec<String> = h.entries().iter().map(|(_, c)| normalize_hotkey(c)).collect();
        norms.sort();
        norms.dedup();
        assert_eq!(norms.len(), h.entries().len());
    }

    #[test]
    fn normalize_folds_aliases_and_order() {
        assert_eq!(
            normalize_hotkey("Shift+Control+L"),
            normalize_hotkey("ctrl+shift+l")
        );
        assert_eq!(
            normalize_hotkey("CommandOrControl+Alt+Up"),
            normalize_hotkey("Ctrl+Alt+ArrowUp")
        );
    }

    #[test]
    fn duplicate_hotkeys_rejected() {
        let mut s = Settings::default();
        s.hotkeys.assist = "control+backslash".into();
        let errs = s.validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("同時用在")), "{errs:?}");
    }

    #[test]
    fn deepgram_model_must_support_the_language() {
        assert_eq!(deepgram_supports("nova-3", "zh-TW"), Some(true));
        assert_eq!(deepgram_supports("nova-2", "multi"), Some(false));
        assert_eq!(deepgram_supports("nova-3-medical", "zh-TW"), Some(false));
        assert_eq!(deepgram_supports("my-custom-model", "zh-TW"), None);
        let mut s = Settings {
            deepgram_model: "nova-3-medical".into(),
            ..Settings::default()
        };
        let errs = s.validate().unwrap_err();
        assert!(errs[0].contains("不支援"), "{errs:?}");
        // Only checked when Deepgram is the engine, and not for custom names.
        s.stt_engine = SttEngine::Whisper;
        assert!(s.validate().is_ok());
        s.stt_engine = SttEngine::Deepgram;
        s.deepgram_model = "my-custom-model".into();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn out_of_range_values_rejected() {
        let mut s = Settings::default();
        s.opacity = 0.1;
        s.llm_model = "gpt-4".into();
        s.llm_effort = "extreme".into();
        s.transcript_context_chars = 10;
        s.hotkeys.move_up = " ".into();
        s.auto_answer_delay_ms = 50;
        s.font_size = 40;
        s.proxy = "socks5://x:1".into();
        s.anthropic_workspace_id = "my workspace".into();
        s.prompt_preset = "poetry".into();
        s.transcript_font_size = 40;
        s.mic_gain = 20.0;
        s.system_gain = f32::NAN;
        s.mic_sensitivity = 0;
        s.system_sensitivity = 11;
        assert_eq!(s.validate().unwrap_err().len(), 15);
    }

    #[test]
    fn workspace_id_format() {
        assert!(valid_workspace_id(""));
        assert!(valid_workspace_id("wrkspc_01AbCdEfGhJkLmNpQrStUvWx"));
        assert!(!valid_workspace_id("wrkspc_"));
        assert!(!valid_workspace_id("01AbCd"));
        assert!(!valid_workspace_id("wrkspc_01\r\nX-Evil: 1"));
    }

    #[test]
    fn serializes_camel_case_and_round_trips() {
        let s = Settings::default();
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["sttEngine"], "deepgram");
        assert_eq!(json["whisperModel"], "small");
        assert_eq!(json["hotkeys"]["toggleOverlay"], "Ctrl+Backslash");
        assert_eq!(json["autoAnswer"], true);
        assert_eq!(json["autoAnswerDelayMs"], 1200);
        assert_eq!(json["fontSize"], 13);
        assert_eq!(json["anthropicWorkspaceId"], "");
        assert_eq!(json["stealth"], true);
        assert_eq!(json["transcriptFontSize"], 12);
        assert_eq!(json["whisperGpu"], true);
        assert_eq!(json["micGain"], 1.0);
        assert_eq!(json["micSensitivity"], 5);
        assert_eq!(json["systemGain"], 1.0);
        assert_eq!(json["systemSensitivity"], 5);
        assert_eq!(json["promptPreset"], "interview");
        assert_eq!(json["outputDevice"], "");
        assert_eq!(json["hotkeys"]["toggleStealth"], "Ctrl+Shift+H");
        let back: Settings = serde_json::from_value(json).unwrap();
        assert_eq!(back, s);
    }

    #[test]
    fn missing_fields_use_defaults() {
        let s: Settings = serde_json::from_str(r#"{"opacity":0.5,"hotkeys":{"assist":"Ctrl+J"}}"#).unwrap();
        assert_eq!(s.opacity, 0.5);
        assert_eq!(s.hotkeys.assist, "Ctrl+J");
        assert_eq!(s.hotkeys.toggle_overlay, "Ctrl+Backslash");
        assert_eq!(s.llm_model, "claude-opus-5-5");
    }

    #[test]
    fn settings_never_contain_api_keys() {
        let json = serde_json::to_string(&Settings::default())
            .unwrap()
            .to_lowercase();
        assert!(
            !json.contains("apikey")
                && !json.contains("api_key")
                && !json.contains("token")
                && !json.contains("secret")
        );
    }

    #[test]
    fn load_missing_file_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let l = load(&dir.path().join("settings.json"));
        assert_eq!(l.settings, Settings::default());
        assert!(l.backup.is_none());
    }

    #[test]
    fn save_then_load_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("settings.json");
        let mut s = Settings::default();
        s.user_context = "我是後端工程師，五年 Rust 經驗".into();
        s.stt_engine = SttEngine::Whisper;
        save(&path, &s).unwrap();
        assert_eq!(load(&path).settings, s);
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn old_file_with_an_incompatible_model_keeps_everything_else() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        old["deepgramModel"] = "nova-2".into();
        old["sttLanguage"] = "multi".into();
        old["userContext"] = "我的履歷".into();
        std::fs::write(&path, old.to_string()).unwrap();
        let l = load(&path);
        assert!(l.backup.is_none(), "must not discard the file");
        assert_eq!(l.settings.deepgram_model, "nova-3");
        assert_eq!(l.settings.stt_language, "multi");
        assert_eq!(l.settings.user_context, "我的履歷");
    }

    #[test]
    fn old_file_keeps_its_hotkeys_when_the_new_restart_combo_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        old["hotkeys"].as_object_mut().unwrap().remove("restartListening");
        old["hotkeys"]["assist"] = "Ctrl+Alt+R".into();
        old["userContext"] = "我的履歷".into();
        std::fs::write(&path, old.to_string()).unwrap();
        let l = load(&path);
        assert!(l.backup.is_none(), "must not discard the file");
        assert_eq!(l.settings.hotkeys.assist, "Ctrl+Alt+R");
        assert_eq!(l.settings.hotkeys.restart_listening, "Ctrl+Shift+Alt+R");
        assert_eq!(l.settings.user_context, "我的履歷");
        // Without a clash the default is kept.
        old["hotkeys"]["assist"] = "Ctrl+Shift+Enter".into();
        std::fs::write(&path, old.to_string()).unwrap();
        assert_eq!(load(&path).settings.hotkeys.restart_listening, "Ctrl+Alt+R");
    }

    #[test]
    fn corrupt_file_is_backed_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "{not json").unwrap();
        let l = load(&path);
        assert_eq!(l.settings, Settings::default());
        let backup = l.backup.expect("backup path");
        assert_eq!(std::fs::read_to_string(backup).unwrap(), "{not json");
        assert!(!path.exists());
    }

    #[test]
    fn invalid_values_in_file_are_backed_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"opacity": 5}"#).unwrap();
        let l = load(&path);
        assert_eq!(l.settings, Settings::default());
        assert!(l.backup.is_some());
    }

    #[test]
    fn save_rejects_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut s = Settings::default();
        s.opacity = 2.0;
        assert!(matches!(save(&path, &s), Err(SettingsError::Invalid(_))));
        assert!(!path.exists());
    }
}
