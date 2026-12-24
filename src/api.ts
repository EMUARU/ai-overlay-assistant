import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  DeviceList,
  ExtractedDoc,
  KnowledgeDoc,
  OwnAnswer,
  ModelStatus,
  MonitorOption,
  Screenshot,
  SecretName,
  SecretStatus,
  Settings,
  Snippet,
  UiState,
  WhisperModel,
} from "./types";

/** Everything the UI needs from the Rust side. Tests pass a fake. */
export interface Backend {
  getSettings(): Promise<Settings>;
  /** Resolves with a warning when some hotkeys are held by another program (the rest work). */
  saveSettings(settings: Settings): Promise<string | null | void>;
  secretStatus(): Promise<SecretStatus>;
  setSecret(name: SecretName, value: string): Promise<SecretStatus>;
  getAnthropicKey(): Promise<string | null>;
  captureScreen(): Promise<Screenshot>;
  /** Monitors to choose from in Settings (#24). */
  monitors(): Promise<MonitorOption[]>;
  audioDevices(): Promise<DeviceList>;
  /** `micOnly`: only the microphone, also when the settings leave it off (mock interview, #19). */
  /** `fresh`: recognition got stuck, so load a new engine instead of the cached one. */
  startListening(micOnly?: boolean, fresh?: boolean): Promise<void>;
  stopListening(): Promise<void>;
  /** Setup wizard: level meters for these devices without speech recognition (null input = no mic). */
  startLevelTest(outputDevice: string, inputDevice: string | null): Promise<void>;
  stopLevelTest(): Promise<void>;
  /** The GPU local Whisper would use; null without one (or in a CPU-only build). */
  detectGpu(): Promise<string | null>;
  /** Text of a resume / job description, parsed locally; rejects with a Chinese message. */
  extractDocument(extension: string, bytes: Uint8Array): Promise<ExtractedDoc>;
  /** Files of the personal knowledge base, by name (#51). */
  knowledgeList(): Promise<KnowledgeDoc[]>;
  /** Read, split and store a file on this computer; the same name again replaces it. */
  knowledgeAdd(fileName: string, bytes: Uint8Array): Promise<KnowledgeDoc>;
  knowledgeRemove(id: string): Promise<void>;
  /** The few passages that fit a question, picked locally; empty when none does (#52). */
  knowledgeSearch(question: string): Promise<Snippet[]>;
  /** The user's own answers (#114), newest first. */
  answersList(): Promise<OwnAnswer[]>;
  /** Add an answer, or change the one with the id `edited`; `replaced`: the same question had another one. */
  answersSave(edited: string | null, question: string, answer: string): Promise<{ id: string; replaced: boolean }>;
  answersRemove(id: string): Promise<void>;
  /** Own answers to questions of the same kind, best first. */
  answersSearch(question: string): Promise<OwnAnswer[]>;
  /** Turn all global hotkeys off while a hotkey field is being recorded. */
  setHotkeysSuspended(suspended: boolean): Promise<void>;
  uiState(): Promise<UiState>;
  setClickThrough(enabled: boolean): Promise<void>;
  whisperModels(): Promise<ModelStatus[]>;
  downloadModel(model: WhisperModel): Promise<void>;
  cancelDownload(): Promise<void>;
  hideOverlay(): Promise<void>;
  /** Window height in CSS pixels for compact mode; null = the full window again (#17). */
  setCompact(height: number | null): Promise<void>;
  /** Maximize or restore; resolves with the new maximized state. */
  toggleMaximize(): Promise<boolean>;
  quitApp(): Promise<void>;
  /** Start resizing the window from its bottom-right corner (the ◢ grip). */
  startResize(): Promise<void>;
  /** Default size, top-left of the primary monitor. */
  resetWindow(): Promise<void>;
  appVersion(): Promise<string>;
  /** Questions to practise again (#79), encrypted; see practiceList.ts. */
  practiceLoad(): Promise<string | null>;
  /** Empty = delete the file. */
  practiceSave(content: string): Promise<void>;
  /** Crash recovery (#75): what the last run left; see recovery.ts. */
  recoveryLoad(): Promise<{ meeting: string | null; damaged: boolean }>;
  /** Replace the saved meeting; empty deletes it. */
  recoverySave(content: string): Promise<void>;
  recoveryDecided(): Promise<void>;
  /** One line for the local log (#39); see errorLog.ts for what may be in it. */
  logError(message: string): Promise<void>;
  /** Zip of log, settings and devices in the Downloads folder; resolves with its path. */
  exportDiagnostics(stamp: string, latency: string): Promise<string>;
  frontendReady(): Promise<void>;
  on<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

export const tauriBackend: Backend = {
  getSettings: () => invoke("get_settings"),
  saveSettings: (settings) => invoke("save_settings", { settings }),
  secretStatus: () => invoke("secret_status"),
  setSecret: (name, value) => invoke("set_secret", { name, value }),
  getAnthropicKey: () => invoke("get_anthropic_key"),
  captureScreen: () => invoke("capture_screen"),
  monitors: () => invoke("monitors"),
  audioDevices: () => invoke("audio_devices"),
  startListening: (micOnly = false, fresh = false) => invoke("start_listening", { micOnly, fresh }),
  stopListening: () => invoke("stop_listening"),
  startLevelTest: (outputDevice, inputDevice) => invoke("start_level_test", { outputDevice, inputDevice }),
  stopLevelTest: () => invoke("stop_level_test"),
  detectGpu: () => invoke("detect_gpu"),
  extractDocument: (extension, bytes) =>
    invoke("extract_document", bytes, { headers: { "x-file-ext": extension } }),
  knowledgeList: () => invoke("knowledge_list"),
  // Headers are ASCII only.
  knowledgeAdd: (fileName, bytes) => invoke("knowledge_add", bytes, { headers: { "x-file-name": encodeURIComponent(fileName) } }),
  knowledgeRemove: (id) => invoke("knowledge_remove", { id }),
  knowledgeSearch: (question) => invoke("knowledge_search", { question }),
  answersList: () => invoke("answers_list"),
  answersSave: (edited, question, answer) => invoke("answers_save", { edited, question, answer }),
  answersRemove: (id) => invoke("answers_remove", { id }),
  answersSearch: (question) => invoke("answers_search", { question }),
  setHotkeysSuspended: (suspended) => invoke("set_hotkeys_suspended", { suspended }),
  uiState: () => invoke("ui_state"),
  setClickThrough: (enabled) => invoke("set_click_through", { enabled }),
  whisperModels: () => invoke("whisper_models"),
  downloadModel: (model) => invoke("download_model", { model }),
  cancelDownload: () => invoke("cancel_download"),
  hideOverlay: () => invoke("hide_overlay"),
  setCompact: (height) => invoke("set_compact", { height }),
  toggleMaximize: () => invoke("toggle_maximize"),
  quitApp: () => invoke("quit_app"),
  startResize: () => getCurrentWindow().startResizeDragging("SouthEast"),
  resetWindow: () => invoke("reset_window"),
  appVersion: () => getVersion(),
  practiceLoad: () => invoke("practice_load"),
  practiceSave: (content) => invoke("practice_save", { content }),
  recoveryLoad: () => invoke("recovery_load"),
  recoverySave: (content) => invoke("recovery_save", { content }),
  recoveryDecided: () => invoke("recovery_decided"),
  logError: (message) => invoke("log_frontend_error", { message }),
  exportDiagnostics: (stamp, latency) => invoke("export_diagnostics", { stamp, latency }),
  frontendReady: () => invoke("frontend_ready"),
  on: (event, handler) => listen(event, (e) => handler(e.payload as never)),
};
