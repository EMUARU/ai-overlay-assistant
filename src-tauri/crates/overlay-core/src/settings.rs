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

/// Colours of the window (#25); defined in `src/styles.css`.
pub const THEMES: &[&str] = &["dark", "light", "contrast"];

/// Languages the live translation offers (#20); names are in `src/translate.ts`.
pub const TRANSLATE_LANGUAGES: &[&str] = &["zh-TW", "zh-CN", "en", "ja", "ko"];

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

/// Global hotkeys (UX §9.2a): all `Ctrl+Shift+Alt` + one mnemonic key.
/// Defaults use no punctuation keys: which key that is differs between
/// keyboard layouts (on JIS, "Equal" is the ";" key).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Hotkeys {
    pub assist: String,
    pub summary: String,
    pub followup: String,
    pub scroll_up: String,
    pub scroll_down: String,
    pub prev_answer: String,
    pub next_answer: String,
    pub toggle_transcript: String,
    pub toggle_compact: String,
    pub toggle_click_through: String,
    pub clear_session: String,
    pub move_up: String,
    pub move_down: String,
    pub move_left: String,
    pub move_right: String,
    pub toggle_listening: String,
    pub toggle_overlay: String,
    pub toggle_stealth: String,
    pub shorter: String,
    pub longer: String,
}

impl Default for Hotkeys {
    fn default() -> Self {
        Self {
            assist: "Ctrl+Shift+Alt+Enter".into(),
            summary: "Ctrl+Shift+Alt+S".into(),
            followup: "Ctrl+Shift+Alt+Q".into(),
            scroll_up: "Ctrl+Shift+Alt+PageUp".into(),
            scroll_down: "Ctrl+Shift+Alt+PageDown".into(),
            // Side by side on every layout; punctuation keys are not.
            prev_answer: "Ctrl+Shift+Alt+9".into(),
            next_answer: "Ctrl+Shift+Alt+0".into(),
            toggle_transcript: "Ctrl+Shift+Alt+D".into(),
            toggle_compact: "Ctrl+Shift+Alt+M".into(),
            toggle_click_through: "Ctrl+Shift+Alt+X".into(),
            clear_session: "Ctrl+Shift+Alt+Backspace".into(),
            move_up: "Ctrl+Shift+Alt+ArrowUp".into(),
            move_down: "Ctrl+Shift+Alt+ArrowDown".into(),
            move_left: "Ctrl+Shift+Alt+ArrowLeft".into(),
            move_right: "Ctrl+Shift+Alt+ArrowRight".into(),
            toggle_listening: "Ctrl+Shift+Alt+A".into(),
            toggle_overlay: "Ctrl+Shift+Alt+H".into(),
            toggle_stealth: "Ctrl+Shift+Alt+P".into(),
            // Brief / Expand: rewrite the answer shorter / longer (#65). The
            // app also registers numpad - / + for them (src/hotkeys.rs).
            shorter: "Ctrl+Shift+Alt+B".into(),
            longer: "Ctrl+Shift+Alt+E".into(),
        }
    }
}

/// Every hotkey action, in a fixed order, so the app can register them in a loop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    Assist,
    Summary,
    Followup,
    ScrollUp,
    ScrollDown,
    PrevAnswer,
    NextAnswer,
    ToggleTranscript,
    ToggleCompact,
    ToggleClickThrough,
    ClearSession,
    MoveUp,
    MoveDown,
    MoveLeft,
    MoveRight,
    ToggleListening,
    ToggleOverlay,
    ToggleStealth,
    Shorter,
    Longer,
}

