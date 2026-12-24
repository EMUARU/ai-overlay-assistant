// Mirrors of the Rust types sent over IPC (serde camelCase).

export type SttEngine = "deepgram" | "whisper";
export type WhisperModel = "base" | "small" | "large-v3-turbo-q5";
export type Speaker = "them" | "me";

export type HotkeyAction =
  | "assist"
  | "summary"
  | "followup"
  | "scrollUp"
  | "scrollDown"
  | "prevAnswer"
  | "nextAnswer"
  | "toggleTranscript"
  | "toggleCompact"
  | "toggleClickThrough"
  | "clearSession"
  | "moveUp"
  | "moveDown"
  | "moveLeft"
  | "moveRight"
  | "toggleListening"
  | "toggleOverlay"
  | "toggleStealth"
  | "shorter"
  | "longer";

export type Hotkeys = Record<HotkeyAction, string>;

export interface Settings {
  sttEngine: SttEngine;
  sttLanguage: string;
  deepgramModel: string;
  whisperModel: WhisperModel;
  whisperGpu: boolean;
  captureMic: boolean;
  /** Playback device captured as "them" (loopback); empty = Windows default. */
  outputDevice: string;
  /** Microphone device; empty = Windows default. */
  inputDevice: string;
  /** Microphone gain (×, 0.5–8), applied before speech detection and STT. */
  micGain: number;
  /** Microphone speech-detection sensitivity, 1 (loud only) – 10 (whispers). */
  micSensitivity: number;
  /** System-audio gain (×, 0.5–4). */
  systemGain: number;
  /** System-audio speech-detection sensitivity, 1–10. */
  systemSensitivity: number;
  llmModel: string;
  llmEffort: "low" | "medium" | "high";
  /** Console workspace ID for organization-scoped keys; empty = none. */
  anthropicWorkspaceId: string;
  transcriptContextChars: number;
  promptPreset: PromptPreset;
  customPrompt: string;
  userContext: string;
  answerLanguage: string;
  autoAnswer: boolean;
  autoAnswerDelayMs: number;
  /** Ask a small model when the rules are unsure about a question (#69). */
  autoAnswerSecondOpinion: boolean;
  /** List the knowledge base passages an answer used below it (#53). */
  showSources: boolean;
  /** Translate the other side's finished lines (#20). */
  translate: boolean;
  /** Language to translate into, a key of `TRANSLATE_LANGUAGES` in translate.ts. */
  translateTo: string;
  /** Monitor to screenshot; empty = the one the overlay is on (#24). */
  captureMonitor: string;
  /** Said into the microphone, it asks for an answer; empty = off (#26). */
  wakeWord: string;
  /** What others call the user, separated by 、 or commas (#66). */
  userNames: string;
  /** Colours of the window (#25). */
  theme: Theme;
  /** How much goes into the local log (#39). */
  logLevel: "off" | "error" | "info" | "debug";
  opacity: number;
  fontSize: number;
  transcriptFontSize: number;
  /** Hidden from screen capture / sharing / recording. */
  stealth: boolean;
  /** One-line window (#17). */
  compactMode: boolean;
  /** No tray icon while stealth is on (#70). */
  hideTrayInStealth: boolean;
  proxy: string;
  hotkeys: Hotkeys;
  /** The first-run setup wizard was finished (F9.15). */
  setupCompleted: boolean;
  /** Per-action "only while listening" override; missing = the action's default (UX §9.2a). */
  hotkeysListeningOnly: Partial<Record<HotkeyAction, boolean>>;
  /** Hotkey scheme of the file (2 = UX §9.2a). */
  hotkeyScheme: number;
  /** What the user changed per mode (UX §9.3); keyed by preset id. */
  modeOverrides: Partial<Record<PromptPreset, ModeOverride>>;
}

/** Answer length per mode (#65): standard = the format as written. */
export type AnswerLength = "short" | "standard" | "long";

export interface ModeOverride {
  answerLength?: AnswerLength;
  bilingual?: boolean;
  autoAnswer?: boolean;
  attachScreen?: boolean;
  transcriptExpanded?: boolean;
}

export const PROMPT_PRESETS = ["interview", "coding", "sales", "meeting", "custom"] as const;
export type PromptPreset = (typeof PROMPT_PRESETS)[number];

export interface AudioLevelPayload {
  speaker: Speaker;
  /** RMS level, 0..1. */
  level: number;
  /** Speech-detection threshold in use (local Whisper; rises with background noise); 0 = none. */
  threshold: number;
}

export interface DeviceList {
  outputs: string[];
  inputs: string[];
  defaultOutput: string | null;
  defaultInput: string | null;
}

export interface TranscriptPayload {
  speaker: Speaker;
  text: string;
  isFinal: boolean;
  start: number;
  duration: number;
  /** Finals: milliseconds from the end of the speech to the text arriving (#36). */
  latencyMs?: number;
  /** Local Whisper: milliseconds spent decoding (real-time factor, #36). */
  decodeMs?: number;
  /** Said in a mock interview (#19); also the last words, which arrive after it has ended. */
  practice?: boolean;
}

export interface SttStatusPayload {
  speaker: Speaker;
  state: "connected" | "reconnecting" | "error" | "fatal" | "stopped";
  message: string;
}

export type Theme = "dark" | "light" | "contrast";

/** A monitor in the list of Settings (#24). */
export interface MonitorOption {
  id: string;
  label: string;
}

export interface Screenshot {
  mediaType: "image/jpeg";
  data: string;
  width: number;
  height: number;
}

export type SecretSource = "stored" | "env" | "missing";
export type SecretName = "anthropic" | "deepgram" | "proxy";
export interface SecretStatus {
  anthropic: SecretSource;
  deepgram: SecretSource;
  /** Password of the HTTP proxy (#28). */
  proxy: SecretSource;
}

/** Text pulled out of a picked resume / job description (overlay_core::document). */
export interface ExtractedDoc {
  text: string;
  pages: number | null;
  truncated: boolean;
}

export interface UiState {
  listening: boolean;
  clickThrough: boolean;
  settingsBackup: string | null;
  /** Hotkeys moved to the Ctrl+Shift+Alt scheme at this start (tell the user once). */
  hotkeysMigrated?: boolean;
  /** Hotkeys another program already holds (skipped; the others work). */
  hotkeyWarning?: string | null;
  /** The proxy password of an older settings file could not be stored (#28). */
  proxyPasswordUnsaved?: boolean;
}

export interface ModelStatus {
  id: WhisperModel;
  file: string;
  size: number;
  sha256: string;
  label: string;
  installed: boolean;
}

export interface DownloadProgress {
  model: WhisperModel;
  done: number;
  total: number | null;
}

export type Mode = "assist" | "summary" | "followup" | "ask" | "report";

/** A file in the personal knowledge base (#51). */
export interface KnowledgeDoc {
  id: string;
  name: string;
  /** Bytes of the original file. */
  size: number;
  passages: number;
  truncated: boolean;
}

/** A passage of the knowledge base picked for a question (#52). */
export interface Snippet {
  /** File name. */
  name: string;
  /** Markdown headings it stands under; may be empty. */
  heading: string;
  /** Position in the file, counted from 1. */
  passage: number;
  text: string;
}

/** One of the user's own answers (#114, overlay-core answer_bank.rs). */
export interface OwnAnswer {
  id: string;
  question: string;
  answer: string;
}
