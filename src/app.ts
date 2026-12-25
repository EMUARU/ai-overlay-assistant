import type { Backend } from "./api";
import { parseNames } from "./addressee";
import { AutoAnswerer } from "./autoAnswer";
import { compactView } from "./compact";
import { IMPORT_LABEL, importExtension, type ImportKind, MAX_CONTEXT_CHARS, MAX_FILE_BYTES, mergeImported } from "./contextImport";
import { CUSTOM_MODEL, DEEPGRAM_MODELS, compatibilityWarning, modelChoice } from "./deepgram";
import { addedLines, decideLayout, diffLineKind, type Layout, SECTION_LABEL, splitSections } from "./codingLayout";
import { checkHotkeys, DEFAULT_HOTKEYS, displayHotkey, HOTKEY_LABELS, hotkeyKey, listeningOnly } from "./hotkeys";
import { PRICE_DATE, type UsageTotals } from "./usage";
import { diagnosticsJson, fileStamp, LatencyTracker, SEGMENT_LABEL, SEGMENTS } from "./latency";
import { Assistant } from "./llm";
import { SetupWizard, shouldAutoOpen } from "./wizard";
import { renderMarkdown } from "./markdown";
import { Glossary } from "./glossary";
import { AnswerBankPanel, reportAnswers, ReportButtons, type SaveAnswer } from "./answerBank";
import { PracticeList } from "./practiceList";
import { KnowledgePanel } from "./knowledge";
import { MockInterview, type PracticeTurn } from "./mockInterview";
import { REPORT_TRANSCRIPT_CHARS, reportInput } from "./report";
import { modeState, overridePatch, switchModePatch } from "./modes";
import { MODE_LABEL, PRESETS, type RewriteTarget, rewriteRequest } from "./prompt";
import { cited, reportSources, sourceLabel, splitSources } from "./sources";
import { llmLabel, summarize } from "./status";
import { Recovery, type SavedMeeting } from "./recovery";
import { StallWatch } from "./stall";
import { SPEAKER_LABEL, TranscriptStore } from "./transcript";
import { Translator } from "./translate";
import { WakeWord } from "./wakeWord";
import {
  DEFAULT_SENSITIVITY,
  gainOf,
  levelToPct,
  MAX_GAIN,
  sensitivityOf,
  sensitivityToMinRms,
  tuningPatch,
} from "./tuning";
import type {
  AnswerLength,
  AudioLevelPayload,
  DeviceList,
  DownloadProgress,
  HotkeyAction,
  Mode,
  ModelStatus,
  MonitorOption,
  OwnAnswer,
  Snippet,
  PromptPreset,
  Screenshot,
  SecretName,
  SecretSource,
  Settings,
  SttStatusPayload,
  TranscriptPayload,
  Speaker,
} from "./types";

export { DEFAULT_HOTKEYS, HOTKEY_LABELS } from "./hotkeys";

/** A button on the banner (e.g. a one-click fix). */
interface BannerAction {
  label: string;
  run: () => Promise<void> | void;
}

/** Start of the backend's slow-transcription warning (overlay-core whisper::SLOW_PREFIX). */
export const SLOW_PREFIX = "語音辨識太慢：";

/** Read when listening starts, so a change waits for the next start. */
const SESSION_KEYS = [
  "sttEngine",
  "sttLanguage",
  "deepgramModel",
  "whisperModel",
  "whisperGpu",
  "captureMic",
  "outputDevice",
  "inputDevice",
] as const satisfies readonly (keyof Settings)[];

/** Form fields that apply at once; the others wait for 儲存. */
const IMMEDIATE = new Set(["promptPreset", "answerLength", "bilingual", "attachScreen", "autoAnswer", "stealth", "theme"]);

/** Settings whose form field shows the value as it is. */
const TEXT_FIELDS = [
  "sttEngine",
  "sttLanguage",
  "whisperModel",
  "llmModel",
  "llmEffort",
  "answerLanguage",
  "translateTo",
  "wakeWord",
  "theme",
  "logLevel",
  "userNames",
  "userContext",
  "proxy",
  "anthropicWorkspaceId",
  "promptPreset",
  "customPrompt",
  "transcriptContextChars",
  "autoAnswerDelayMs",
  "opacity",
  "fontSize",
  "transcriptFontSize",
  "micGain",
  "micSensitivity",
  "systemGain",
  "systemSensitivity",
] as const satisfies readonly (keyof Settings)[];
const CHECK_FIELDS = [
  "captureMic",
  "whisperGpu",
  "stealth",
  "hideTrayInStealth",
  "autoAnswer",
  "autoAnswerSecondOpinion",
  "showSources",
  "translate",
] as const satisfies readonly (keyof Settings)[];

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS"]);

/**
 * Turn a key press into an accelerator string ("Ctrl+Shift+H"), or null when
 * it should not be recorded (no Ctrl/Alt/Win held, or only a modifier).
 * Function keys alone are allowed.
 */
export function acceleratorFromEvent(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> & { keyCode?: number }): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const key = hotkeyKey(e);
  if (!key) return null;
  const isFn = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !isFn) return null;
  const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Super"].filter(Boolean);
  return [...mods, key].join("+");
}

const STT_STATE_LABEL: Record<SttStatusPayload["state"], string> = {
  connected: "已連線",
  reconnecting: "重新連線中",
  error: "有問題",
  fatal: "已停止",
  stopped: "已停止",
};

const SOURCE_LABEL: Record<SecretSource, string> = {
  stored: "（已設定）",
  env: "（使用環境變數）",
  missing: "（未設定）",
};

function $<T extends HTMLElement>(doc: Document, sel: string): T {
  const el = doc.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
}

export interface AppDeps {
  backend: Backend;
  assistant?: Assistant;
  /** Defers a render to the next frame; tests run it synchronously. */
  schedule?: (fn: () => void) => void;
  /** Builds the auto-answer timer; tests inject fake timers. */
  autoAnswerer?: (onTrigger: (q: string, merged: boolean) => void) => AutoAnswerer;
  copyText?: (text: string) => Promise<void>;
  /** Monotonic clock for latency measurement (#36); tests inject a fake. */
  now?: () => number;
}

interface LogEntry {
  time: Date;
  label: string;
  answer: string;
  /** The screenshot sent with this answer, so the user can see what the AI saw. */
  screenshot: Screenshot | null;
  /** Shown with the technical-interview layout when it has the headings. */
  coding: boolean;
  /** Knowledge base passages sent with this answer (#52), and those it used (#53). */
  knowledge: readonly Snippet[];
  sources: readonly Snippet[];
}

/** Transcript sent with a second opinion: the last few lines (#69). */
const SECOND_OPINION_CHARS = 600;

/** Compact window: `#panel` margins (styles.css) and the least height, in CSS pixels. */
const COMPACT_MARGIN = 12;
const COMPACT_MIN = 44;

/** One interviewer, one candidate: a name in a question is most likely the user's. */
function isOneOnOne(s: Settings): boolean {
  return s.promptPreset === "interview" || s.promptPreset === "coding";
}

/** Short name of a saved monitor id, `\\\\.\\DISPLAY2|DELL U2720Q|<path>` (monitors.rs). */
export function monitorName(id: string): string {
  const [device, model] = id.split("|");
  const number = /\d+$/.exec(device)?.[0] ?? "";
  return `螢幕 ${number}${model ? `：${model}` : ""}`;
}

/** The part of the id that identifies the monitor: the rest changes when Windows renumbers. */
const monitorPath = (id: string) => (id.split("|")[2] ?? "").toLowerCase();

/** Names of the settings that differ. */
function changedKeys(a: Settings, b: Settings): Set<string> {
  return new Set((Object.keys(b) as (keyof Settings)[]).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])));
}

export class App {
  readonly store = new TranscriptStore();
  readonly assistant: Assistant;
  settings!: Settings;
  listening = false;
  clickThrough = false;
  private sttState: Partial<Record<string, SttStatusPayload>> = {};
  private answerText = "";
  private renderPending = false;
  private readonly schedule: (fn: () => void) => void;
  private readonly backend: Backend;
  readonly auto: AutoAnswerer;
  private currentAuto = false;
  /** Bumped by every run (and by stop/clear) so a superseded run stops touching the UI. */
  private runGen = 0;
  /** True from the start of a run (including its screenshot) until it finishes. */
  private running = false;
  private readonly log: LogEntry[] = [];
  /** Index into `log` when browsing past answers; null = showing the latest. */
  private viewIndex: number | null = null;
  private devices: DeviceList | null = null;
  private readonly copyText: (text: string) => Promise<void>;
  /** Layout of the answer being shown (UX §9.2c); decided once per answer. */
  private answerLayout: Layout | null = null;
  /** The answer being shown is complete (not streaming). */
  private answerComplete = true;
  /** The answer being shown may use the technical-interview layout. */
  private answerCoding = false;
  readonly wizard: SetupWizard;
  private readonly translator: Translator;
  private readonly wake = new WakeWord();
  readonly knowledge: KnowledgePanel;
  private readonly bank: AnswerBankPanel;
  private readonly reportButtons: ReportButtons;
  readonly mock: MockInterview;
  private readonly practice: PracticeList;
  private readonly recovery: Recovery;
  /** End-to-end latency of answers (#36, settings → 診斷). */
  readonly latency: LatencyTracker;
  /** The answer whose first on-screen text is still to be timed. */
  private latencyRun: number | null = null;
  /** Where local Whisper last ran ("GPU：…" / "CPU…"), for the diagnostics export. */
  private sttBackend = "";

  constructor(
    private readonly doc: Document,
    deps: AppDeps,
  ) {
    this.backend = deps.backend;
    this.assistant = deps.assistant ?? new Assistant({ getApiKey: () => this.backend.getAnthropicKey() });
    this.schedule = deps.schedule ?? ((fn) => requestAnimationFrame(fn));
    const onTrigger = (q: string, merged: boolean) => this.onAutoTrigger(q, merged);
    this.auto = deps.autoAnswerer?.(onTrigger) ?? new AutoAnswerer({ delayMs: 1200, onTrigger });
    this.copyText = deps.copyText ?? ((t) => navigator.clipboard.writeText(t));
    this.latency = new LatencyTracker(deps.now);
    this.knowledge = new KnowledgePanel(doc, this.backend);
    this.bank = new AnswerBankPanel(doc, this.backend);
    const saveAnswer: SaveAnswer = async (question, answer) => {
      try {
        const { replaced } = await this.backend.answersSave(null, question, answer);
        return { ok: true, text: replaced ? "已存入，取代原本的答案" : "已存入答案庫" };
      } catch (e) {
        return { ok: false, text: `沒有存入答案庫：${e instanceof Error ? e.message : String(e)}` };
      }
    };
    this.reportButtons = new ReportButtons(async (question, answer) => {
      const result = await saveAnswer(question, answer);
      if (!result.ok) this.showBanner(result.text, "error");
      return result;
    });
    this.practice = new PracticeList(this.backend, (msg) => this.showBanner(`沒辦法記下要再練的題目：${msg}`, "error"));
    this.mock = new MockInterview(doc, {
      settings: () => this.settings,
      ask: (system, content, sink) => this.assistant.askOnce(system, content, this.settings, sink),
      abort: () => this.assistant.abort(),
      startListening: () => this.startMicOnly(),
      stopListening: () => this.backend.stopListening().catch((e) => this.showBanner(String(e), "error")),
      isListening: () => this.listening,
      saveAnswer,
      weakQuestions: () => this.practice.of(this.settings.promptPreset),
      mastered: (question) => void this.practice.remove(question),
      closed: (turns) => {
        this.applyAppearance(this.settings);
        this.renderStatus();
        if (turns.length) void this.practiceReport(turns);
      },
    });
    new Glossary(doc, (input) => this.assistant.explain(input, this.settings));
    this.translator = new Translator({
      line: (id) => this.store.get(id),
      before: (id) => this.store.finalBefore(id),
      translate: (input, signal) => this.assistant.translate(input, this.settings, signal),
      changed: () => this.renderTranscript(),
      failed: (msg) => this.showBanner(`翻譯失敗，原文照常顯示：${msg}`, "error"),
    });
    this.recovery = new Recovery({
      backend: this.backend,
      current: () => ({
        lines: this.store.snapshot().map(({ speaker, text, translation }) => ({ speaker, text, translation })),
        answers: this.log.map(({ screenshot: _, time, knowledge, sources, ...e }) => ({
          ...e,
          time: time.toISOString(),
          knowledge: [...knowledge],
          sources: [...sources],
        })),
        memory: this.assistant.snapshot(),
      }),
      failed: (msg) => this.showBanner(`這場會議沒辦法暫存，萬一當機就不能接續：${msg}`, "error"),
    });
    this.wizard = new SetupWizard(doc, {
      backend: this.backend,
      settings: () => this.settings,
      save: (patch) => this.changeSetting(patch),
      testKey: (key) => this.assistant.testKey(this.settings, key),
      startListening: async () => {
        try {
          if (this.settings.sttEngine === "whisper") this.showLoadingBanner();
          await this.backend.startListening();
          return true;
        } catch (e) {
          this.showBanner(String(e), "error");
          return false;
        }
      },
      stopListening: async () => {
        try {
          await this.backend.stopListening();
        } catch (e) {
          this.showBanner(String(e), "error");
        }
      },
      isListening: () => this.listening,
      notify: (text) => this.showBanner(text, "info"),
      closed: (completed) => {
        // Errors from the wizard's device test are not about a session.
        if (!this.listening && !this.starting) this.sttState = {};
        if (completed) this.showBanner("設定完成！按 🎙 就可以開始聆聽。", "info");
        this.renderStatus();
      },
    });
  }

  private el<T extends HTMLElement>(sel: string): T {
    return $<T>(this.doc, sel);
  }