impl HotkeyAction {
    /// The action's name as the settings page shows it (keep in step with
    /// `HOTKEY_LABELS` in src/hotkeys.ts).
    pub fn label(self) -> &'static str {
        match self {
            HotkeyAction::Assist => "回答",
            HotkeyAction::Summary => "摘要",
            HotkeyAction::Followup => "反問",
            HotkeyAction::ScrollUp => "回答往上捲",
            HotkeyAction::ScrollDown => "回答往下捲",
            HotkeyAction::PrevAnswer => "上一則回答",
            HotkeyAction::NextAnswer => "下一則回答",
            HotkeyAction::ToggleTranscript => "逐字稿展開 / 收回",
            HotkeyAction::ToggleCompact => "精簡 / 完整",
            HotkeyAction::ToggleClickThrough => "滑鼠穿透",
            HotkeyAction::ClearSession => "清除",
            HotkeyAction::MoveUp => "視窗往上移",
            HotkeyAction::MoveDown => "視窗往下移",
            HotkeyAction::MoveLeft => "視窗往左移",
            HotkeyAction::MoveRight => "視窗往右移",
            HotkeyAction::ToggleListening => "開始 / 停止聆聽",
            HotkeyAction::ToggleOverlay => "顯示 / 隱藏視窗",
            HotkeyAction::ToggleStealth => "隱身開 / 關",
            HotkeyAction::Shorter => "上一個回答改短",
            HotkeyAction::Longer => "上一個回答展開",
        }
    }

    /// Default scope (UX §9.2a): meeting actions only while listening, so the
    /// keys go back to other programs otherwise; three stay registered.
    pub fn listening_only_by_default(self) -> bool {
        !matches!(
            self,
            HotkeyAction::ToggleListening | HotkeyAction::ToggleOverlay | HotkeyAction::ToggleStealth
        )
    }
}

/// Settings version of the hotkey scheme; files without it predate UX §9.2a.
/// 3 = no punctuation keys in the defaults (#65).
pub const HOTKEY_SCHEME: u32 = 3;

impl Hotkeys {
    pub fn entries(&self) -> [(HotkeyAction, &str); 20] {
        use HotkeyAction::*;
        [
            (Assist, &self.assist),
            (Summary, &self.summary),
            (Followup, &self.followup),
            (ScrollUp, &self.scroll_up),
            (ScrollDown, &self.scroll_down),
            (PrevAnswer, &self.prev_answer),
            (NextAnswer, &self.next_answer),
            (ToggleTranscript, &self.toggle_transcript),
            (ToggleCompact, &self.toggle_compact),
            (ToggleClickThrough, &self.toggle_click_through),
            (ClearSession, &self.clear_session),
            (MoveUp, &self.move_up),
            (MoveDown, &self.move_down),
            (MoveLeft, &self.move_left),
            (MoveRight, &self.move_right),
            (ToggleListening, &self.toggle_listening),
            (ToggleOverlay, &self.toggle_overlay),
            (ToggleStealth, &self.toggle_stealth),
            (Shorter, &self.shorter),
            (Longer, &self.longer),
        ]
    }

    fn get_mut(&mut self, action: HotkeyAction) -> &mut String {
        use HotkeyAction::*;
        match action {
            Assist => &mut self.assist,
            Summary => &mut self.summary,
            Followup => &mut self.followup,
            ScrollUp => &mut self.scroll_up,
            ScrollDown => &mut self.scroll_down,
            PrevAnswer => &mut self.prev_answer,
            NextAnswer => &mut self.next_answer,
            ToggleTranscript => &mut self.toggle_transcript,
            ToggleCompact => &mut self.toggle_compact,
            ToggleClickThrough => &mut self.toggle_click_through,
            ClearSession => &mut self.clear_session,
            MoveUp => &mut self.move_up,
            MoveDown => &mut self.move_down,
            MoveLeft => &mut self.move_left,
            MoveRight => &mut self.move_right,
            ToggleListening => &mut self.toggle_listening,
            ToggleOverlay => &mut self.toggle_overlay,
            ToggleStealth => &mut self.toggle_stealth,
            Shorter => &mut self.shorter,
            Longer => &mut self.longer,
        }
    }

