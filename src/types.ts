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
  | "moveRight";

export type Hotkeys = Record<HotkeyAction, string>;

export interface Settings {
  sttEngine: SttEngine;
  sttLanguage: string;
  deepgramModel: string;
  whisperModel: WhisperModel;
  captureMic: boolean;
  llmModel: string;
  llmEffort: "low" | "medium" | "high";
  /** Console workspace ID for organization-scoped keys; empty = none. */
  anthropicWorkspaceId: string;
  transcriptContextChars: number;
  userContext: string;
  answerLanguage: string;
  autoAnswer: boolean;
  autoAnswerDelayMs: number;
  opacity: number;
  fontSize: number;
  proxy: string;
  hotkeys: Hotkeys;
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
