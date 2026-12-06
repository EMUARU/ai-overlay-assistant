// Mirrors of the Rust types sent over IPC (serde camelCase).

export type SttEngine = "deepgram" | "whisper";
export type WhisperModel = "base" | "small" | "large-v3-turbo-q5";
export type Speaker = "them" | "me";

export type HotkeyAction =
  | "toggleOverlay"
  | "assist"
  | "toggleListening"
  | "toggleClickThrough"
  | "clearSession"
  | "moveUp"
  | "moveDown"
  | "moveLeft"
  | "moveRight"
  | "toggleStealth"
  | "restartListening";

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
  opacity: number;
  fontSize: number;
  transcriptFontSize: number;
  /** Hidden from screen capture / sharing / recording. */
  stealth: boolean;
  proxy: string;
  hotkeys: Hotkeys;
}

export type PromptPreset = "interview" | "coding" | "sales" | "meeting" | "custom";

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
}

export interface SttStatusPayload {
  speaker: Speaker;
  state: "connected" | "reconnecting" | "error" | "fatal" | "stopped";
  message: string;
}

export interface Screenshot {
  mediaType: "image/jpeg";
  data: string;
  width: number;
  height: number;
}

export type SecretSource = "stored" | "env" | "missing";
export interface SecretStatus {
  anthropic: SecretSource;
  deepgram: SecretSource;
}

export interface UiState {
  listening: boolean;
  clickThrough: boolean;
  settingsBackup: string | null;
  /** Hotkeys another program already holds (skipped; the others work). */
  hotkeyWarning?: string | null;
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

export type Mode = "assist" | "screen" | "summary" | "followup" | "ask";