  async init(): Promise<void> {
    const b = this.backend;
    this.settings = await b.getSettings();
    // The ⚡ switch shows the current mode's value (UX §9.3).
    this.settings.autoAnswer = modeState(this.settings).autoAnswer;
    const ui = await b.uiState();
    this.listening = ui.listening;
    this.clickThrough = ui.clickThrough;
    if (this.listening) this.session = this.settings;
    this.applyAppearance(this.settings);
    this.applyAuto(this.settings);
    this.applyTranslation(this.settings);
    this.fillPresetOptions(this.el<HTMLSelectElement>("#preset"));
    this.fillPresetOptions(this.el<HTMLSelectElement>("#settings-preset"));
    this.el<HTMLSelectElement>("#preset").value = this.settings.promptPreset;
    this.renderTranscript();
    this.renderAnswerPlaceholder();
    this.renderStatus();
    this.bindDom();

    await Promise.all([
      b.on<TranscriptPayload>("transcript", (heard) => {
        // A practice is not a meeting: its words stay out of the transcript,
        // also the last ones, which arrive after it has ended (#19).
        if (heard.practice) {
          this.heardTranscript(heard);
          if (this.loadingBanner) this.hideBanner();
          this.mock.onTranscript(heard);
          return;
        }
        const { payload: p, called } = this.wake.hear(heard);
        this.store.apply(p);
        if (p.isFinal && p.speaker === "them" && p.text.trim() && !this.wizard.isOpen) {
          this.translator.add(this.store.lastFinalLine("them")!.id);
        }
        if (p.isFinal) this.latency.onFinal(p);
        this.heardTranscript(p);
        this.renderTranscript();
        // Speech is coming through, so the model has finished loading.
        if (this.loadingBanner) this.hideBanner();
        // The wizard's trial only checks the transcript: no automatic answers.
        if (this.listening && !this.wizard.isOpen && !this.mock.isOpen) {
          if (p.speaker === "them") void this.assistant.warm(this.settings);
          this.auto.onTranscript(p);
          if (called) this.onHotkey("assist");
        }
        this.wizard.onTranscript(p);
      }),
      b.on<SttStatusPayload>("stt-status", (p) => this.onSttStatus(p)),
      // Sent before the backend loads the model, so the wait is visible.
      b.on<null>("listening-starting", () => {
        this.starting = true;
        this.session = this.settings;
        this.listenStartedAt = Date.now();
        void this.assistant.warm(this.settings);
        this.sttState = {};
        if (this.settings.sttEngine === "whisper" && !this.loadingBanner) this.showLoadingBanner();
        this.renderStatus();
      }),
      b.on<boolean>("listening", (on) => {
        if (on && !this.listening && !this.starting) this.listenStartedAt = Date.now();
        this.starting = false;
        // The backend reports listening only after the model has loaded.
        if (on && this.loadingBanner) this.hideBanner();
        this.listening = on;
        this.session = on ? (this.session ?? this.settings) : null;
        this.assistant.usage.onListening(on);
        if (on) this.assistant.dropReports();
        this.resetHealth();
        if (!on) {
          this.liveThreshold = {};
          if (this.loadingBanner) this.hideBanner();
          this.sttState = {};
          this.auto.reset();
        }
        this.renderStatus();
        this.renderMeters();
        this.renderTranscript(); // the placeholder texts depend on it
        this.renderStartTexts();
        this.wizard.onListening();
        this.mock.onListening();
      }),
      b.on<AudioLevelPayload>("audio-level", (p) => {
        this.onAudioLevel(p);
        this.wizard.onAudioLevel(p);
      }),
      b.on<boolean>("click-through", (on) => {
        this.clickThrough = on;
        this.renderStatus();
      }),
      b.on<HotkeyAction>("hotkey", (a) => this.onHotkey(a)),
      b.on<null>("open-settings", () => void this.openSettings()),
      b.on<string>("app-error", (msg) => this.showBanner(msg, "error")),
      b.on<DownloadProgress>("model-download", (p) => {
        this.onDownloadProgress(p);
        this.wizard.onDownloadProgress(p);
      }),
      b.on<Settings>("settings-changed", (s) => {
        const before = this.settings;
        this.settings = s;
        this.settingsApplied(changedKeys(before, s));
      }),
    ]);

    // One banner slot: put every startup notice in it rather than letting the last one win.
    const notices: string[] = [];
    let error = false;
    if (ui.settingsBackup) {
      notices.push(`設定檔損毀，已備份到 ${ui.settingsBackup} 並改用預設值。`);
      error = true;
    }
    if (ui.hotkeyWarning) {
      notices.push(ui.hotkeyWarning);
      error = true;
    }
    if (ui.proxyPasswordUnsaved) {
      notices.push("Proxy 密碼存不進 Windows 認證管理員，還留在舊的設定檔裡。這次仍可連線；請到設定重新輸入 Proxy 密碼。");
      error = true;
    }
    if (ui.hotkeysMigrated) notices.push("部分快捷鍵的預設換了（都是 Ctrl+Shift+Alt + 一個鍵），設定頁可以看新的鍵或改回來。");
    const left = await this.recovery.load();
    if (left === "damaged") notices.push("上次沒有正常結束，但留下的會議內容讀不出來，沒辦法接續。");
    else if (left) this.offerResume(left.meeting, left.savedAt);
    const keys = await b.secretStatus();
    const autoOpen = shouldAutoOpen(this.settings, keys.anthropic);
    if (keys.anthropic === "missing" && !autoOpen) notices.push("尚未設定 Anthropic 金鑰：按右上角 ⚙ 設定。");
    if (notices.length) this.showBanner(notices.join("\n"), error ? "error" : "info", true);
    if (autoOpen) await this.wizard.open();
    // A reload while a hotkey field was focused would leave them off.
    void b.setHotkeysSuspended(false).catch(() => {});
    await b.frontendReady();
  }

  // ---- DOM wiring ---------------------------------------------------------