    /// Move a file from the old scheme (0.2.0 / PR 60 defaults) to UX §9.2a.
    /// A key still equal to an old default (or an old automatic fallback)
    /// takes the new default; keys the user changed stay. If a kept key
    /// collides with a new default, that action gets a free fallback, so
    /// validation never fails (which would discard the whole file).
    /// Returns true when anything changed.
    fn migrate_to_scheme_2(&mut self) -> bool {
        use HotkeyAction::*;
        let old: &[(HotkeyAction, &[&str])] = &[
            (ToggleOverlay, &["Ctrl+Backslash"]),
            (Assist, &["Ctrl+Shift+Enter"]),
            (ToggleListening, &["Ctrl+Shift+L"]),
            (ToggleClickThrough, &["Ctrl+Shift+X"]),
            (ClearSession, &["Ctrl+Shift+R"]),
            (MoveUp, &["Ctrl+Alt+ArrowUp"]),
            (MoveDown, &["Ctrl+Alt+ArrowDown"]),
            (MoveLeft, &["Ctrl+Alt+ArrowLeft"]),
            (MoveRight, &["Ctrl+Alt+ArrowRight"]),
            (ToggleStealth, &["Ctrl+Shift+H"]),
        ];
        let moved = self.move_old_defaults(old);
        // A key the user kept may now equal a new default of another action.
        let kept = |a: &HotkeyAction| old.iter().any(|(o, _)| o == a) && !moved.contains(a);
        let rest: Vec<HotkeyAction> = self
            .entries()
            .iter()
            .map(|(a, _)| *a)
            .filter(|a| !kept(a))
            .collect();
        let freed = self.free_added_defaults(&rest);
        !moved.is_empty() || freed
    }

    /// Move the punctuation-key defaults (scheme 2) to keys every keyboard
    /// layout has; keys the user changed stay. Returns true when anything changed.
    fn migrate_to_scheme_3(&mut self) -> bool {
        use HotkeyAction::*;
        let moved = self.move_old_defaults(&[
            (PrevAnswer, &["Ctrl+Shift+Alt+Comma"]),
            (NextAnswer, &["Ctrl+Shift+Alt+Period"]),
            (Shorter, &["Ctrl+Shift+Alt+Minus"]),
            (Longer, &["Ctrl+Shift+Alt+Equal"]),
        ]);
        self.free_added_defaults(&moved);
        !moved.is_empty()
    }

    /// Give each action still on one of its old defaults the current default.
    /// Returns the actions that moved.
    fn move_old_defaults(&mut self, old: &[(HotkeyAction, &[&str])]) -> Vec<HotkeyAction> {
        let mut defaults = Hotkeys::default();
        let mut moved = Vec::new();
        for (action, olds) in old {
            let current = normalize_hotkey(self.get_mut(*action));
            if olds.iter().any(|o| normalize_hotkey(o) == current) {
                *self.get_mut(*action) = defaults.get_mut(*action).clone();
                moved.push(*action);
            }
        }
        moved
    }

    /// Actions added after a file was saved take their defaults (serde
    /// `default`); if a key the user picked for another action already uses
    /// that default, the new action gets a free key instead, so validation
    /// never discards the file. Returns true when anything changed.
    fn free_added_defaults(&mut self, added: &[HotkeyAction]) -> bool {
        let mut changed = false;
        for &action in added {
            let mine = normalize_hotkey(self.get_mut(action));
            let clash = self
                .entries()
                .iter()
                .any(|(a, c)| *a != action && normalize_hotkey(c) == mine);
            if !clash {
                continue;
            }
            let free = (1..=12).map(|n| format!("Ctrl+Shift+Alt+F{n}")).find(|f| {
                !self
                    .entries()
                    .iter()
                    .any(|(_, c)| normalize_hotkey(c) == normalize_hotkey(f))
            });
            if let Some(f) = free {
                *self.get_mut(action) = f;
                changed = true;
            }
        }
        changed
    }
}

/// Hotkey actions added after scheme 2 (#65, #17): files without them load with
/// the defaults, moved aside on a clash.
const ADDED_ACTIONS: &[HotkeyAction] = &[
    HotkeyAction::Shorter,
    HotkeyAction::Longer,
    HotkeyAction::ToggleCompact,
];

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
    /// Ask a small model when the rules are unsure about a question (#69).
    /// Off by default: it sends the last few transcript lines once more.
    pub auto_answer_second_opinion: bool,
    /// List the knowledge base passages an answer used below it (#53). Off by
    /// default: in a meeting it is noise.
    pub show_sources: bool,
    /// Translate what the other side says, below each finished line (#20). Off
    /// by default: every line goes to Claude once more.
    pub translate: bool,
    /// Language to translate into: one of `TRANSLATE_LANGUAGES`.
    pub translate_to: String,
    /// Monitor to screenshot (`monitors::Monitor::id`); empty = the one the
    /// overlay is on (#24).
    pub capture_monitor: String,
    /// Said into the microphone, it asks for an answer (#26); empty = off.
    pub wake_word: String,
    /// What others call the user (separated by `、` or commas): a question that
    /// names someone else is not answered automatically (#66).
    pub user_names: String,
    /// One of `THEMES` (#25).
    pub theme: String,
    pub opacity: f32,
    pub font_size: u32,
    /// Font size of the transcript pane (px).
    pub transcript_font_size: u32,
    /// Hide the overlay from screen capture, sharing and recording.
    pub stealth: bool,
    /// One-line window (#17).
    pub compact_mode: bool,
    /// No tray icon while stealth is on: a shared screen shows the taskbar (#70).
    pub hide_tray_in_stealth: bool,
    /// Optional HTTP proxy for every connection (`http://host:port` or
    /// `http://user@host:port`); empty = system default. Its password is in the
    /// credential store (#28).
    pub proxy: String,
    /// How much goes into the local log: one of `logs::LOG_LEVELS` (#39).
    pub log_level: String,
    pub hotkeys: Hotkeys,
    /// The first-run setup wizard was finished (F9.15). Older files lack it,
    /// so it defaults to false; the wizard opens only when there is no key either.
    pub setup_completed: bool,
    /// Per-action override of "only while listening" (UX §9.2a); missing =
    /// the action's default. `toggleListening` is always registered.
    pub hotkeys_listening_only: std::collections::BTreeMap<HotkeyAction, bool>,
    /// Hotkey scheme of this file (`HOTKEY_SCHEME`); 0 = older than UX §9.2a.
    /// A missing field means an old file (not `Settings::default()`).
    #[serde(default)]
    pub hotkey_scheme: u32,
    /// What the user changed per mode (UX §9.3); keyed by preset id, missing
    /// fields = the mode's default.
    pub mode_overrides: std::collections::BTreeMap<String, ModeOverride>,
}

/// Answer length per mode (#65); the prompt adds a rule for short / long.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnswerLength {
    Short,
    Standard,
    Long,
}

/// One mode's user overrides (UX §9.3). `None` = the mode's default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModeOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer_length: Option<AnswerLength>,
    /// English talk: an English line to say, its meaning in Chinese below (#77).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bilingual: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_answer: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attach_screen: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcript_expanded: Option<bool>,
}

/// Mode defaults (UX §9.3): (auto answer, attach screen, transcript expanded).
pub fn mode_defaults(preset: &str) -> (bool, bool, bool) {
    match preset {
        "meeting" => (false, true, true),
        _ => (true, true, false),
    }
}