  private bindDom(): void {
    for (const btn of this.doc.querySelectorAll<HTMLButtonElement>("#actions [data-mode]")) {
      btn.addEventListener("click", () => void this.run(btn.dataset.mode as Mode));
    }
    this.el("#btn-clear").addEventListener("click", () => this.clearSession());
    this.el("#btn-resume").addEventListener("click", () => this.resume(true));
    this.el("#btn-resume-drop").addEventListener("click", () => this.resume(false));
    this.el("#btn-copy").addEventListener("click", () => void this.copy(this.answerText, "已複製回答"));
    this.el("#btn-report").addEventListener("click", () => void this.createReport());
    this.el("#btn-export").addEventListener("click", () => void this.copy(this.exportMarkdown(), "已複製逐字稿與回答"));
    this.el("#btn-auto").addEventListener("click", () => void this.toggleAuto());
    this.el("#btn-stealth").addEventListener("click", () => void this.toggleStealth());
    const preset = this.el<HTMLSelectElement>("#preset");
    preset.addEventListener("change", () => void this.switchMode(preset.value as PromptPreset));
    this.el("#btn-transcript").addEventListener("click", () => void this.toggleTranscript());
    this.el("#btn-prev").addEventListener("click", () => this.showHistory(-1));
    this.el("#btn-next").addEventListener("click", () => this.showHistory(1));
    this.wizard.bind();
    this.mock.bind();
    this.el("#btn-mock").addEventListener("click", () => void this.openMock());
    this.el("#practice-clear").addEventListener("click", () => void this.practice.clear().then(() => this.renderPractice()));
    this.el("#answer").addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".copy-code");
      if (!btn) return;
      const text = btn.dataset.copy ?? btn.closest("pre")?.querySelector("code")?.textContent ?? "";
      void this.copy(text, btn.dataset.copy !== undefined ? "已複製新的行" : "已複製程式碼");
    });
    this.bindTuning();
    this.el("#btn-shot").addEventListener("click", () => this.toggleShotPreview());
    this.el("#shot-preview").addEventListener("click", () => this.toggleShotPreview());
    this.el("#btn-stop").addEventListener("click", () => this.stopRun());
    this.el<HTMLFormElement>("#ask").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = this.el<HTMLInputElement>("#prompt");
      const q = input.value.trim();
      if (!q) return;
      input.value = "";
      const rewrite = rewriteRequest(q);
      if (rewrite && this.log.length) void this.rewrite(rewrite);
      else void this.run("ask", q);
    });
    this.el("#btn-listen").addEventListener("click", () => void this.toggleListening());
    this.el("#btn-settings").addEventListener("click", () => {
      if (this.settingsOpen) this.closeSettings();
      else void this.openSettings();
    });
    this.el("#btn-compact").addEventListener("click", () => void this.toggleCompact());
    this.el("#btn-expand").addEventListener("click", () => void this.toggleCompact());
    // Settings and the wizard take the main view away; a new width wraps the line differently.
    const win = this.doc.defaultView!;
    new win.MutationObserver(() => this.renderCompact()).observe(this.el("#main-view"), { attributeFilter: ["hidden"] });
    win.addEventListener("resize", () => this.renderCompact());
    this.el("#btn-minimize").addEventListener("click", () => void this.backend.hideOverlay());
    this.el("#btn-close").addEventListener("click", () => void this.backend.quitApp());
    this.el("#banner").addEventListener("click", () => this.hideBanner());
    this.el("#compact-line").addEventListener("click", () => {
      if (this.el("#compact-light").dataset.light === "error") this.hideBanner();
    });
    this.el("#notice").addEventListener("click", () => void this.noticeAction?.());
    this.el("#resize-grip").addEventListener("pointerdown", (e) => {
      e.preventDefault();
      void this.backend.startResize();
    });
    // Ctrl+wheel: font size (UX §9.2b), transcript and answer together.
    this.el("#main-view").addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        this.queueFontStep(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );

    const form = this.el<HTMLFormElement>("#settings-form");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.saveSettings();
    });
    for (const type of ["input", "change"]) {
      form.addEventListener(type, (e) => {
        const f = e.target as HTMLInputElement;
        const name = f.name || (f.id.startsWith("key-") ? f.id : "");
        if (name && !IMMEDIATE.has(name)) this.unsaved.add(name);
        this.renderDependents();
      });
    }
    this.el("#btn-settings-cancel").addEventListener("click", () => this.closeSettings());
    this.el("#btn-quit").addEventListener("click", () => void this.backend.quitApp());
    this.el("#clear-anthropic").addEventListener("click", () => void this.clearKey("anthropic"));
    this.el("#clear-deepgram").addEventListener("click", () => void this.clearKey("deepgram"));
    this.el("#clear-proxy").addEventListener("click", () => void this.clearKey("proxy"));
    this.el("#btn-download").addEventListener("click", () => void this.downloadSelectedModel());
    this.el("#btn-cancel-download").addEventListener("click", () => void this.backend.cancelDownload());
    this.el("#btn-refresh-devices").addEventListener("click", () => void this.loadDevices(true));
    this.el("#btn-test-key").addEventListener("click", () => void this.testKey());
    this.el("#btn-export-log").addEventListener("click", () => void this.exportLog());
    this.el("#btn-export-diag").addEventListener("click", () => void this.exportDiagnostics());
    this.knowledge.bind();
    this.bank.bind();
    this.el("#import-resume").addEventListener("click", () => this.pickImport("resume"));
    this.el("#import-job").addEventListener("click", () => this.pickImport("job"));
    this.el("#import-file").addEventListener("change", () => void this.importPicked());
    this.el("#btn-clear-diag").addEventListener("click", () => {
      this.latency.clear();
      this.assistant.usage.clear();
      this.renderDiagnostics();
    });
    this.el("#btn-run-wizard").addEventListener("click", () => {
      this.closeSettings();
      void this.wizard.open();
    });
    this.el("#btn-reset-hotkeys").addEventListener("click", () => {
      for (const [action, combo] of Object.entries(DEFAULT_HOTKEYS) as [HotkeyAction, string][]) {
        this.field(`hotkey.${action}`).value = combo;
        this.field(`hotkeyScope.${action}`).checked = listeningOnly({ hotkeysListeningOnly: {} }, action);
      }
      this.unsaved.add("hotkeys");
      this.renderHotkeyChecks();
    });
    // The mode applies at once, so the per-mode switches below always show the current mode.
    const settingsPreset = this.el<HTMLSelectElement>("#settings-preset");
    settingsPreset.addEventListener("change", () => void this.switchMode(settingsPreset.value as PromptPreset));
    const dgModel = this.el<HTMLSelectElement>("#deepgram-model");
    dgModel.replaceChildren(
      ...[...DEEPGRAM_MODELS.map((m) => [m.id, m.label] as const), [CUSTOM_MODEL, "自訂…"] as const].map(([id, label]) => {
        const o = this.doc.createElement("option");
        o.value = id;
        o.textContent = label;
        return o;
      }),
    );
    for (const name of ["deepgramModel", "deepgramModelCustom", "sttLanguage", "sttEngine"]) {
      this.field(name).addEventListener("input", () => this.renderDeepgramModel());
      this.field(name).addEventListener("change", () => this.renderDeepgramModel());
    }
    // Toggles that are also in the header apply at once, so every control
    // always shows the same state (one source of truth: this.settings).
    const stealthBox = this.field("stealth");
    stealthBox.addEventListener("change", () => void this.changeSetting({ stealth: stealthBox.checked }));
    const theme = this.field("theme");
    theme.addEventListener("change", () => void this.changeSetting({ theme: theme.value as Settings["theme"] }));
    const length = form.elements.namedItem("answerLength") as HTMLSelectElement;
    length.addEventListener("change", () =>
      void this.changeSetting((s) => overridePatch(s, { answerLength: length.value as AnswerLength })),
    );
    for (const name of ["autoAnswer", "attachScreen", "bilingual"] as const) {
      const box = this.field(name);
      box.addEventListener("change", () => void this.changeSetting((s) => overridePatch(s, { [name]: box.checked })));
    }
    const opacity = form.elements.namedItem("opacity") as HTMLInputElement;
    opacity.addEventListener("input", () => {
      this.applyOpacity(Number(opacity.value));
    });
  }

  // ---- status -------------------------------------------------------------

  private onSttStatus(p: SttStatusPayload): void {
    if (p.speaker === "them" && p.state === "connected" && p.message) this.sttBackend = p.message;
    // An audio-device warning must not hide the engine's connection state.
    const prev = this.sttState[p.speaker];
    const slow = p.state === "error" && p.message.startsWith(SLOW_PREFIX);
    // A slow-transcription warning is advice, not a broken connection.
    if (!slow && !(p.state === "error" && prev && prev.state !== "connected")) this.sttState[p.speaker] = p;
    this.renderMeters();
    const who = SPEAKER_LABEL[p.speaker];
    if (slow) {
      this.showBanner(p.message, "error", true, this.slowFixes());
    } else if (p.state === "fatal") {
      this.showBanner(`${who}語音辨識停止：${p.message}`, "error");
      void this.backend.stopListening();
    } else if (p.state === "reconnecting" || p.state === "error") {
      this.showBanner(`${who}：${p.message}`, "error");
    } else if (p.state === "connected") {
      this.hideBanner();
    }
    this.renderStatus();
  }

  /**
   * Header icons show listening / auto answer / stealth (UX §9.2); the
   * notice line appears only when something needs attention.
   */
  renderStatus(): void {
    const reconnecting = this.listening && Object.values(this.sttState).some((s) => s?.state === "reconnecting");
    const hk = (a: HotkeyAction) => this.keyText(a);
    const busy = this.restarting || this.starting;

    // For after the meeting (#18): not in the way while it is on.
    this.el("#btn-report").hidden = this.listening || busy;
    const listen = this.el("#btn-listen");
    listen.setAttribute("aria-pressed", String(this.listening));
    listen.classList.toggle("active", this.listening && !busy);
    listen.classList.toggle("warn", reconnecting || busy);
    const listenState = this.restarting
      ? "重新啟動中"
      : reconnecting
        ? "重新連線中"
        : this.listening
          ? "聆聽中，按一下停止"
          : this.starting
            ? "啟動中"
            : "開始聆聽";
    listen.title = `${listenState}（${hk("toggleListening")}；關再開 = 重新聽，逐字稿保留）`;
    listen.setAttribute("aria-label", listenState);

    const autoOn = !!this.settings?.autoAnswer;
    const auto = this.el("#btn-auto");
    auto.setAttribute("aria-pressed", String(autoOn));
    auto.classList.toggle("on", autoOn);
    auto.title = autoOn ? "自動回答：開（對方問完問題時自動回答；每個模式各自記住）" : "自動回答：關（按一下開啟）";
    auto.setAttribute("aria-label", autoOn ? "自動回答：開" : "自動回答：關");

    const stealthOn = this.settings?.stealth ?? true;
    const stealth = this.el("#btn-stealth");
    stealth.setAttribute("aria-pressed", String(stealthOn));
    stealth.classList.toggle("on", stealthOn);
    stealth.textContent = stealthOn ? "👁" : "⚠";
    stealth.title = stealthOn
      ? `隱身中：截圖、螢幕分享、錄影都看不到這個視窗。按一下關閉（${this.keyNote("toggleStealth")}）`
      : `未隱身：現在截圖或分享螢幕看得到這個視窗。按一下開啟（${this.keyNote("toggleStealth")}）`;
    stealth.setAttribute("aria-label", stealthOn ? "隱身中" : "未隱身");

    const noTray = stealthOn && this.settings?.hideTrayInStealth;
    // A key that is off now keeps the tray icon (refresh_tray in lib.rs).
    this.el("#btn-minimize").title = !this.keyWorks("toggleOverlay")
      ? `隱藏視窗（點系統匣圖示叫回；${hk("toggleOverlay")} 只在聆聽中可用）`
      : `隱藏視窗（按 ${hk("toggleOverlay")}${noTray ? "叫回；這組鍵被別的程式佔用時，系統匣圖示會留著" : " 或點系統匣圖示叫回"}）`;

    this.renderNotice(reconnecting);
    this.renderCompact();
    this.renderStatusLine();
    this.renderHotkeyTitles();
    this.doc.body.classList.toggle("click-through", this.clickThrough);
  }

  /** What the notice line does when clicked; null = nothing. */
  private noticeAction: (() => Promise<void> | void) | null = null;

  /** The one most important condition, or nothing (UX §9.2 item 2). */
  private renderNotice(reconnecting: boolean): void {
    const notice = this.el<HTMLButtonElement>("#notice");
    let text = "";
    let kind = "warn";
    let action: (() => Promise<void> | void) | null = null;
    if (this.autoRestartNote) text = "辨識停住了，已自動重新啟動（逐字稿保留）";
    else if (this.restarting) text = "重新啟動中…";
    else if (reconnecting) text = "重新連線中…";
    else if (this.stalled) {
      text = "辨識好像停住了，點這裡重新聽（逐字稿會保留）";
      action = () => this.restartListening({ fresh: true });
    } else if (this.answerWaiting) {
      text = "有新的自動回答，點這裡查看";
      kind = "info";
      action = () => this.closeSettings();
    } else if (this.lowMic) {
      text = "麥克風收音很小，點這裡調整";
      action = () => this.openTuningInSettings("me");
    } else if (this.clickThrough) {
      text = `滑鼠穿透中，${this.keyText("toggleClickThrough")} 關閉`;
      kind = "info";
    } else if (this.settings && !this.settings.stealth) {
      text = `未隱身：分享畫面時對方看得到，點這裡${this.keyWorks("toggleStealth") ? `或按 ${this.keyText("toggleStealth")} ` : ""}開啟`;
      kind = "error";
      action = () => this.toggleStealth();
    }
    notice.textContent = text;
    notice.hidden = !text;
    notice.dataset.kind = kind;
    notice.classList.toggle("clickable", !!action);
    this.noticeAction = action;
  }

  private keyText(a: HotkeyAction): string {
    return displayHotkey(this.settings?.hotkeys[a] ?? DEFAULT_HOTKEYS[a]);
  }

  /** The key is registered now: some are only while listening (UX §9.2a). */
  private keyWorks(a: HotkeyAction): boolean {
    return this.listening || !this.settings || !listeningOnly(this.settings, a);
  }

  /** For tooltips: the key, and when it works if that is not now. */
  private keyNote(a: HotkeyAction): string {
    return this.keyText(a) + (this.keyWorks(a) ? "" : "，聆聽中可用");
  }

  /** What an answer is based on, for the texts of the main view. */
  private lookedAt(): string {
    return modeState(this.settings).attachScreen ? `逐字稿和${this.screenName()}` : "逐字稿";
  }

  /** The texts shown before anything has happened name keys and the screen too. */
  private renderStartTexts(): void {
    if (this.store.isEmpty()) this.renderTranscript();
    if (this.doc.querySelector("#answer > .placeholder[data-start]")) this.renderAnswerPlaceholder();
  }

  /** Hotkeys in the button tooltips and the settings texts, from the current settings. */
  private renderHotkeyTitles(): void {
    if (!this.settings) return;
    const hk = (a: HotkeyAction) => this.keyNote(a);
    const set = (sel: string, text: string) => {
      const el = this.doc.querySelector<HTMLElement>(sel);
      if (el) el.title = text;
    };
    set('#actions [data-mode="assist"]', `回應對方：看${this.lookedAt()}，給你現在可以說的回答（${hk("assist")}）`);
    set('#actions [data-mode="summary"]', `到目前為止講了什麼、決定與待辦（${hk("summary")}）`);
    set('#actions [data-mode="followup"]', `你可以問對方的問題（${hk("followup")}）`);
    set("#btn-clear", `清除逐字稿與回答，可以復原（${hk("clearSession")}）`);
    set("#btn-compact", `精簡：只顯示回答第一行（${hk("toggleCompact")}）`);
    set("#btn-transcript", `展開 / 收回逐字稿（${hk("toggleTranscript")}；每個模式各自記住）`);
    set("#btn-prev", `上一則回答（${hk("prevAnswer")}）`);
    set("#btn-next", `下一則回答（${hk("nextAnswer")}）`);
    for (const el of this.doc.querySelectorAll<HTMLElement>("[data-hotkey]")) {
      el.textContent = this.keyText(el.dataset.hotkey as HotkeyAction);
    }
  }

  // ---- hotkeys from the backend (work without focus, UX §9.2a) --------------

  private onHotkey(a: HotkeyAction): void {
    // The main view is hidden during the wizard (its trial listens, so these keys are registered).
    if (this.wizard.isOpen) return;
    if (this.mock.isOpen) {
      if (a === "assist") void this.mock.main(); // 我答完了 / 下一題
      return;
    }
    switch (a) {
      case "assist":
      case "summary":
      case "followup":
        void this.run(a);
        break;
      case "shorter":
      case "longer":
        void this.rewrite(a);
        break;
      case "clearSession":
        this.clearSession();
        break;
      case "scrollUp":
      case "scrollDown": {
        const box = this.el("#answer");
        const step = Math.max(40, box.clientHeight * 0.8) * (a === "scrollUp" ? -1 : 1);
        if (typeof box.scrollBy === "function") box.scrollBy({ top: step, behavior: "smooth" });
        else box.scrollTop += step;
        break;
      }
      case "prevAnswer":
        this.showHistory(-1);
        break;
      case "nextAnswer":
        this.showHistory(1);
        break;
      case "toggleTranscript":
        void this.toggleTranscript();
        break;
      case "toggleCompact":
        void this.toggleCompact();
        break;
      default:
        break;
    }
  }

  // ---- modes (UX §9.3) ------------------------------------------------------

  async switchMode(preset: PromptPreset): Promise<void> {
    await this.changeSetting((s) => (preset === s.promptPreset ? {} : switchModePatch(s, preset)));
  }

  // ---- compact mode (#17, UX §3.4) -----------------------------------------

  async toggleCompact(): Promise<void> {
    await this.changeSetting((s) => ({ compactMode: !s.compactMode }));
  }

  /** Window height asked for last; null = full window. */
  private compactHeight: number | null = null;

  /** Settings and the wizard need the full window, so only the main view gets compact. */
  private renderCompact(): void {
    const main = this.el("#main-view");
    const on = !!this.settings?.compactMode && !main.hidden;
    this.doc.body.classList.toggle("compact", on);
    this.el("#compact-view").hidden = !on;
    if (!on) {
      this.fitCompact(null);
      return;
    }
    const banner = this.el("#banner");
    const reconnecting = this.listening && Object.values(this.sttState).some((s) => s?.state === "reconnecting");
    const view = compactView({
      answer: this.answerText,
      running: this.running,
      listening: this.listening,
      waiting: this.restarting
        ? "重新啟動中"
        : reconnecting
          ? "重新連線中"
          : this.starting
            ? "啟動中"
            : this.stalled
              ? "辨識停住了"
              : this.lowMic
                ? "麥克風收音很小"
                : "",
      error: !banner.hidden && banner.classList.contains("error") ? (banner.querySelector(".banner-text")?.textContent ?? "") : "",
      stealth: this.settings.stealth,
      clickThrough: this.clickThrough,
    });
    const light = this.el("#compact-light");
    light.dataset.light = view.light;
    light.setAttribute("aria-label", view.label);
    const state = this.el("#compact-state");
    state.textContent = view.state;
    state.classList.toggle("exposed", !this.settings.stealth);
    const line = this.el("#compact-line");
    line.textContent = view.line;
    // Dragging starts on mouse down and swallows the click, so not while there is something to close.
    const closable = view.light === "error";
    line.title = closable ? "點一下關閉錯誤訊息" : "";
    line.toggleAttribute("data-tauri-drag-region", !closable);
    this.fitCompact(this.doc.documentElement.offsetHeight ? this.el("#panel").offsetHeight + COMPACT_MARGIN : COMPACT_MIN);
  }

  /** Up to three lines high (styles.css); only grows while an answer streams, so it does not jump. */
  private fitCompact(height: number | null): void {
    if (height !== null) {
      height = Math.max(COMPACT_MIN, Math.ceil(height));
      if (this.running && this.compactHeight !== null) height = Math.max(height, this.compactHeight);
    }
    if (height === this.compactHeight) return;
    this.compactHeight = height;
    void this.backend.setCompact(height).catch((e) => this.showBanner(String(e), "error"));
  }

  async toggleTranscript(): Promise<void> {
    // From what is on screen, so a quick second press flips it back even before the first save returns.
    const expanded = !this.el("#transcript-pane").classList.contains("expanded");
    this.applyTranscriptExpanded(expanded); // at once, even if saving is slow
    await this.changeSetting((s) => overridePatch(s, { transcriptExpanded: expanded }));
  }

  private applyTranscriptExpanded(expanded: boolean): void {
    const pane = this.el("#transcript-pane");
    pane.classList.toggle("expanded", expanded);
    const btn = this.el("#btn-transcript");
    btn.setAttribute("aria-expanded", String(expanded));
    btn.querySelector(".caret")!.textContent = expanded ? "▾" : "▸";
    const box = this.el("#transcript");
    box.scrollTop = box.scrollHeight; // collapsed shows the newest lines
  }

  // ---- health: stalled recognition, quiet microphone (UX §9.5) --------------

  /**
   * The microphone never went above LOW_MIC_LEVEL in this much listening
   * time: muted, the wrong device or far too little gain. "Never" rather than
   * "lately", because noise-suppressed mics output near silence while only
   * the other side talks.
   */
  static readonly LOW_MIC_MS = 60_000;
  /** RMS (about -56 dBFS, the bottom of the meter). */
  static readonly LOW_MIC_LEVEL = 0.0015;
  /** How long the line about an automatic restart stays, at least. */
  static readonly RESTART_NOTE_MS = 6000;
  private readonly stall = new StallWatch();
  private autoRestartNote = false;
  private micEverLoud = false;
  private healthSince = 0;
  private stalled = false;
  private lowMic = false;

  private resetHealth(): void {
    const now = Date.now();
    this.stall.reset();
    this.micEverLoud = false;
    this.healthSince = now;
    this.stalled = false;
    this.lowMic = false;
  }

  private heardTranscript(p: TranscriptPayload): void {
    this.stall.onTranscript(p.speaker, p.isFinal);
    if (!this.stalled) return;
    this.stalled = false;
    this.renderStatus();
  }

  /** Recognition got stuck: restart it once and say so once (#75). */
  private async autoRestart(): Promise<void> {
    this.autoRestartNote = true;
    setTimeout(() => {
      this.autoRestartNote = false;
      this.renderStatus();
    }, App.RESTART_NOTE_MS);
    await this.restartListening({ fresh: true });
  }

  /** Called with every audio level while listening. */
  private checkHealth(p: AudioLevelPayload): void {
    const now = Date.now();
    const threshold = this.thresholdOf(p.speaker);
    // Offline is not stuck: the engine is already reconnecting by itself.
    if (this.sttState[p.speaker]?.state === "reconnecting") this.stall.reset();
    const stuck = this.restarting ? null : this.stall.onLevel(p.speaker, p.level > threshold, now, this.inUse.sttEngine);
    if (stuck && !this.stalled && this.stall.takeRestart(stuck)) {
      void this.autoRestart();
      return;
    }
    if (p.speaker === "me" && p.level > App.LOW_MIC_LEVEL) this.micEverLoud = true;
    const stalled = stuck !== null;
    const lowMic = !!this.inUse.captureMic && !this.micEverLoud && now - this.healthSince > App.LOW_MIC_MS;
    if (stalled !== this.stalled || lowMic !== this.lowMic) {
      this.stalled = stalled;
      this.lowMic = lowMic;
      this.renderStatus();
    }
  }

  private async openTuningInSettings(speaker: Speaker): Promise<void> {
    await this.openSettings();
    this.openTuning(speaker);
    this.el("#live-status").scrollIntoView?.({ block: "start" });
  }

  /** Settings the running session was started with; null = not listening. */
  private session: Settings | null = null;

  /** Current settings, but the speech part as the running session has it. */
  private get inUse(): Settings {
    const s = { ...this.settings };
    if (this.session) for (const k of SESSION_KEYS) Object.assign(s, { [k]: this.session[k] });
    return s;
  }

  private listenStartedAt = 0;
  /** Between "listening-starting" and "listening" (model loading). */
  private starting = false;
  private statusTicker: ReturnType<typeof setInterval> | null = null;

  /** Engine, model, where it runs and the Claude model, in one line. */
  private renderStatusLine(): void {
    // The ticker can outlive the page (tests replace the DOM): stop it then.
    const line = this.doc.querySelector<HTMLElement>("#status-line");
    if (!line) {
      if (this.statusTicker) clearInterval(this.statusTicker);
      this.statusTicker = null;
      return;
    }
    if (!this.settings) return;
    const secs = Math.round((Date.now() - this.listenStartedAt) / 1000);
    const sum = summarize(this.inUse, this.listening || this.starting, this.sttState, secs);
    line.textContent = sum.text;
    line.title = sum.title;
    line.dataset.state = sum.state;
    // Count the seconds while a model loads or a connection is made.
    const waiting = sum.state === "loading";
    if (waiting && !this.statusTicker) this.statusTicker = setInterval(() => this.renderStatusLine(), 1000);
    if (!waiting && this.statusTicker) {
      clearInterval(this.statusTicker);
      this.statusTicker = null;
    }
  }

  private bannerTimer: ReturnType<typeof setTimeout> | null = null;
  /** The banner on screen is the "loading Whisper" notice. */
  private loadingBanner = false;

  /** Errors stay until clicked or replaced; info messages fade after a few seconds. */
  showBanner(message: string, kind: "error" | "info", sticky = false, actions: BannerAction[] = []): void {
    const b = this.el("#banner");
    const text = this.doc.createElement("span");
    text.className = "banner-text";
    text.textContent = message;
    b.replaceChildren(
      text,
      ...actions.map((a) => {
        const btn = this.doc.createElement("button");
        btn.type = "button";
        btn.textContent = a.label;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hideBanner();
          void a.run();
        });
        return btn;
      }),
    );
    b.className = `banner ${kind}`;
    b.title = "點一下關閉";
    b.hidden = false;
    this.renderCompact();
    this.loadingBanner = false;
    if (this.bannerTimer) clearTimeout(this.bannerTimer);
    this.bannerTimer = kind === "info" && !sticky ? setTimeout(() => this.hideBanner(), 6000) : null;
  }

  hideBanner(): void {
    this.loadingBanner = false;
    this.el("#banner").hidden = true;
    this.renderCompact();
  }

  private applyAppearance(s: Settings): void {
    this.doc.documentElement.dataset.theme = s.theme;
    // A value being tried in the open form stays until 儲存 or 返回.
    this.applyOpacity(this.settingsOpen ? Number(this.field("opacity").value) : s.opacity);
    this.applyTranscriptExpanded(modeState(s).transcriptExpanded);
    this.doc.documentElement.style.setProperty("--font-size", `${s.fontSize}px`);
    this.doc.documentElement.style.setProperty("--transcript-font-size", `${s.transcriptFontSize}px`);
    this.renderCompact();
  }

  private applyAuto(s: Settings): void {
    this.auto.enabled = s.autoAnswer;
    this.wake.setWord(s.wakeWord);
    this.auto.setDelay(s.autoAnswerDelayMs);
    this.auto.setJudging({
      names: parseNames(s.userNames),
      oneOnOne: isOneOnOne(s),
    });
    this.auto.setSecondOpinion(s.autoAnswerSecondOpinion ? (question) => this.secondOpinion(question) : null);
    if (!s.autoAnswer) this.auto.reset();
  }

  /** Turning it off, or another language, only affects what is said from now on. */
  private applyTranslation(s: Settings): void {
    this.translator.setLanguage(s.translate ? s.translateTo : null);
    this.el(".transcript-pane").classList.toggle("translated", s.translate);
  }

  /** The rules are unsure: ask the small model, with the last few lines only (#69). */
  private secondOpinion(question: string): Promise<boolean | null> {
    const s = this.settings;
    // An answer the user asked for is running, so nothing would be answered.
    if (this.running && !this.currentAuto) return Promise.resolve(null);
    return this.assistant.secondOpinion(
      { transcript: this.store.recentText(SECOND_OPINION_CHARS), question, names: parseNames(s.userNames), oneOnOne: isOneOnOne(s) },
      s,
    );
  }

  private async toggleAuto(): Promise<void> {
    await this.changeSetting((s) => overridePatch(s, { autoAnswer: !s.autoAnswer }));
  }

  private async toggleStealth(): Promise<void> {
    const on = !this.settings.stealth;
    if (await this.changeSetting({ stealth: on })) {
      this.showBanner(on ? "已開啟隱身：截圖與螢幕分享看不到這個視窗。" : "已關閉隱身：現在可以截圖或錄影這個視窗，用完記得再打開。", "info");
    }
  }

  /**
   * Settings that changed outside 儲存 (header buttons, hotkeys, tray,
   * wizard): mirror them into every control that shows them, so an open form
   * never shows, or saves back, a stale value. Only those: the others may hold
   * something typed and not saved yet.
   */
  private syncLiveControls(changed: ReadonlySet<string>): void {
    this.el<HTMLSelectElement>("#preset").value = this.settings.promptPreset;
    this.showFields(this.settings, changed);
    for (const k of changed) this.unsaved.delete(k);
  }

  /** Show saved values in their form fields. */
  private showFields(s: Settings, keys: ReadonlySet<string>): void {
    for (const k of TEXT_FIELDS) if (keys.has(k)) this.field(k).value = String(s[k]);
    for (const k of CHECK_FIELDS) if (keys.has(k)) this.field(k).checked = s[k];
    if (keys.has("deepgramModel")) {
      const { choice, custom } = modelChoice(s.deepgramModel);
      this.field("deepgramModel").value = choice;
      this.field("deepgramModelCustom").value = custom;
    }
    if (keys.has("outputDevice") || keys.has("inputDevice")) this.fillDevices(true);
    const mode = modeState(s);
    this.field("attachScreen").checked = mode.attachScreen;
    this.field("bilingual").checked = mode.bilingual;
    // The technical interview has its own layout: 短 does nothing there.
    this.field("answerLength").value = s.promptPreset === "coding" && mode.answerLength === "short" ? "standard" : mode.answerLength;
    this.renderTuningOutputs();
    this.renderPresetDescription();
    this.renderDeepgramModel();
    this.renderDependents();
  }

  /** Controls that do nothing with the other choices in the form are dimmed or hidden. */
  private renderDependents(): void {
    const off = (name: string, disabled: boolean) => {
      const f = this.field(name);
      f.disabled = disabled;
      f.closest("label")?.classList.toggle("inactive", disabled);
    };
    const whisper = this.field("sttEngine").value === "whisper";
    for (const el of this.doc.querySelectorAll<HTMLElement>("#settings-form [data-engine]")) {
      el.hidden = (el.dataset.engine === "whisper") !== whisper;
    }
    this.renderDeepgramModel();
    const mic = this.field("captureMic").checked;
    off("inputDevice", !mic);
    off("micGain", !mic);
    off("micSensitivity", !mic || !whisper);
    off("systemSensitivity", !whisper);
    this.el("#wake-warning").hidden = mic || !this.field("wakeWord").value.trim();
    off("translateTo", !this.field("translate").checked);
    const coding = this.settings.promptPreset === "coding";
    off("bilingual", coding);
    this.form.querySelector<HTMLOptionElement>('[name="answerLength"] option[value="short"]')!.disabled = coding;
    off("opacity", this.settings.theme === "contrast");
  }

  /** Everything that shows or uses a setting, after it was saved. */
  private settingsApplied(changed: ReadonlySet<string>): void {
    const s = this.settings;
    this.applyAuto(s);
    this.applyTranslation(s);
    this.applyAppearance(s);
    this.syncLiveControls(changed);
    this.renderStatus();
    this.renderStartTexts();
  }

  private fontTimer: ReturnType<typeof setTimeout> | null = null;

  /** Ctrl+wheel: step both font sizes now, save once the wheel rests. */
  private queueFontStep(step: number): void {
    const clamp = (v: number, min: number) => Math.max(min, Math.min(22, v + step));
    const base = this.fontPreview ?? { fontSize: this.settings.fontSize, transcriptFontSize: this.settings.transcriptFontSize };
    this.fontPreview = { fontSize: clamp(base.fontSize, 11), transcriptFontSize: clamp(base.transcriptFontSize, 10) };
    this.doc.documentElement.style.setProperty("--font-size", `${this.fontPreview.fontSize}px`);
    this.doc.documentElement.style.setProperty("--transcript-font-size", `${this.fontPreview.transcriptFontSize}px`);
    if (this.fontTimer) clearTimeout(this.fontTimer);
    this.fontTimer = setTimeout(() => {
      const patch = this.fontPreview;
      this.fontPreview = null;
      this.fontTimer = null;
      if (patch) void this.changeSetting(patch);
    }, 400);
  }

  private fontPreview: { fontSize: number; transcriptFontSize: number } | null = null;

  /** Saves run one after another, each on top of the previous result. */
  private saveChain: Promise<unknown> = Promise.resolve();

  /**
   * Save one or more settings right away (main-window toggles). A function
   * patch is computed from the settings as they are when its turn comes, so
   * quick clicks (e.g. ▾ then a mode switch) never save over each other.
   */
  private changeSetting(patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)): Promise<boolean> {
    const run = this.saveChain.then(() => this.saveNow(typeof patch === "function" ? patch(this.settings) : patch));
    this.saveChain = run;
    return run;
  }

  private async saveNow(patch: Partial<Settings>): Promise<boolean> {
    const before = this.settings;
    const next = { ...before, ...patch };
    const changed = new Set([...Object.keys(patch), ...changedKeys(before, next)]);
    try {
      const warning = await this.backend.saveSettings(next);
      this.settings = next;
      if (warning) this.showBanner(warning, "error");
      this.settingsApplied(changed);
      return true;
    } catch (e) {
      this.showBanner(String(e), "error");
      this.syncLiveControls(changed);
      return false;
    }
  }

  // ---- audio meters ---------------------------------------------------------

  private renderMeters(): void {
    this.el("#meters").hidden = !this.listening;
    for (const speaker of ["them", "me"] as const) {
      const row = this.el(`.meter[data-speaker="${speaker}"]`);
      row.hidden = speaker === "me" && !this.inUse.captureMic;
      const st = this.sttState[speaker];
      const label = row.querySelector<HTMLElement>(".state")!;
      const local = this.inUse.sttEngine === "whisper";
      label.textContent = st
        ? st.state === "connected" && local
          ? st.message.startsWith("GPU")
            ? "本機 · GPU"
            : "本機 · CPU"
          : STT_STATE_LABEL[st.state]
        : local
          ? "載入中…"
          : "連線中…";
      label.title = st?.message ?? "";
      label.classList.toggle("bad", !!st && st.state !== "connected");
      if (!this.listening) row.querySelector<HTMLElement>(".fill")!.style.width = "0%";
    }
    this.renderThresholds();
  }

  /** Detection threshold per speaker as last reported by the backend. */
  private liveThreshold: Partial<Record<Speaker, number>> = {};

  private onAudioLevel(p: AudioLevelPayload): void {
    if (!this.listening) return;
    this.checkHealth(p);
    const fill = this.doc.querySelector<HTMLElement>(`.meter[data-speaker="${p.speaker}"] .fill`);
    if (!fill) return;
    fill.style.width = `${levelToPct(p.level).toFixed(0)}%`;
    if (p.threshold > 0) {
      this.liveThreshold[p.speaker] = p.threshold;
      this.renderThresholds();
    }
    // Bright while above the threshold the speech detector really uses
    // (local Whisper only: Deepgram detects speech itself).
    const local = this.inUse.sttEngine === "whisper";
    fill.classList.toggle("speech", local && p.level > this.thresholdOf(p.speaker));
  }

  /** The real detection threshold if known, else the configured floor. */
  private thresholdOf(speaker: Speaker): number {
    const floor = sensitivityToMinRms(sensitivityOf(this.settings, speaker));
    return Math.max(floor, this.liveThreshold[speaker] ?? 0);
  }

  // ---- input tuning (gain / sensitivity) -----------------------------------

  private tuneSpeaker: Speaker | null = null;
  private tuneSave: ReturnType<typeof setTimeout> | null = null;

  private bindTuning(): void {
    const pop = this.el("#tune-popover");
    for (const btn of this.doc.querySelectorAll<HTMLElement>(".meter .tune")) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const speaker = btn.dataset.speaker as Speaker;
        if (this.tuneSpeaker === speaker && !pop.hidden) this.closeTuning();
        else this.openTuning(speaker);
      });
    }
    pop.addEventListener("click", (e) => e.stopPropagation());
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeTuning();
      }
    });
    this.doc.addEventListener("click", () => this.closeTuning());
    const gain = pop.querySelector<HTMLInputElement>(".tune-gain")!;
    const sens = pop.querySelector<HTMLInputElement>(".tune-sens")!;
    const changed = () => {
      if (this.tuneSpeaker) this.setTuning(this.tuneSpeaker, Number(gain.value), Number(sens.value));
    };
    gain.addEventListener("input", changed);
    sens.addEventListener("input", changed);
    pop.querySelector(".tune-reset")!.addEventListener("click", () => {
      if (this.tuneSpeaker) this.setTuning(this.tuneSpeaker, 1, DEFAULT_SENSITIVITY);
      this.renderTuning();
    });
    // The settings form shows the value next to each slider.
    for (const name of ["micGain", "micSensitivity", "systemGain", "systemSensitivity"] as const) {
      this.field(name).addEventListener("input", () => this.renderTuningOutputs());
    }
  }

  private openTuning(speaker: Speaker): void {
    this.tuneSpeaker = speaker;
    const pop = this.el("#tune-popover");
    pop.hidden = false;
    this.renderTuning();
    pop.querySelector<HTMLInputElement>(".tune-gain")!.focus();
  }

  private closeTuning(): void {
    const pop = this.el("#tune-popover");
    if (pop.hidden) return;
    pop.hidden = true;
    // Back to the 🎚 that opened it.
    if (this.tuneSpeaker) this.doc.querySelector<HTMLElement>(`.meter .tune[data-speaker="${this.tuneSpeaker}"]`)?.focus();
  }

  private renderTuning(): void {
    const speaker = this.tuneSpeaker;
    if (!speaker) return;
    const pop = this.el("#tune-popover");
    const gain = pop.querySelector<HTMLInputElement>(".tune-gain")!;
    const sens = pop.querySelector<HTMLInputElement>(".tune-sens")!;
    pop.querySelector(".tune-title")!.textContent = speaker === "me" ? "麥克風（我）" : "系統聲音（對方）";
    gain.max = String(MAX_GAIN[speaker]);
    gain.value = String(gainOf(this.settings, speaker));
    sens.value = String(sensitivityOf(this.settings, speaker));
    pop.querySelector(".tune-gain-value")!.textContent = `${Number(gain.value).toFixed(1)} 倍`;
    pop.querySelector(".tune-sens-value")!.textContent = sens.value;
    // Deepgram does its own speech detection: only the gain applies there.
    const cloud = this.inUse.sttEngine !== "whisper";
    pop.querySelector<HTMLElement>(".tune-whisper-only")!.hidden = !cloud;
    pop.querySelector(".tune-sens-row")!.classList.toggle("inactive", cloud);
  }

  /** Live: the meter follows at once, the backend after a short pause. */
  private setTuning(speaker: Speaker, gain: number, sensitivity: number): void {
    const saved = this.tuneSaved ?? this.settings;
    this.tuneSaved = saved;
    this.settings = { ...this.settings, ...tuningPatch(speaker, gain, sensitivity) };
    delete this.liveThreshold[speaker]; // the detector reports the new one
    this.renderTuning();
    this.renderThresholds();
    if (this.tuneSave) clearTimeout(this.tuneSave);
    this.tuneSave = setTimeout(() => {
      this.tuneSave = null;
      const next = this.settings;
      // Saved values to fall back to if the backend refuses these.
      this.settings = saved;
      this.tuneSaved = null;
      void this.changeSetting(tuningPatch(speaker, gainOf(next, speaker), sensitivityOf(next, speaker))).then(() => {
        this.renderTuning();
        this.renderThresholds();
      });
    }, 250);
  }

  /** Settings as last saved, while a tuning change waits to be saved. */
  private tuneSaved: Settings | null = null;

  private renderThresholds(): void {
    const local = this.inUse.sttEngine === "whisper";
    for (const speaker of ["them", "me"] as const) {
      const line = this.doc.querySelector<HTMLElement>(`.meter[data-speaker="${speaker}"] .threshold`);
      if (!line || !this.settings) continue;
      // Only local Whisper uses this threshold; Deepgram detects speech itself.
      line.hidden = !local;
      line.style.left = `${levelToPct(this.thresholdOf(speaker)).toFixed(0)}%`;
    }
  }

  private renderTuningOutputs(): void {
    const show = (id: string, text: string) => (this.el(id).textContent = text);
    show("#mic-gain-value", `${Number(this.field("micGain").value).toFixed(1)} 倍`);
    show("#mic-sens-value", this.field("micSensitivity").value);
    show("#system-gain-value", `${Number(this.field("systemGain").value).toFixed(1)} 倍`);
    show("#system-sens-value", this.field("systemSensitivity").value);
  }

  // ---- presets & history ----------------------------------------------------

  private fillPresetOptions(select: HTMLSelectElement): void {
    select.replaceChildren(
      ...(Object.entries(PRESETS) as [PromptPreset, (typeof PRESETS)[PromptPreset]][]).map(([id, p]) => {
        const o = this.doc.createElement("option");
        o.value = id;
        o.textContent = p.label;
        o.title = p.description;
        return o;
      }),
    );
  }

  /** Selected Deepgram model name: the select, or the custom text field. */
  private deepgramModelValue(): string {
    const choice = this.field("deepgramModel").value;
    return choice === CUSTOM_MODEL ? this.field("deepgramModelCustom").value.trim() : choice;
  }

  private renderDeepgramModel(): void {
    const deepgram = this.field("sttEngine").value === "deepgram";
    this.el("#deepgram-custom-row").hidden = !deepgram || this.field("deepgramModel").value !== CUSTOM_MODEL;
    const warning = deepgram
      ? compatibilityWarning(this.deepgramModelValue(), this.field("sttLanguage").value)
      : "";
    const box = this.el("#deepgram-warning");
    box.textContent = warning;
    box.hidden = warning === "";
  }

  private renderPresetDescription(): void {
    const id = this.el<HTMLSelectElement>("#settings-preset").value as PromptPreset;
    this.el("#preset-description").textContent = PRESETS[id]?.description ?? "";
  }

  /** Step through earlier answers (-1 = older, +1 = newer). */
  showHistory(step: number): void {
    if (!this.log.length) return;
    const last = this.log.length - 1;
    const current = this.viewIndex ?? last;
    const next = Math.max(0, Math.min(last, current + step));
    this.viewIndex = next === last ? null : next;
    this.showShotButton(this.log[next].screenshot);
    this.showSources(this.log[next].sources);
    this.el("#answer").scrollTop = 0;
    this.showFinishedAnswer(this.log[next].answer, this.log[next].coding);
    this.renderHistoryNav();
  }

  private renderHistoryNav(): void {
    const n = this.log.length;
    const i = this.viewIndex ?? n - 1;
    this.el<HTMLButtonElement>("#btn-prev").disabled = n < 2 || i <= 0;
    this.el<HTMLButtonElement>("#btn-next").disabled = this.viewIndex === null;
    this.el("#history-pos").textContent = n > 1 ? `${i + 1}/${n}` : "";
    const entry = this.log[i];
    this.el("#history-pos").title = entry ? `${entry.time.toLocaleTimeString()} ${entry.label}` : "";
  }

  /** 🖼 in the answer title bar: the screenshot that went with the answer shown (F9.17). */
  private showShotButton(shot: Screenshot | null): void {
    const btn = this.el<HTMLButtonElement>("#btn-shot");
    const img = this.el<HTMLImageElement>("#shot-preview");
    btn.hidden = !shot;
    img.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (shot) img.src = `data:${shot.mediaType};base64,${shot.data}`;
    else img.removeAttribute("src");
  }

  /** Below the answer: the user's own passages it used; click one to read it (#53). */
  private showSources(sources: readonly Snippet[]): void {
    const box = this.el("#sources");
    box.hidden = !sources.length;
    const passage = this.doc.createElement("div");
    passage.className = "source-text";
    passage.hidden = true;
    const buttons = sources.map((s) => {
      const b = this.doc.createElement("button");
      b.type = "button";
      b.className = "source";
      b.textContent = sourceLabel(s);
      b.setAttribute("aria-expanded", "false");
      b.addEventListener("click", () => {
        const open = b.getAttribute("aria-expanded") !== "true";
        for (const other of buttons) other.setAttribute("aria-expanded", String(open && other === b));
        passage.textContent = s.text;
        passage.hidden = !open;
      });
      return b;
    });
    box.replaceChildren(...buttons, passage);
  }

  private toggleShotPreview(): void {
    const img = this.el<HTMLImageElement>("#shot-preview");
    img.hidden = !img.hidden;
    this.el("#btn-shot").setAttribute("aria-expanded", String(!img.hidden));
  }

  private onAutoTrigger(question: string, merged: boolean): void {
    // Never replace an answer the user asked for themselves.
    if (this.running && !this.currentAuto) return;
    const ask = merged ? "對方剛剛連續問了幾個問題，請在同一個回答裡依序全部回答：" : "對方剛剛的問題：";
    void this.run("assist", `${ask}${question}`, true, undefined, question);
  }

  private async copy(text: string, done: string): Promise<void> {
    if (!text.trim()) return;
    try {
      await this.copyText(text);
      this.showBanner(done, "info");
    } catch (e) {
      this.showBanner(`複製失敗：${e}`, "error");
    }
  }

  /** The whole session as Markdown: transcript, then every answer. */
  exportMarkdown(): string {
    const out = ["# 會議記錄", "", "## 逐字稿", ""];
    for (const l of this.store.all()) {
      if (!l.isFinal) continue;
      out.push(`- **${SPEAKER_LABEL[l.speaker]}**：${l.text}`);
      if (l.translation) out.push(`  - 翻譯：${l.translation}`);
    }
    if (this.log.length) {
      out.push("", "## AI 回答", "");
      for (const e of this.log) {
        out.push(`### ${e.time.toLocaleTimeString()} ${e.label}`, "", e.answer, "");
      }
    }
    return out.join("\n").trim() + "\n";
  }

  private applyOpacity(value: number): void {
    this.doc.documentElement.style.setProperty("--panel-alpha", String(value));
    const label = this.doc.querySelector("#opacity-value");
    if (label && this.settings?.theme === "contrast") label.textContent = "（高對比主題固定不透明）";
    else if (label) label.textContent = `${Math.round(value * 100)}%${value < 0.6 ? "（太低時標題列與按鈕的文字可能看不清楚）" : ""}`;
  }

  // ---- transcript ---------------------------------------------------------

  renderTranscript(): void {
    this.recovery.touch();
    const box = this.el("#transcript");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    box.replaceChildren();
    if (this.store.isEmpty()) {
      const p = this.doc.createElement("div");
      p.className = "placeholder";
      const key = this.keyText("toggleListening");
      p.textContent = this.listening ? "聆聽中，等待說話…" : `按 🎙 或 ${key} 開始聆聽，逐字稿會出現在這裡。`;
      box.append(p);
      return;
    }
    let prev: string | null = null;
    for (const line of this.store.all()) {
      const row = this.doc.createElement("div");
      // Consecutive lines from the same speaker read as one block.
      const same = prev === line.speaker ? " same-speaker" : "";
      prev = line.speaker;
      row.className = `line ${line.speaker}${line.isFinal ? "" : " interim"}${same}`;
      const who = this.doc.createElement("span");
      who.className = "who";
      who.textContent = SPEAKER_LABEL[line.speaker];
      const text = this.doc.createElement("span");
      text.className = "text";
      text.textContent = line.text;
      row.append(who, text);
      const pending = !line.translation && this.translator.isPending(line.id);
      if (this.translator.enabled && (line.translation || pending)) {
        const t = this.doc.createElement("span");
        t.className = "translation";
        t.textContent = line.translation ?? "翻譯中…";
        row.append(t);
      }
      box.append(row);
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  /** Stop the current run, including one still waiting for its screenshot. */
  private stopRun(): void {
    this.runGen++;
    this.running = false;
    this.assistant.abort();
    this.answerComplete = true;
    this.setBusy(false);
  }

  /** Clear the conversation; the banner offers undo for 6 seconds (F9.10). */
  clearSession(): void {
    const snapshot = {
      lines: this.store.snapshot(),
      history: this.assistant.snapshot(),
      log: [...this.log],
      answerText: this.answerText,
      answerCoding: this.answerCoding,
      untranslated: this.store.all().filter((l) => this.translator.isPending(l.id)).map((l) => l.id),
    };
    const hadContent = snapshot.lines.length > 0 || snapshot.log.length > 0;
    this.auto.reset();
    this.translator.reset();
    this.runGen++;
    this.running = false;
    this.assistant.clear();
    this.store.clear();
    this.answerText = "";
    this.showSources([]);
    this.log.length = 0;
    this.viewIndex = null;
    this.renderHistoryNav();
    this.setBusy(false);
    this.renderTranscript();
    this.renderAnswerPlaceholder();
    void this.recovery.flush();
    if (hadContent) {
      this.showBanner("已清除對話", "info", false, [
        {
          label: "復原",
          run: () => {
            this.store.restore(snapshot.lines);
            for (const id of snapshot.untranslated) this.translator.add(id);
            this.assistant.restore(snapshot.history);
            this.log.unshift(...snapshot.log);
            this.renderTranscript();
            if (!this.log.length) this.showFinishedAnswer(snapshot.answerText, snapshot.answerCoding);
            if (this.log.length) this.showHistory(0);
          },
        },
      ]);
    }
  }

  // ---- after a crash (#75) --------------------------------------------------

  private offerResume(m: SavedMeeting, savedAt: Date): void {
    const has = [
      ...(m.lines.length ? [`${m.lines.length} 段逐字稿`] : []),
      ...(m.answers.length ? [`${m.answers.length} 則回答`] : []),
    ].join("、");
    const when = savedAt.toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    this.el("#resume-text").textContent = `上次沒有正常結束，留有 ${has}（${when}）。`;
    this.el("#resume").hidden = false;
    this.renderCompact();
  }

  private resume(keep: boolean): void {
    const earlier = this.recovery.decide();
    this.el("#resume").hidden = true;
    this.renderCompact();
    if (!earlier) return;
    if (keep) {
      this.putBack(earlier);
      return;
    }
    void this.recovery.flush();
    this.showBanner("已刪除上一場的內容", "info", false, [{ label: "復原", run: () => this.putBack(earlier) }]);
  }

  private putBack(m: SavedMeeting): void {
    this.store.restoreSaved(m.lines);
    this.assistant.restore(m.memory);
    if (this.listening) this.assistant.dropReports();
    // Screenshots are not saved.
    this.log.unshift(...m.answers.map((a) => ({ ...a, time: new Date(a.time), screenshot: null })));
    if (this.viewIndex !== null) this.viewIndex += m.answers.length;
    this.renderTranscript();
    if (this.log.length && !this.running) this.showHistory(0);
    else this.renderHistoryNav();
  }

  /** One-click fixes offered when Whisper cannot keep up. */
  private slowFixes(): BannerAction[] {
    const fixes: BannerAction[] = [];
    if (this.settings.whisperModel !== "base") {
      fixes.push({ label: "改用 base 模型（最快）", run: () => this.switchWhisperModel("base") });
    }
    fixes.push({
      label: "改用 Deepgram（雲端、即時）",
      run: async () => {
        if ((await this.backend.secretStatus()).deepgram === "missing") {
          this.showBanner("請先在設定 → 金鑰填入 Deepgram 金鑰（console.deepgram.com 可免費試用）", "error", true);
          await this.openSettings();
          return;
        }
        if (await this.changeSetting({ sttEngine: "deepgram" })) await this.restartListening();
      },
    });
    return fixes;
  }

  /** Download the model if needed, switch to it and restart listening. */
  async switchWhisperModel(model: Settings["whisperModel"]): Promise<void> {
    try {
      const installed = (await this.backend.whisperModels()).find((m) => m.id === model)?.installed;
      if (!installed) {
        this.showBanner(`正在下載 ${model} 模型…`, "info", true);
        await this.backend.downloadModel(model);
      }
      if (await this.changeSetting({ whisperModel: model })) {
        await this.restartListening();
        this.showBanner(`已改用 ${model} 模型`, "info");
      }
    } catch (e) {
      this.showBanner(`改用 ${model} 模型失敗：${e}`, "error");
    }
  }

  /** ↻: stop and start capture + speech recognition, keeping the transcript. Not listening: start. */
  private async restartListening({ fresh = false } = {}): Promise<void> {
    if (this.restarting) return;
    if (!this.listening) return this.toggleListening();
    this.restarting = true;
    this.renderStatus();
    try {
      await this.backend.stopListening();
      if (this.settings.sttEngine === "whisper") this.showLoadingBanner();
      await this.backend.startListening(this.mock.isOpen, fresh);
    } catch (e) {
      this.showBanner(String(e), "error");
    } finally {
      this.restarting = false;
      this.renderStatus();
    }
  }

  private restarting = false;

  /** Stays until the model is ready (connected), speech arrives or listening stops. */
  private showLoadingBanner(): void {
    this.showBanner("正在載入本機 Whisper 模型，第一次可能要幾秒鐘…", "info", true);
    this.loadingBanner = true;
  }

  async toggleListening(): Promise<void> {
    try {
      if (this.listening) await this.backend.stopListening();
      else {
        await this.mock.released;
        if (this.settings.sttEngine === "whisper") this.showLoadingBanner();
        await this.backend.startListening();
      }
    } catch (e) {
      this.showBanner(String(e), "error");
    }
  }

  // ---- answers ------------------------------------------------------------

  private renderAnswerPlaceholder(): void {
    const key = this.keyText("assist");
    this.el("#answer").innerHTML = "";
    const p = this.doc.createElement("div");
    p.className = "placeholder";
    p.dataset.start = "";
    p.textContent = `按「回答」${this.keyWorks("assist") ? `或 ${key}` : `（聆聽中也可以按 ${key}）`}，AI 會看${this.lookedAt()}，給你現在可以說的回答。`;
    this.el("#answer").append(p);
  }

  private copyButton(label: string, copy?: string): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "copy-code";
    btn.textContent = label;
    if (copy !== undefined) btn.dataset.copy = copy;
    return btn;
  }

  /**
   * Code stays inside the answer (UX §9.2b): every block gets a copy button;
   * a diff shows removed / added lines and copies only the new ones (§9.2c).
   */
  private decorateCode(box: HTMLElement): void {
    for (const pre of box.querySelectorAll("pre")) {
      const code = pre.querySelector("code");
      if (code && /\blanguage-diff\b/.test(code.className)) {
        const source = code.textContent ?? "";
        code.replaceChildren(
          ...source.replace(/\n$/, "").split("\n").map((line) => {
            const span = this.doc.createElement("span");
            span.className = `diff-${diffLineKind(line)}`;
            span.textContent = `${line}\n`;
            return span;
          }),
        );
        pre.append(this.copyButton("複製新的行", addedLines(source)));
      } else {
        pre.append(this.copyButton("複製"));
      }
    }
  }

  /** The answer as fixed sections (思路 / 程式碼 / 複雜度 / 測試), UX §9.2c. */
  private renderSections(box: HTMLElement, text: string): void {
    const wrap = this.doc.createElement("div");
    wrap.className = "coding";
    for (const sec of splitSections(text)) {
      const el = this.doc.createElement("section");
      el.className = `sec sec-${sec.key}`;
      const label = this.doc.createElement("div");
      label.className = "sec-label";
      // The note in brackets matters ("改成（取代第 4–5 行）"); the name is shown in Chinese.
      const note = /[（(].*[)）]\s*$/.exec(sec.title)?.[0] ?? "";
      label.textContent = SECTION_LABEL[sec.key] + note;
      const body = this.doc.createElement("div");
      body.className = "sec-body";
      body.innerHTML = renderMarkdown(sec.body);
      // Narrow window: only the first bold line of the approach stays pinned.
      if (sec.key === "approach" || sec.key === "problem") {
        const first = body.firstElementChild;
        if (first?.tagName === "P") first.classList.add("say", sec.key === "approach" ? "pin" : "lead");
      }
      if (sec.key === "approach" && body.querySelector(".pin")) {
        // The pinned line is a direct child of .coding, so it stays at the top
        // of the whole answer while scrolling (sticky only sticks within its parent).
        const pin = this.doc.createElement("div");
        pin.className = "sec sec-lead pin";
        const say = body.querySelector(".pin")!;
        say.classList.remove("pin");
        pin.append(label, say);
        wrap.append(pin);
        if (body.childElementCount) {
          el.append(body);
          wrap.append(el);
        }
        continue;
      }
      el.append(label, body);
      wrap.append(el);
    }
    box.replaceChildren(wrap);
  }

  private renderAnswer(): void {
    if (this.renderPending) return;
    this.renderPending = true;
    this.schedule(() => {
      this.renderPending = false;
      const box = this.el("#answer");
      // Decided at the first complete line and never changed (no reflow while streaming).
      // Only technical-interview answers and questions get the section layout.
      this.answerLayout ??= this.answerCoding ? decideLayout(this.answerText, this.answerComplete) : "markdown";
      if (this.answerLayout === "sections") this.renderSections(box, this.answerText);
      else box.innerHTML = renderMarkdown(this.answerText);
      this.decorateCode(box);
      // After the meeting only: nothing to press while it is on (UX §9).
      if (this.answerComplete && !this.listening) this.reportButtons.attach(box, this.answerText);
      this.renderCompact();
      // The first text of a new answer is now in the page: time it (#36).
      if (this.latencyRun !== null && this.answerText) {
        this.latency.rendered(this.latencyRun);
        this.latencyRun = null;
        this.renderDiagnostics();
      }
    });
  }

  /** Show a finished answer (history, restore). */
  private showFinishedAnswer(text: string, coding: boolean): void {
    this.answerText = text;
    this.answerCoding = coding;
    this.answerComplete = true;
    this.answerLayout = null;
    this.renderAnswer();
  }

  private setBusy(busy: boolean): void {
    this.el("#btn-stop").hidden = !busy;
    this.el("#answer").classList.toggle("streaming", busy);
    this.renderCompact();
  }

  private captureWarned = false;

  /** What the AI looks at, for the texts of the main view. */
  private screenName(): string {
    const id = this.settings?.captureMonitor;
    return id ? `「${monitorName(id)}」的畫面` : "畫面";
  }

  /** 回答, auto answers and typed questions attach the screen when the mode says so (UX §9.3). */
  private async screenshotFor(mode: Mode): Promise<Screenshot | null> {
    const wanted = (mode === "assist" || mode === "ask") && modeState(this.settings).attachScreen;
    if (!wanted) return null;
    try {
      const shot = await this.backend.captureScreen();
      this.captureWarned = false;
      return shot;
    } catch (e) {
      // The answer still works from the transcript alone. A chosen monitor
      // that is gone needs the user (#24): say so once, not at every answer.
      if (this.settings.captureMonitor && !this.captureWarned) {
        this.captureWarned = true;
        this.showBanner(`這次沒有附上畫面：${e}`, "error");
      }
      return null;
    }
  }

  /** Passages from the user's files (#52) and own answers (#114) that fit a question; picked on this computer. */
  private async knowledgeFor(mode: Mode, topic?: string): Promise<{ knowledge: Snippet[]; ownAnswers: OwnAnswer[] }> {
    const question = topic?.trim() || (mode === "assist" ? this.store.lastFinal("them") : "");
    if ((mode !== "assist" && mode !== "ask") || !question) return { knowledge: [], ownAnswers: [] };
    // The answer still works without them.
    const [knowledge, ownAnswers] = await Promise.all([
      this.backend.knowledgeSearch(question).catch(() => []),
      this.backend.answersSearch(question).catch(() => []),
    ]);
    return { knowledge, ownAnswers };
  }

  /**
   * Rewrite the answer on screen shorter / longer (#65): same question, same
   * screenshot (no new capture); the previous answer is in the conversation.
   */
  async rewrite(direction: "shorter" | "longer"): Promise<void> {
    // The answer on screen, which may be an older one (`,` / `.` browsing).
    const entry = this.log[this.viewIndex ?? this.log.length - 1];
    if (!entry) {
      this.showBanner(`還沒有回答可以${direction === "shorter" ? "改短" : "展開"}`, "info");
      return;
    }
    const original = entry.label.replace(/^(改短|展開)｜/, "");
    await this.run("ask", undefined, false, {
      screenshot: entry.screenshot ?? null,
      label: `${direction === "shorter" ? "改短" : "展開"}｜${original}`,
      coding: entry.coding,
      knowledge: entry.knowledge,
      sources: entry.sources,
      rewrite: { direction, answer: entry.answer, label: original, coding: entry.coding },
    });
  }

  /** Report on the whole meeting (#18): questions, what I said, what to improve. */
  async createReport(): Promise<void> {
    const lines = this.store.snapshot();
    if (!lines.length) {
      this.showBanner("還沒有逐字稿，無法產生報告。", "info");
      return;
    }
    await this.run("report");
  }

  // ---- mock interview (#19) -------------------------------------------------

  private async openMock(): Promise<void> {
    // A resume just imported or typed counts, also without 儲存.
    const userContext = this.field("userContext").value;
    const customPrompt = this.field("customPrompt").value;
    if (userContext !== this.settings.userContext || customPrompt !== this.settings.customPrompt) {
      if (!(await this.changeSetting({ userContext, customPrompt }))) return;
    }
    this.auto.cancel();
    this.stopRun();
    this.unsaved.delete("userContext");
    this.unsaved.delete("customPrompt");
    this.hideBanner();
    this.closeSettings();
    await this.mock.open();
  }

  private async renderPractice(): Promise<void> {
    const n = (await this.practice.all()).length;
    this.el("#practice").hidden = !n;
    this.el("#practice-count").textContent = `已記下 ${n} 題沒答好的，下次用同一個模式練習時會先出。`;
  }

  private async startMicOnly(): Promise<boolean> {
    try {
      if (this.settings.sttEngine === "whisper") this.showLoadingBanner();
      await this.backend.startListening(true);
      return true;
    } catch (e) {
      this.showBanner(String(e), "error");
      return false;
    }
  }

  /** The same report as after a meeting (#18), about the practice alone. */
  private async practiceReport(turns: readonly PracticeTurn[]): Promise<void> {
    const lines = new TranscriptStore();
    const say = (speaker: Speaker, text: string) => lines.apply({ speaker, text, isFinal: true, start: 0, duration: 0 });
    for (const t of turns) {
      say("them", t.question);
      say("me", t.answer);
    }
    await this.run("report", undefined, false, { screenshot: null, label: "模擬練習報告", coding: false, practice: lines });
  }

  /** Run one AI request and stream it into the answer box. */
  async run(
    mode: Mode,
    question?: string,
    auto = false,
    reuse?: { screenshot: Screenshot | null; label: string; coding: boolean; rewrite?: RewriteTarget; knowledge?: readonly Snippet[]; sources?: readonly Snippet[]; practice?: TranscriptStore },
    /** What to look up in the knowledge base, when it is not `question` or the last thing said. */
    topic?: string,
  ): Promise<void> {
    if (!auto) this.auto.manual(); // a manual request wins over a pending auto answer
    const gen = ++this.runGen;
    const current = () => gen === this.runGen;
    this.currentAuto = auto;
    this.running = true;
    this.viewIndex = null;
    this.hideBanner();
    // An automatic answer waits in the main view: someone may be typing in the settings.
    if (!auto) this.closeSettings();
    this.answerText = "";
    this.answerComplete = false;
    this.answerLayout = null;
    this.answerCoding = reuse ? reuse.coding : this.settings.promptPreset === "coding" && (mode === "assist" || mode === "ask");
    const box = this.el("#answer");
    const label = reuse?.label ?? (auto ? "自動回答" : MODE_LABEL[mode]);
    // Answers stay anchored at the top: the first lines are the ones to say.
    box.scrollTop = 0;
    box.innerHTML = `<div class="placeholder">${label}：思考中…</div>`;
    this.showSources([]);
    this.setBusy(true);
    // A report is not an answer someone waits for: keep it out of the latency figures.
    const lat = mode === "report" ? null : this.latency.start(auto ? "auto" : "manual");
    this.latencyRun = lat;
    try {
      const [screenshot, { knowledge, ownAnswers }] = await Promise.all([
        reuse ? reuse.screenshot : this.screenshotFor(mode),
        reuse ? { knowledge: reuse.knowledge ?? [], ownAnswers: [] } : this.knowledgeFor(mode, topic ?? question),
      ]);
      if (!current()) return; // a newer run (or stop) arrived while capturing
      this.showShotButton(screenshot);
      const citeSources = this.settings.showSources && knowledge.length > 0;
      const practice = !!reuse?.practice;
      const said = reuse?.practice ?? this.store;
      const report = mode === "report" ? { ...reportInput(said.snapshot(), this.settings.promptPreset, new Date()), practice } : undefined;
      const { earlier, recent: transcript } = report
        ? { earlier: [], recent: said.recentText(REPORT_TRANSCRIPT_CHARS) }
        : this.store.promptParts(this.settings.transcriptContextChars);
      // A rewrite is about the shown answer, not whatever was said since.
      const asked = reuse?.rewrite ? undefined : this.store.lastFinal("them");
      const rewrite = reuse?.rewrite;
      let raw = "";
      const result = await this.assistant.ask({ mode, question, transcript, earlier, screenshot, asked, knowledge, ownAnswers, citeSources, rewrite, report, standalone: practice }, this.settings, {
        onText: (delta) => {
          if (!current()) return;
          if (lat !== null) this.latency.firstToken(lat);
          raw += delta;
          if (auto && this.settingsOpen && !this.answerWaiting) {
            this.answerWaiting = true;
            this.renderStatus();
          }
          this.answerText = citeSources ? splitSources(raw).text : raw;
          this.renderAnswer();
        },
      });
      if (result === null || !current()) return; // superseded or stopped
      this.answerText = result.text;
      if (report && !practice && result.text) this.answerText += reportSources(this.log.flatMap((e) => e.knowledge));
      const used = cited(result.sources ?? [], knowledge);
      const sources = used.length ? used : (reuse?.sources ?? []);
      this.answerComplete = true;
      if (result.notice) this.answerText += `\n\n> ⚠ ${result.notice}`;
      if (!this.answerText.trim()) this.answerText = "（沒有回答內容）";
      else this.log.push({ time: new Date(), label: question && !reuse ? `${label}｜${question}` : label, answer: this.answerText, screenshot, coding: this.answerCoding, knowledge, sources });
      this.recovery.touch();
      // The questions that went badly come first in the next mock interview (#79).
      if (report && !result.notice) {
        void this.practice.add(reportAnswers(this.answerText).filter((q) => q.weak).map((q) => ({ question: q.question, reason: q.weak, preset: report.preset })));
      }
      this.showSources(sources);
      this.renderHistoryNav();
      this.renderAnswer();
      this.setBusy(false);
    } catch (e) {
      if (!current()) return;
      this.setBusy(false);
      box.innerHTML = "";
      const err = this.doc.createElement("div");
      err.className = "error";
      err.textContent = e instanceof Error ? e.message : String(e);
      box.append(err);
    } finally {
      if (current()) {
        this.running = false;
        this.renderCompact(); // the light, and the height may shrink again
      }
    }
  }

  // ---- settings -----------------------------------------------------------

  private get form(): HTMLFormElement {
    return this.el<HTMLFormElement>("#settings-form");
  }

  private get settingsOpen(): boolean {
    return !this.el("#settings-view").hidden;
  }

  /** An automatic answer came while the settings hide the main view. */
  private answerWaiting = false;

  /** Fields changed in the form and not saved yet. */
  private readonly unsaved = new Set<string>();

  async openSettings(): Promise<void> {
    if (this.settingsOpen) return; // filling the form again would drop what was typed
    // Tray "設定" while the wizard is open: leave the wizard (nothing written).
    await this.wizard.close(false);
    void this.mock.close(); // releases the microphone, which can wait for a loading model
    const [keys, models] = await Promise.all([this.backend.secretStatus(), this.backend.whisperModels()]);
    this.fillForm(this.settings, models);
    void this.loadDevices(false);
    void this.knowledge.refresh();
    void this.bank.refresh();
    void this.renderPractice();
    this.el("#anthropic-status").textContent = SOURCE_LABEL[keys.anthropic];
    this.el("#deepgram-status").textContent = SOURCE_LABEL[keys.deepgram];
    this.el("#proxy-status").textContent = SOURCE_LABEL[keys.proxy];
    this.el("#settings-error").hidden = true;
    void this.backend.appVersion().then(
      (v) => (this.el("#app-version").textContent = `版本 ${v}`),
      () => {},
    );
    this.renderDiagnostics();
    this.showSettingsView();
  }

  private showSettingsView(): void {
    this.el("#main-view").hidden = true;
    this.el("#settings-view").hidden = false;
  }

  // ---- diagnostics: latency (#36) ------------------------------------------

  private renderDiagnostics(): void {
    this.renderUsage();
    const sum = this.latency.summary();
    const secs = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(2)} 秒`);
    const rows = SEGMENTS.map((k) => {
      const tr = this.doc.createElement("tr");
      if (k === "total") tr.className = "total";
      for (const text of [SEGMENT_LABEL[k], String(sum[k].n), secs(sum[k].p50), secs(sum[k].p95)]) {
        const td = this.doc.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    });
    if (sum.rtf.n) {
      const tr = this.doc.createElement("tr");
      const x = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}×`);
      for (const text of ["Whisper 即時倍率（越小越快）", String(sum.rtf.n), x(sum.rtf.p50), x(sum.rtf.p95)]) {
        const td = this.doc.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      rows.push(tr);
    }
    this.el("#latency-table tbody").replaceChildren(...rows);
    const env = this.diagnosticsEnv();
    this.el("#latency-env").textContent =
      `語音辨識：${env.sttEngine === "whisper" ? `本機 Whisper ${env.sttModel}${env.sttBackend ? `（${env.sttBackend}）` : ""}` : `Deepgram ${env.sttModel}`}` +
      ` · AI：${llmLabel(this.settings)}`;
  }

  /** Tokens and estimated cost (#67); only here, never on the meeting screen. */
  private renderUsage(): void {
    const { meeting, total } = this.assistant.usage;
    const n = (v: number) => v.toLocaleString("en-US");
    const usd = (v: number) => `US$${v.toFixed(v < 0.1 ? 4 : 2)}`;
    const rows: Array<[string, (t: UsageTotals) => string]> = [
      ["回答次數（命中快取）", (t) => `${n(t.requests)}（${n(t.cacheHits)}）`],
      ["輸入 token（未快取）", (t) => n(t.input)],
      ["寫入快取 token", (t) => n(t.cacheWrite)],
      ["讀取快取 token", (t) => n(t.cacheRead)],
      ["輸出 token", (t) => n(t.output)],
      ["估計費用", (t) => usd(t.costUsd)],
    ];
    this.el("#usage-table tbody").replaceChildren(
      ...rows.map(([label, value], i) => {
        const tr = this.doc.createElement("tr");
        if (i === rows.length - 1) tr.className = "total";
        for (const text of [label, value(meeting), value(total)]) {
          const td = this.doc.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        return tr;
      }),
    );
    const notes = [`單價為 ${PRICE_DATE} 的 Anthropic 定價，實際金額以 Anthropic Console 為準。`];
    if (total.incomplete) notes.push(`有 ${total.incomplete} 次回答中途停止，輸出沒有算完整，費用會偏低。`);
    if (total.unpriced) notes.push(`有 ${total.unpriced} 次由沒有單價資料的模型回答，沒算進費用。`);
    this.el("#usage-note").textContent = notes.join("");
  }

  /** Settings that explain the numbers. Never keys, transcript or background text. */
  private diagnosticsEnv(): Record<string, string | number | boolean | null> {
    const s = this.inUse;
    return {
      sttEngine: s.sttEngine,
      sttModel: s.sttEngine === "whisper" ? s.whisperModel : s.deepgramModel,
      sttBackend: s.sttEngine === "whisper" ? this.sttBackend || null : null,
      sttLanguage: s.sttLanguage,
      llmModel: s.llmModel,
      llmEffort: s.llmEffort,
      autoAnswerDelayMs: s.autoAnswerDelayMs,
      mode: s.promptPreset,
      attachScreen: modeState(s).attachScreen,
    };
  }

  private async diagnostics(): Promise<string> {
    const version = await this.backend.appVersion().catch(() => "?");
    return diagnosticsJson(this.latency, { appVersion: version, ...this.diagnosticsEnv() }, this.assistant.usage.export());
  }

  private async exportDiagnostics(): Promise<void> {
    await this.copy(await this.diagnostics(), "已複製診斷資料");
  }

  /** Log, settings and devices as a zip in the Downloads folder (#39). */
  private async exportLog(): Promise<void> {
    const button = this.el<HTMLButtonElement>("#btn-export-log");
    button.disabled = true;
    try {
      const path = await this.backend.exportDiagnostics(fileStamp(new Date()), await this.diagnostics());
      this.showBanner(`診斷資料已存到 ${path}`, "info");
    } catch (e) {
      this.showBanner(String(e), "error");
    } finally {
      button.disabled = false;
    }
  }

  closeSettings(): void {
    // Leaving while a hotkey field is focused: blur it so the hotkeys come back.
    const active = this.doc.activeElement;
    if (active instanceof HTMLElement && active.closest("#hotkey-fields")) active.blur();
    this.el("#settings-view").hidden = true;
    this.el("#main-view").hidden = false;
    this.applyAppearance(this.settings);
    if (this.answerWaiting) {
      this.answerWaiting = false;
      this.renderStatus();
    }
    if (!this.unsaved.size) return;
    this.unsaved.clear();
    this.showBanner("剛才改的設定沒有儲存。", "info", false, [
      {
        label: "儲存",
        run: async () => {
          this.showSettingsView(); // the form still has them; an error shows there
          await this.saveSettings();
        },
      },
    ]);
  }

  private importKind: ImportKind = "resume";

  private pickImport(kind: ImportKind): void {
    this.importKind = kind;
    const input = this.el<HTMLInputElement>("#import-file");
    input.value = "";
    input.click();
  }

  /** Reads the picked file locally and puts its text into 背景資料 (#16); saved with 儲存. */
  async importPicked(): Promise<void> {
    const file = this.el<HTMLInputElement>("#import-file").files?.[0];
    if (!file) return;
    const kind = this.importKind;
    const status = this.el("#import-status");
    const show = (text: string, error = false) => {
      status.textContent = text;
      status.classList.toggle("error", error);
      status.classList.toggle("muted", !error);
    };
    const ext = importExtension(file.name);
    if (!ext) return show("只支援 PDF、Word（.docx）、TXT、MD 檔", true);
    // Checked here too, so a huge file is never read into memory.
    if (file.size > MAX_FILE_BYTES) return show("檔案超過 20 MB", true);
    show(`讀取 ${file.name}…`);
    try {
      const doc = await this.backend.extractDocument(ext, new Uint8Array(await file.arrayBuffer()));
      const field = this.field("userContext");
      const merged = mergeImported(field.value, kind, file.name, doc.text);
      if (merged.length > MAX_CONTEXT_CHARS) {
        return show(`加進來會超過背景資料上限 ${MAX_CONTEXT_CHARS.toLocaleString()} 字，請先刪掉一些內容`, true);
      }
      field.value = merged;
      this.unsaved.add("userContext");
      const pages = doc.pages ? `${doc.pages} 頁、` : "";
      const cut = doc.truncated ? "（太長，只取前 20,000 字）" : "";
      show(`已匯入${IMPORT_LABEL[kind]}「${file.name}」：${pages}${doc.text.length.toLocaleString()} 字${cut}。可以直接修改，按「儲存」生效。`);
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), true);
    }
  }

  private field(name: string): HTMLInputElement {
    const f = this.form.elements.namedItem(name);
    if (!f) throw new Error(`missing field ${name}`);
    return f as HTMLInputElement;
  }

  fillForm(s: Settings, models: ModelStatus[]): void {
    const select = this.el<HTMLSelectElement>("#whisper-model");
    select.replaceChildren(
      ...models.map((m) => {
        const o = this.doc.createElement("option");
        o.value = m.id;
        o.textContent = `${m.label}${m.installed ? " ✓ 已下載" : ""}`;
        return o;
      }),
    );
    this.showFields(s, new Set(Object.keys(s)));
    this.fillMonitors([], s.captureMonitor);
    void this.loadMonitors();
    this.applyOpacity(s.opacity);
    this.unsaved.clear();
    this.fillHotkeys(s);
    (this.el<HTMLInputElement>("#key-anthropic")).value = "";
    (this.el<HTMLInputElement>("#key-deepgram")).value = "";
    this.el<HTMLInputElement>("#key-proxy").value = "";
  }

  /** One row per action: the keys, "只在聆聽中", and the live check (UX §9.2a). */
  private fillHotkeys(s: Settings): void {
    const hk = this.el("#hotkey-fields");
    hk.replaceChildren();
    for (const [action, label] of Object.entries(HOTKEY_LABELS) as [HotkeyAction, string][]) {
      const row = this.doc.createElement("div");
      row.className = "hotkey-row";
      row.dataset.action = action;
      const name = this.doc.createElement("span");
      name.className = "hotkey-name";
      name.textContent = label;
      const input = this.doc.createElement("input");
      input.name = `hotkey.${action}`;
      input.setAttribute("aria-label", label);
      input.value = s.hotkeys[action] ?? DEFAULT_HOTKEYS[action];
      input.addEventListener("keydown", (e) => {
        const combo = acceleratorFromEvent(e);
        if (!combo) return; // plain typing still edits the text
        e.preventDefault();
        input.value = combo;
        this.unsaved.add(input.name);
        this.renderHotkeyChecks();
      });
      input.addEventListener("input", () => this.renderHotkeyChecks());
      // While recording, the global hotkeys would catch the combo first.
      input.addEventListener("focus", () => void this.backend.setHotkeysSuspended(true).catch(() => {}));
      input.addEventListener("blur", () => void this.backend.setHotkeysSuspended(false).catch(() => {}));
      const scope = this.doc.createElement("label");
      scope.className = "check hotkey-scope";
      const box = this.doc.createElement("input");
      box.type = "checkbox";
      box.name = `hotkeyScope.${action}`;
      box.checked = listeningOnly(s, action);
      if (action === "toggleListening") {
        // Always on: otherwise listening could never be started by key.
        box.disabled = true;
        scope.title = "固定常駐，否則就不能用快捷鍵開始聆聽";
      }
      scope.append(box, "只在聆聽中");
      const check = this.doc.createElement("span");
      check.className = "hotkey-check";
      row.append(name, input, scope, check);
      hk.append(row);
    }
    this.renderHotkeyChecks();
  }

  /** Red: same keys as another action (refused). Yellow: a known shortcut of another tool (allowed). */
  private renderHotkeyChecks(): void {
    const hotkeys = { ...DEFAULT_HOTKEYS };
    for (const action of Object.keys(HOTKEY_LABELS) as HotkeyAction[]) {
      const f = this.form.elements.namedItem(`hotkey.${action}`) as HTMLInputElement | null;
      if (f) hotkeys[action] = f.value.trim();
    }
    const checks = checkHotkeys(hotkeys);
    for (const row of this.doc.querySelectorAll<HTMLElement>("#hotkey-fields .hotkey-row")) {
      const action = row.dataset.action as HotkeyAction;
      const c = checks[action];
      const out = row.querySelector<HTMLElement>(".hotkey-check")!;
      row.classList.toggle("dup", !!c?.duplicateOf);
      row.classList.toggle("conflict", !c?.duplicateOf && !!c?.conflictWith);
      out.textContent = c?.duplicateOf
        ? `和「${HOTKEY_LABELS[c.duplicateOf]}」重複`
        : c?.conflictWith
          ? `和 ${c.conflictWith} 的預設鍵相同`
          : "";
    }
  }

  readForm(): Settings {
    const hotkeys = { ...this.settings.hotkeys };
    const hotkeysListeningOnly: Settings["hotkeysListeningOnly"] = {};
    for (const action of Object.keys(HOTKEY_LABELS) as HotkeyAction[]) {
      hotkeys[action] = this.field(`hotkey.${action}`).value.trim();
      const only = this.field(`hotkeyScope.${action}`).checked;
      // Store only what differs from the action's default.
      if (action !== "toggleListening" && only !== listeningOnly({ hotkeysListeningOnly: {} }, action)) {
        hotkeysListeningOnly[action] = only;
      }
    }
    return {
      ...this.settings,
      sttEngine: this.field("sttEngine").value as Settings["sttEngine"],
      sttLanguage: this.field("sttLanguage").value,
      deepgramModel: this.deepgramModelValue(),
      whisperModel: this.field("whisperModel").value as Settings["whisperModel"],
      captureMic: this.field("captureMic").checked,
      whisperGpu: this.field("whisperGpu").checked,
      micGain: Number(this.field("micGain").value),
      micSensitivity: Number(this.field("micSensitivity").value),
      systemGain: Number(this.field("systemGain").value),
      systemSensitivity: Number(this.field("systemSensitivity").value),
      outputDevice: this.field("outputDevice").value,
      inputDevice: this.field("inputDevice").value,
      promptPreset: this.field("promptPreset").value as PromptPreset,
      customPrompt: this.field("customPrompt").value,
      stealth: this.field("stealth").checked,
      hideTrayInStealth: this.field("hideTrayInStealth").checked,
      llmModel: this.field("llmModel").value,
      llmEffort: this.field("llmEffort").value as Settings["llmEffort"],
      answerLanguage: this.field("answerLanguage").value.trim(),
      userNames: this.field("userNames").value.trim(),
      transcriptContextChars: Number(this.field("transcriptContextChars").value),
      userContext: this.field("userContext").value,
      opacity: Number(this.field("opacity").value),
      autoAnswer: this.field("autoAnswer").checked,
      autoAnswerDelayMs: Number(this.field("autoAnswerDelayMs").value),
      autoAnswerSecondOpinion: this.field("autoAnswerSecondOpinion").checked,
      showSources: this.field("showSources").checked,
      translate: this.field("translate").checked,
      translateTo: this.field("translateTo").value,
      captureMonitor: this.field("captureMonitor").value,
      wakeWord: this.field("wakeWord").value.trim(),
      theme: this.field("theme").value as Settings["theme"],
      logLevel: this.field("logLevel").value as Settings["logLevel"],
      fontSize: Number(this.field("fontSize").value),
      transcriptFontSize: Number(this.field("transcriptFontSize").value),
      proxy: this.field("proxy").value.trim(),
      anthropicWorkspaceId: this.field("anthropicWorkspaceId").value.trim(),
      hotkeys,
      hotkeysListeningOnly,
    };
  }

  async saveSettings(): Promise<boolean> {
    const errBox = this.el("#settings-error");
    errBox.hidden = true;
    const next = this.readForm();
    try {
      for (const name of ["anthropic", "deepgram"] as const) {
        const input = this.el<HTMLInputElement>(`#key-${name}`);
        if (input.value.trim()) await this.backend.setSecret(name, input.value.trim());
      }
      const proxyPassword = this.el<HTMLInputElement>("#key-proxy").value; // spaces may be part of it
      if (proxyPassword) {
        if (!/^http:\/\/[^@/]+@/i.test(next.proxy)) throw "Proxy 要密碼時，網址要有帳號：http://帳號@主機:連接埠";
        await this.backend.setSecret("proxy", proxyPassword);
      }
      const warning = await this.backend.saveSettings(next);
      this.settings = next;
      this.settingsApplied(new Set());
      this.unsaved.clear();
      this.closeSettings();
      this.hideBanner();
      // A taken hotkey matters more than the restart hint, and must stay until read.
      if (warning) this.showBanner(warning, "error");
      else if (this.listening && this.session && SESSION_KEYS.some((k) => next[k] !== this.session![k])) {
        this.showBanner("聲音與語音辨識的變更，重新聽之後才會生效。", "info", true, [
          { label: "現在重新聽", run: () => this.restartListening() },
        ]);
      }
      return true;
    } catch (e) {
      errBox.textContent = String(e);
      errBox.hidden = false;
      return false;
    }
  }

  /** Fill the device pickers; the saved choice stays selectable even when unplugged. */
  async loadDevices(force: boolean): Promise<void> {
    try {
      if (force || !this.devices) this.devices = await this.backend.audioDevices();
    } catch (e) {
      this.showBanner(`無法列出音訊裝置：${e}`, "error");
      return;
    }
    this.fillDevices(false);
  }

  /** `fromSettings`: select the saved devices (form just opened) instead of the current picks. */
  private fillDevices(fromSettings: boolean): void {
    const d = this.devices ?? { outputs: [], inputs: [], defaultOutput: null, defaultInput: null };
    const fill = (sel: string, names: string[], def: string | null, saved: string) => {
      const select = this.el<HTMLSelectElement>(sel);
      const keep = fromSettings || !select.options.length ? saved : select.value;
      const opts: [string, string][] = [["", `Windows 預設${def ? `（${def}）` : ""}`], ...names.map((n): [string, string] => [n, n])];
      if (keep && !names.includes(keep)) opts.push([keep, `${keep}（目前未連接）`]);
      select.replaceChildren(
        ...opts.map(([value, label]) => {
          const o = this.doc.createElement("option");
          o.value = value;
          o.textContent = label;
          return o;
        }),
      );
      select.value = keep;
    };
    fill("#output-device", d.outputs, d.defaultOutput, this.settings.outputDevice);
    fill("#input-device", d.inputs, d.defaultInput, this.settings.inputDevice);
  }

  /** The saved monitor stays selectable when it is unplugged (#24). */
  private fillMonitors(monitors: MonitorOption[], keep: string): void {
    const select = this.el<HTMLSelectElement>("#capture-monitor");
    const opts = [{ id: "", label: "這個視窗所在的螢幕" }, ...monitors];
    if (keep) keep = monitors.find((m) => monitorPath(m.id) === monitorPath(keep))?.id ?? keep;
    if (!opts.some((o) => o.id === keep)) opts.push({ id: keep, label: monitors.length ? `${monitorName(keep)}（目前未連接）` : monitorName(keep) });
    select.replaceChildren(
      ...opts.map(({ id, label }) => {
        const o = this.doc.createElement("option");
        o.value = id;
        o.textContent = label;
        return o;
      }),
    );
    select.value = keep;
  }

  private async loadMonitors(): Promise<void> {
    try {
      this.fillMonitors(await this.backend.monitors(), this.field("captureMonitor").value);
    } catch {
      // The list keeps "這個視窗所在的螢幕" and the saved choice.
    }
  }

  private async testKey(): Promise<void> {
    const status = this.el("#test-key-status");
    const typed = this.el<HTMLInputElement>("#key-anthropic").value.trim();
    status.textContent = "測試中…";
    try {
      const name = await this.assistant.testKey(this.readForm(), typed || undefined);
      status.textContent = `✓ 金鑰可用（${name}）${typed ? "，記得按儲存" : ""}`;
    } catch (e) {
      status.textContent = `✗ ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private async clearKey(name: SecretName): Promise<void> {
    try {
      const status = await this.backend.setSecret(name, "");
      this.el(`#${name}-status`).textContent = SOURCE_LABEL[status[name]];
    } catch (e) {
      this.showBanner(String(e), "error");
    }
  }

  private async downloadSelectedModel(): Promise<void> {
    const model = this.field("whisperModel").value as Settings["whisperModel"];
    const status = this.el("#download-status");
    this.el("#btn-download").hidden = true;
    this.el("#btn-cancel-download").hidden = false;
    status.textContent = "開始下載…";
    try {
      await this.backend.downloadModel(model);
      status.textContent = "下載完成，已驗證檔案。";
      this.fillWhisperOptions(await this.backend.whisperModels(), model);
    } catch (e) {
      status.textContent = String(e);
    } finally {
      this.el("#btn-download").hidden = false;
      this.el("#btn-cancel-download").hidden = true;
    }
  }

  private fillWhisperOptions(models: ModelStatus[], selected: string): void {
    const select = this.el<HTMLSelectElement>("#whisper-model");
    for (const o of Array.from(select.options)) {
      const m = models.find((x) => x.id === o.value);
      if (m) o.textContent = `${m.label}${m.installed ? " ✓ 已下載" : ""}`;
    }
    select.value = selected;
  }

  private onDownloadProgress(p: DownloadProgress): void {
    const status = this.doc.querySelector("#download-status");
    if (!status) return;
    const mb = (n: number) => (n / 1_048_576).toFixed(0);
    status.textContent = p.total
      ? `下載中 ${mb(p.done)} / ${mb(p.total)} MB（${Math.floor((p.done / p.total) * 100)}%）`
      : `下載中 ${mb(p.done)} MB`;
  }
}