impl Settings {
    /// Whether the hotkey for `action` is registered only while listening.
    pub fn hotkey_listening_only(&self, action: HotkeyAction) -> bool {
        if action == HotkeyAction::ToggleListening {
            return false; // otherwise listening could never start from the keyboard
        }
        self.hotkeys_listening_only
            .get(&action)
            .copied()
            .unwrap_or_else(|| action.listening_only_by_default())
    }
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
            auto_answer_second_opinion: false,
            show_sources: false,
            translate: false,
            translate_to: "zh-TW".into(),
            capture_monitor: String::new(),
            wake_word: String::new(),
            user_names: String::new(),
            theme: "dark".into(),
            log_level: "info".into(),
            opacity: 0.85,
            font_size: 13,
            transcript_font_size: 12,
            stealth: true,
            hide_tray_in_stealth: true,
            compact_mode: false,
            proxy: String::new(),
            hotkeys: Hotkeys::default(),
            hotkeys_listening_only: Default::default(),
            hotkey_scheme: HOTKEY_SCHEME,
            mode_overrides: Default::default(),
            setup_completed: false,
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
        // Shorter words come up by chance in normal speech.
        let spoken = self.wake_word.chars().filter(|c| c.is_alphanumeric()).count();
        let min = if self.wake_word.is_ascii() { 4 } else { 3 };
        if !self.wake_word.trim().is_empty() && !(min..=20).contains(&spoken) {
            errors.push("喚醒詞要 3–20 個字（英文至少 4 個字母）".into());
        }
        if self.user_names.chars().count() > 200 {
            errors.push("你的名字最多 200 字".into());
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
        if crate::net::split_password(&self.proxy).is_some() {
            errors.push("Proxy 網址裡不要放密碼，請填在「Proxy 密碼」欄（存進 Windows 認證管理員）".into());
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
        if !crate::logs::LOG_LEVELS.contains(&self.log_level.as_str()) {
            errors.push(format!("不支援的日誌等級：{}", self.log_level));
        }
        if !THEMES.contains(&self.theme.as_str()) {
            errors.push(format!("不支援的主題：{}", self.theme));
        }
        if !TRANSLATE_LANGUAGES.contains(&self.translate_to.as_str()) {
            errors.push(format!("不支援的翻譯語言：{}", self.translate_to));
        }
        let mut seen: Vec<(String, HotkeyAction)> = Vec::new();
        for (action, combo) in self.hotkeys.entries() {
            if combo.trim().is_empty() {
                errors.push(format!("「{}」的快捷鍵不可為空", action.label()));
                continue;
            }
            let norm = normalize_hotkey(combo);
            if let Some((_, other)) = seen.iter().find(|(n, _)| *n == norm) {
                errors.push(format!(
                    "快捷鍵 {combo} 同時用在「{}」與「{}」",
                    other.label(),
                    action.label()
                ));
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
    /// Some hotkeys moved to the UX §9.2a scheme: save the file and tell the user once.
    pub hotkeys_migrated: bool,
    /// The file still held the proxy password (before #28): store it in the
    /// credential store, then save `settings`, which no longer has it.
    pub proxy_password: Option<String>,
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
                hotkeys_migrated: false,
                proxy_password: None,
            }
        }
    };
    match parse(&text) {
        Some(loaded) => loaded,
        None => {
            let backup = path.with_extension("json.bak");
            let moved = std::fs::rename(path, &backup).is_ok();
            Loaded {
                settings: Settings::default(),
                backup: moved.then_some(backup),
                hotkeys_migrated: false,
                proxy_password: None,
            }
        }
    }
}

/// Settings from the text of a file of any version, moved to the current one.
/// `None`: not JSON, or a value `validate` refuses.
pub fn parse(text: &str) -> Option<Loaded> {
    let mut hotkeys_migrated = false;
    let mut proxy_password = None;
    let mut s = serde_json::from_str::<Settings>(text).ok()?;
    // The model field used to be free text: a file from before the
    // language check may hold a pair it now refuses. Switch that model
    // to nova-3 (supports every language) instead of discarding the file.
    if deepgram_supports(&s.deepgram_model, &s.stt_language) == Some(false) {
        s.deepgram_model = "nova-3".into();
    }
    if let Some((proxy, password)) = crate::net::split_password(&s.proxy) {
        s.proxy = proxy;
        proxy_password = Some(password);
    }
    if s.hotkey_scheme < 2 {
        hotkeys_migrated |= s.hotkeys.migrate_to_scheme_2();
    }
    if s.hotkey_scheme < 3 {
        hotkeys_migrated |= s.hotkeys.migrate_to_scheme_3();
    }
    s.hotkey_scheme = s.hotkey_scheme.max(HOTKEY_SCHEME);
    s.hotkeys.free_added_defaults(ADDED_ACTIONS);
    // The global auto-answer switch becomes the current mode's value.
    if s.mode_overrides.is_empty() && s.auto_answer != mode_defaults(&s.prompt_preset).0 {
        s.mode_overrides.insert(
            s.prompt_preset.clone(),
            ModeOverride {
                auto_answer: Some(s.auto_answer),
                ..ModeOverride::default()
            },
        );
    }
    s.validate().ok()?;
    Some(Loaded {
        settings: s,
        backup: None,
        hotkeys_migrated,
        proxy_password,
    })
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
        s.hotkeys.assist = "control+shift+alt+h".into();
        let errs = s.validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("同時用在「")), "{errs:?}");
    }

    #[test]
    fn proxy_password_moves_out_of_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut json = serde_json::to_value(Settings::default()).unwrap();
        json["proxy"] = "http://me:s3cret@proxy.local:3128".into();
        std::fs::write(&path, json.to_string()).unwrap();

        let loaded = load(&path);
        assert!(loaded.backup.is_none());
        assert_eq!(loaded.proxy_password.as_deref(), Some("s3cret"));
        assert_eq!(loaded.settings.proxy, "http://me@proxy.local:3128");
        save(&path, &loaded.settings).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("s3cret"), "{text}");
        assert!(load(&path).proxy_password.is_none());

        // And it cannot get back in.
        let bad = Settings {
            proxy: "http://me:s3cret@proxy.local:3128".into(),
            ..Settings::default()
        };
        assert!(save(&path, &bad).is_err());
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
    fn only_known_themes_are_accepted() {
        for (theme, ok) in [
            ("dark", true),
            ("light", true),
            ("contrast", true),
            ("blue", false),
        ] {
            let s = Settings {
                theme: theme.into(),
                ..Settings::default()
            };
            assert_eq!(s.validate().is_ok(), ok, "{theme}");
        }
    }

    #[test]
    fn wake_word_is_off_or_long_enough() {
        for (word, ok) in [
            ("", true),
            ("小幫手", true),
            ("Hey Nova", true),
            ("助理", false),
            ("ok", false),
            ("，。！", false),
            (&"字".repeat(21), false),
        ] {
            let s = Settings {
                wake_word: word.into(),
                ..Settings::default()
            };
            assert_eq!(s.validate().is_ok(), ok, "{word}");
        }
    }

    #[test]
    fn only_known_translation_languages_are_accepted() {
        for lang in TRANSLATE_LANGUAGES {
            let s = Settings {
                translate_to: (*lang).into(),
                ..Settings::default()
            };
            assert!(s.validate().is_ok(), "{lang}");
        }
        let s = Settings {
            translate_to: "xx".into(),
            ..Settings::default()
        };
        assert!(s.validate().is_err());
    }

    #[test]
    fn serializes_camel_case_and_round_trips() {
        let s = Settings::default();
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["sttEngine"], "deepgram");
        assert_eq!(json["whisperModel"], "small");
        assert_eq!(json["hotkeys"]["toggleOverlay"], "Ctrl+Shift+Alt+H");
        assert_eq!(json["hotkeyScheme"], 3);
        assert_eq!(json["autoAnswer"], true);
        assert_eq!(json["autoAnswerDelayMs"], 1200);
        assert_eq!(json["autoAnswerSecondOpinion"], false);
        assert_eq!(json["showSources"], false);
        assert_eq!(json["translate"], false);
        assert_eq!(json["translateTo"], "zh-TW");
        assert_eq!(json["captureMonitor"], "");
        assert_eq!(json["wakeWord"], "");
        assert_eq!(json["theme"], "dark");
        assert_eq!(json["logLevel"], "info");
        assert_eq!(json["userNames"], "");
        assert_eq!(json["fontSize"], 13);
        assert_eq!(json["anthropicWorkspaceId"], "");
        assert_eq!(json["stealth"], true);
        assert_eq!(json["hideTrayInStealth"], true);
        assert_eq!(json["compactMode"], false);
        assert_eq!(json["transcriptFontSize"], 12);
        assert_eq!(json["whisperGpu"], true);
        assert_eq!(json["micGain"], 1.0);
        assert_eq!(json["micSensitivity"], 5);
        assert_eq!(json["systemGain"], 1.0);
        assert_eq!(json["systemSensitivity"], 5);
        assert_eq!(json["promptPreset"], "interview");
        assert_eq!(json["outputDevice"], "");
        assert_eq!(json["hotkeys"]["toggleStealth"], "Ctrl+Shift+Alt+P");
        let back: Settings = serde_json::from_value(json).unwrap();
        assert_eq!(back, s);
    }

    #[test]
    fn missing_fields_use_defaults() {
        let s: Settings = serde_json::from_str(r#"{"opacity":0.5,"hotkeys":{"assist":"Ctrl+J"}}"#).unwrap();
        assert_eq!(s.opacity, 0.5);
        assert_eq!(s.hotkeys.assist, "Ctrl+J");
        assert_eq!(s.hotkeys.toggle_overlay, "Ctrl+Shift+Alt+H");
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

    fn write_old(path: &std::path::Path, edit: impl FnOnce(&mut serde_json::Value)) {
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        let o = old.as_object_mut().unwrap();
        o.remove("hotkeyScheme");
        o.remove("hotkeysListeningOnly");
        o.remove("modeOverrides");
        old["hotkeys"] = serde_json::json!({
            "toggleOverlay": "Ctrl+Backslash",
            "assist": "Ctrl+Shift+Enter",
            "toggleListening": "Ctrl+Shift+L",
            "toggleClickThrough": "Ctrl+Shift+X",
            "clearSession": "Ctrl+Shift+R",
            "moveUp": "Ctrl+Alt+ArrowUp",
            "moveDown": "Ctrl+Alt+ArrowDown",
            "moveLeft": "Ctrl+Alt+ArrowLeft",
            "moveRight": "Ctrl+Alt+ArrowRight",
            "toggleStealth": "Ctrl+Shift+H",
            "restartListening": "Ctrl+Alt+R"
        });
        edit(&mut old);
        std::fs::write(path, old.to_string()).unwrap();
    }

    #[test]
    fn old_default_hotkeys_move_to_the_new_scheme() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_old(&path, |_| {});
        let l = load(&path);
        assert!(
            l.backup.is_none(),
            "must not discard the file (restartListening is unknown now)"
        );
        assert_eq!(l.settings.hotkeys, Hotkeys::default());
        assert_eq!(l.settings.hotkey_scheme, HOTKEY_SCHEME);
        assert!(l.hotkeys_migrated, "the UI tells the user once");
    }

    #[test]
    fn hotkeys_the_user_changed_are_kept_and_clashes_get_a_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_old(&path, |v| {
            v["hotkeys"]["assist"] = "F9".into(); // custom: kept
            v["hotkeys"]["toggleStealth"] = "Ctrl+Shift+Alt+S".into(); // custom, = new summary default
            v["userContext"] = "我的履歷".into();
        });
        let l = load(&path);
        assert!(l.backup.is_none());
        let h = &l.settings.hotkeys;
        assert_eq!(h.assist, "F9");
        assert_eq!(h.toggle_stealth, "Ctrl+Shift+Alt+S");
        assert_eq!(h.summary, "Ctrl+Shift+Alt+F1", "new default moved out of the way");
        assert_eq!(h.toggle_listening, "Ctrl+Shift+Alt+A");
        assert_eq!(l.settings.user_context, "我的履歷");
        l.settings.validate().unwrap();
        // Saved files are on the new scheme and are not migrated again.
        let mut again = l.settings.clone();
        again.hotkeys.toggle_listening = "Ctrl+Shift+L".into();
        save(&path, &again).unwrap();
        let reloaded = load(&path);
        assert_eq!(reloaded.settings.hotkeys.toggle_listening, "Ctrl+Shift+L");
        assert!(!reloaded.hotkeys_migrated);
    }

    #[test]
    fn global_auto_answer_becomes_the_current_modes_override() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_old(&path, |v| {
            v["autoAnswer"] = false.into();
            v["promptPreset"] = "coding".into();
        });
        let s = load(&path).settings;
        assert_eq!(s.mode_overrides["coding"].auto_answer, Some(false));
        assert!(!s.mode_overrides.contains_key("interview"));
    }

    #[test]
    fn listening_only_scope_defaults_and_overrides() {
        let mut s = Settings::default();
        assert!(s.hotkey_listening_only(HotkeyAction::Assist));
        assert!(!s.hotkey_listening_only(HotkeyAction::ToggleOverlay));
        s.hotkeys_listening_only.insert(HotkeyAction::Assist, false);
        s.hotkeys_listening_only
            .insert(HotkeyAction::ToggleListening, true);
        assert!(!s.hotkey_listening_only(HotkeyAction::Assist));
        assert!(
            !s.hotkey_listening_only(HotkeyAction::ToggleListening),
            "always registered"
        );
    }

    #[test]
    fn old_file_without_setup_flag_loads_as_not_completed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        old.as_object_mut().unwrap().remove("setupCompleted");
        old["userContext"] = "我的履歷".into();
        std::fs::write(&path, old.to_string()).unwrap();
        let l = load(&path);
        assert!(l.backup.is_none(), "must not discard the file");
        assert!(!l.settings.setup_completed);
        assert_eq!(l.settings.user_context, "我的履歷");
        // And the flag round-trips once set.
        let done = Settings {
            setup_completed: true,
            ..Settings::default()
        };
        save(&path, &done).unwrap();
        assert!(load(&path).settings.setup_completed);
    }

    #[test]
    fn file_from_before_answer_length_loads_with_new_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        let hk = old["hotkeys"].as_object_mut().unwrap();
        hk.remove("shorter");
        hk.remove("longer");
        // The user had put "clear" on the key that is now "shorter"'s default.
        hk.insert("clearSession".into(), "Ctrl+Shift+Alt+B".into());
        std::fs::write(&path, old.to_string()).unwrap();
        let l = load(&path);
        assert!(l.backup.is_none(), "must not discard the file");
        let h = &l.settings.hotkeys;
        assert_eq!(h.clear_session, "Ctrl+Shift+Alt+B", "the user's key stays");
        assert_eq!(h.shorter, "Ctrl+Shift+Alt+F1", "the new action moves aside");
        assert_eq!(h.longer, "Ctrl+Shift+Alt+E");
        assert!(l.settings.validate().is_ok());
    }

    #[test]
    fn punctuation_defaults_move_to_keys_every_keyboard_has() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let write = |edit: &dyn Fn(&mut serde_json::Value)| {
            let mut old = serde_json::to_value(Settings::default()).unwrap();
            old["hotkeyScheme"] = 2.into();
            old["hotkeys"]["prevAnswer"] = "Ctrl+Shift+Alt+Comma".into();
            old["hotkeys"]["nextAnswer"] = "Ctrl+Shift+Alt+Period".into();
            old["hotkeys"]["shorter"] = "Ctrl+Shift+Alt+Minus".into();
            old["hotkeys"]["longer"] = "Ctrl+Shift+Alt+Equal".into();
            edit(&mut old);
            std::fs::write(&path, old.to_string()).unwrap();
        };
        write(&|_| {});
        let l = load(&path);
        assert_eq!(l.settings.hotkeys, Hotkeys::default());
        assert!(l.hotkeys_migrated, "the UI tells the user once");

        // Keys the user picked stay, and a new default steps aside for them.
        write(&|v| {
            v["hotkeys"]["shorter"] = "Ctrl+Shift+Alt+9".into();
            v["hotkeys"]["assist"] = "Ctrl+Shift+Alt+E".into();
        });
        let l = load(&path);
        assert!(l.backup.is_none(), "must not discard the file");
        let h = &l.settings.hotkeys;
        assert_eq!(h.shorter, "Ctrl+Shift+Alt+9");
        assert_eq!(h.assist, "Ctrl+Shift+Alt+E");
        assert_eq!(h.prev_answer, "Ctrl+Shift+Alt+F1");
        assert_eq!(h.next_answer, "Ctrl+Shift+Alt+0");
        assert_eq!(h.longer, "Ctrl+Shift+Alt+F2");
        l.settings.validate().unwrap();

        // Choosing the old key again later is respected.
        let mut again = l.settings.clone();
        again.hotkeys.prev_answer = "Ctrl+Shift+Alt+Comma".into();
        save(&path, &again).unwrap();
        let l = load(&path);
        assert_eq!(l.settings.hotkeys.prev_answer, "Ctrl+Shift+Alt+Comma");
        assert!(!l.hotkeys_migrated);
    }

    #[test]
    fn default_hotkeys_use_no_layout_dependent_key() {
        for (action, combo) in Hotkeys::default().entries() {
            let key = combo.rsplit('+').next().unwrap();
            let ok = (key.len() == 1 && key.chars().all(|c| c.is_ascii_alphanumeric()))
                || ["Enter", "Backspace", "PageUp", "PageDown"].contains(&key)
                || key.starts_with("Arrow");
            assert!(ok, "{action:?}: {combo}");
        }
    }

    #[test]
    fn answer_length_round_trips_per_mode() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_old(&path, |v| {
            v["modeOverrides"] =
                serde_json::json!({ "coding": { "answerLength": "short", "bilingual": true } });
        });
        let s = load(&path).settings;
        assert_eq!(
            s.mode_overrides["coding"].answer_length,
            Some(AnswerLength::Short)
        );
        assert_eq!(s.mode_overrides["coding"].bilingual, Some(true));
        save(&path, &s).unwrap();
        assert_eq!(load(&path).settings, s);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(r#""answerLength": "short""#) || text.contains(r#""answerLength":"short""#));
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
