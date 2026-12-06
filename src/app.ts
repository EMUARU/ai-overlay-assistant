import type { Backend } from "./api";
import { AutoAnswerer } from "./autoAnswer";
import { CUSTOM_MODEL, DEEPGRAM_MODELS, compatibilityWarning, modelChoice } from "./deepgram";
import { PaneLayout } from "./layout";
import { Assistant } from "./llm";
import { renderMarkdown } from "./markdown";
import { MODE_LABEL, PRESETS } from "./prompt";
import { summarize } from "./status";
import { SPEAKER_LABEL, TranscriptStore } from "./transcript";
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
  AudioLevelPayload,
  DeviceList,
  DownloadProgress,
  HotkeyAction,
  Mode,
  ModelStatus,
  PromptPreset,
  Screenshot,
  SecretSource,
  Settings,
  SttStatusPayload,
  TranscriptPayload,
  Speaker,
} from "./types";

/** Keep in step with `label()` in src-tauri/src/hotkeys.rs (used in the "taken hotkey" warning). */
export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  toggleOverlay: "顯示 / 隱藏",
  assist: "建議回答",
  toggleListening: "開始 / 停止聆聽",
  toggleClickThrough: "滑鼠穿透",
  clearSession: "清除對話並重新開始",
  moveUp: "往上移",
  moveDown: "往下移",
  moveLeft: "往左移",
  moveRight: "往右移",
  toggleStealth: "隱身模式開 / 關",
  restartListening: "重新開始聆聽",
};

/** Same as `Hotkeys::default()` in settings.rs. */
export const DEFAULT_HOTKEYS: Record<HotkeyAction, string> = {
  toggleOverlay: "Ctrl+Backslash",
  assist: "Ctrl+Shift+Enter",
  toggleListening: "Ctrl+Shift+L",
  toggleClickThrough: "Ctrl+Shift+X",
  clearSession: "Ctrl+Shift+R",
  restartListening: "Ctrl+Alt+R",
  moveUp: "Ctrl+Alt+ArrowUp",
  moveDown: "Ctrl+Alt+ArrowDown",
  moveLeft: "Ctrl+Alt+ArrowLeft",
  moveRight: "Ctrl+Alt+ArrowRight",
  toggleStealth: "Ctrl+Shift+H",
};

/** A button on the banner (e.g. a one-click fix). */
interface BannerAction {
  label: string;
  run: () => Promise<void> | void;
}

/** Start of the backend's slow-transcription warning (overlay-core whisper::SLOW_PREFIX). */
export const SLOW_PREFIX = "語音辨識太慢：";

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS"]);

/**
 * Turn a key press into an accelerator string ("Ctrl+Shift+H"), or null when
 * it should not be recorded (no Ctrl/Alt/Win held, or only a modifier).
 * Function keys alone are allowed.
 */
export function acceleratorFromEvent(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (e.code) key = e.code;
  else return null;
  const isFn = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !isFn) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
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
  autoAnswerer?: (onTrigger: (q: string) => void) => AutoAnswerer;
  copyText?: (text: string) => Promise<void>;
}

interface LogEntry {
  time: Date;
  label: string;
  answer: string;
  /** The screenshot sent with this answer, so the user can see what the AI saw. */
  screenshot: Screenshot | null;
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
  private readonly layout: PaneLayout;

  constructor(
    private readonly doc: Document,
    deps: AppDeps,
  ) {
    this.backend = deps.backend;
    this.assistant = deps.assistant ?? new Assistant({ getApiKey: () => this.backend.getAnthropicKey() });
    this.schedule = deps.schedule ?? ((fn) => requestAnimationFrame(fn));
    const onTrigger = (q: string) => this.onAutoTrigger(q);
    this.auto = deps.autoAnswerer?.(onTrigger) ?? new AutoAnswerer({ delayMs: 1200, onTrigger });
    this.copyText = deps.copyText ?? ((t) => navigator.clipboard.writeText(t));
    this.layout = new PaneLayout(doc, globalThis.localStorage, () => {
      if (this.answerText) this.renderAnswer();
    });
  }

  private el<T extends HTMLElement>(sel: string): T {
    return $<T>(this.doc, sel);
  }

  async init(): Promise<void> {
    const b = this.backend;
    this.settings = await b.getSettings();
    const ui = await b.uiState();
    this.listening = ui.listening;
    this.clickThrough = ui.clickThrough;
    this.applyAppearance(this.settings);
    this.applyAuto(this.settings);
    this.fillPresetOptions(this.el<HTMLSelectElement>("#preset"));
    this.fillPresetOptions(this.el<HTMLSelectElement>("#settings-preset"));
    this.el<HTMLSelectElement>("#preset").value = this.settings.promptPreset;
    this.renderTranscript();
    this.renderAnswerPlaceholder();
    this.renderStatus();
    this.bindDom();

    await Promise.all([
      b.on<TranscriptPayload>("transcript", (p) => {
        this.store.apply(p);
        this.renderTranscript();
        // Speech is coming through, so the model has finished loading.
        if (this.loadingBanner) this.hideBanner();
        if (this.listening) this.auto.onTranscript(p);
      }),
      b.on<SttStatusPayload>("stt-status", (p) => this.onSttStatus(p)),
      // Sent before the backend loads the model, so the wait is visible.
      b.on<null>("listening-starting", () => {
        this.starting = true;
        this.listenStartedAt = Date.now();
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
        if (!on) {
          this.liveThreshold = {};
          if (this.loadingBanner) this.hideBanner();
          this.sttState = {};
          this.auto.reset();
        }
        this.renderStatus();
        this.renderMeters();
        this.renderTranscript(); // the placeholder text depends on it
      }),
      b.on<AudioLevelPayload>("audio-level", (p) => this.onAudioLevel(p)),
      b.on<boolean>("click-through", (on) => {
        this.clickThrough = on;
        this.renderStatus();
      }),
      b.on<HotkeyAction>("hotkey", (a) => {
        if (a === "assist") void this.run("assist");
        if (a === "clearSession") void this.clearAndRestart();
        if (a === "restartListening") void this.restartListening();
      }),
      b.on<null>("open-settings", () => void this.openSettings()),
      b.on<string>("app-error", (msg) => this.showBanner(msg, "error")),
      b.on<DownloadProgress>("model-download", (p) => this.onDownloadProgress(p)),
      b.on<Settings>("settings-changed", (s) => {
        this.settings = s;
        this.applyAppearance(s);
        this.applyAuto(s);
        this.syncLiveControls();
        this.renderStatus();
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
    const keys = await b.secretStatus();
    if (keys.anthropic === "missing") notices.push("尚未設定 Anthropic 金鑰：按右上角 ⚙ 設定。");
    if (notices.length) this.showBanner(notices.join("\n"), error ? "error" : "info", true);
    await b.frontendReady();
  }

  // ---- DOM wiring ---------------------------------------------------------

  private bindDom(): void {
    for (const btn of this.doc.querySelectorAll<HTMLButtonElement>("#actions [data-mode]")) {
      btn.addEventListener("click", () => void this.run(btn.dataset.mode as Mode));
    }
    this.el("#btn-clear").addEventListener("click", () => {
      this.closeSessionMenu();
      this.clearSession();
    });
    this.bindControls();
    this.el("#btn-copy").addEventListener("click", () => void this.copy(this.answerText, "已複製回答"));
    this.el("#btn-export").addEventListener("click", () => {
      this.closeSessionMenu();
      void this.copy(this.exportMarkdown(), "已複製逐字稿與回答");
    });
    this.el("#btn-auto").addEventListener("click", () => void this.toggleAuto());
    this.el("#btn-stealth").addEventListener("click", () => void this.toggleStealth());
    const preset = this.el<HTMLSelectElement>("#preset");
    preset.addEventListener("change", () => void this.changeSetting({ promptPreset: preset.value as PromptPreset }));
    this.el("#btn-prev").addEventListener("click", () => this.showHistory(-1));
    // A− / A+ in the layout menu.
    for (const btn of this.doc.querySelectorAll<HTMLElement>("[data-font][data-step]")) {
      btn.addEventListener("click", () =>
        void this.bumpFont(Number(btn.dataset.step)),
      );
    }
    const onCodeClick = (e: Event) => {
      const target = e.target as HTMLElement;
      const ref = target.closest<HTMLElement>(".code-ref");
      if (ref) {
        const block = this.doc.querySelector(`#code .code-block[data-index="${ref.dataset.index}"]`);
        block?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        block?.classList.add("flash");
        setTimeout(() => block?.classList.remove("flash"), 800);
        return;
      }
      const btn = target.closest(".copy-code");
      const code = btn?.closest(".code-block, pre")?.querySelector("code");
      if (btn && code) void this.copy(code.textContent ?? "", "已複製程式碼");
    };
    this.el("#answer").addEventListener("click", onCodeClick);
    this.el("#code").addEventListener("click", onCodeClick);
    this.layout.bind();
    this.bindTuning();
    this.el("#btn-next").addEventListener("click", () => this.showHistory(1));
    this.el("#btn-shot").addEventListener("click", () => this.toggleShotPreview());
    this.el("#shot-preview").addEventListener("click", () => this.toggleShotPreview());
    this.el("#btn-stop").addEventListener("click", () => this.stopRun());
    this.el<HTMLFormElement>("#ask").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = this.el<HTMLInputElement>("#prompt");
      const q = input.value.trim();
      if (!q) return;
      input.value = "";
      void this.run("ask", q);
    });
    this.el("#btn-listen").addEventListener("click", () => void this.toggleListening());
    this.el("#btn-settings").addEventListener("click", () => void this.openSettings());
    this.el("#status-line").addEventListener("click", () => void this.openSettings());
    this.el("#btn-minimize").addEventListener("click", () => void this.backend.hideOverlay());
    this.el("#btn-maximize").addEventListener("click", () => void this.toggleMaximize());
    this.el("#btn-close").addEventListener("click", () => void this.backend.quitApp());
    this.el("#banner").addEventListener("click", () => this.hideBanner());

    const form = this.el<HTMLFormElement>("#settings-form");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.saveSettings();
    });
    this.el("#btn-settings-cancel").addEventListener("click", () => this.closeSettings());
    this.el("#btn-quit").addEventListener("click", () => void this.backend.quitApp());
    this.el("#clear-anthropic").addEventListener("click", () => void this.clearKey("anthropic"));
    this.el("#clear-deepgram").addEventListener("click", () => void this.clearKey("deepgram"));
    this.el("#btn-download").addEventListener("click", () => void this.downloadSelectedModel());
    this.el("#btn-cancel-download").addEventListener("click", () => void this.backend.cancelDownload());
    this.el("#btn-refresh-devices").addEventListener("click", () => void this.loadDevices(true));
    this.el("#btn-test-key").addEventListener("click", () => void this.testKey());
    this.el("#btn-reset-hotkeys").addEventListener("click", () => {
      for (const [action, combo] of Object.entries(DEFAULT_HOTKEYS)) this.field(`hotkey.${action}`).value = combo;
    });
    const settingsPreset = this.el<HTMLSelectElement>("#settings-preset");
    settingsPreset.addEventListener("change", () => this.renderPresetDescription());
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
    for (const name of ["stealth", "autoAnswer"] as const) {
      const box = form.elements.namedItem(name) as HTMLInputElement;
      box.addEventListener("change", () => void this.changeSetting({ [name]: box.checked }));
    }
    const opacity = form.elements.namedItem("opacity") as HTMLInputElement;
    opacity.addEventListener("input", () => {
      this.applyOpacity(Number(opacity.value));
    });
  }

  // ---- status -------------------------------------------------------------

  private onSttStatus(p: SttStatusPayload): void {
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
   * State is said once (UX §8.2): the capsules show listening / auto-answer /
   * stealth; the title bar only shows what is wrong or unusual.
   */
  renderStatus(): void {
    const reconnecting = this.listening && Object.values(this.sttState).some((s) => s?.state === "reconnecting");
    const alerts: string[] = [];
    if (this.restarting) alerts.push("◌ 重新啟動中…");
    else if (reconnecting) alerts.push("◌ 重新連線中…");
    if (this.clickThrough) alerts.push(`滑鼠穿透中（${this.settings?.hotkeys.toggleClickThrough ?? DEFAULT_HOTKEYS.toggleClickThrough} 關閉）`);
    this.el("#status").textContent = alerts.join(" · ");

    const listen = this.el("#btn-listen");
    const busy = this.restarting || this.starting;
    listen.textContent = this.restarting
      ? "◌ 重新啟動中…"
      : reconnecting
        ? "◌ 重新連線中"
        : this.listening
          ? "● 聆聽中"
          : this.starting
            ? "◌ 啟動中…"
            : "○ 開始聆聽";
    listen.setAttribute("aria-pressed", String(this.listening));
    listen.classList.toggle("on", this.listening && !busy);
    listen.classList.toggle("warn", reconnecting || busy);

    const autoOn = !!this.settings?.autoAnswer;
    const auto = this.el("#btn-auto");
    auto.textContent = autoOn ? "⚡ 自動回答" : "⚡ 自動回答 關";
    auto.setAttribute("aria-pressed", String(autoOn));
    auto.classList.toggle("on", autoOn);

    const stealthOn = this.settings?.stealth ?? true;
    const stealth = this.el("#btn-stealth");
    stealth.textContent = stealthOn ? "👁 隱身中" : "⚠ 未隱身";
    stealth.setAttribute("aria-pressed", String(stealthOn));
    stealth.classList.toggle("on", stealthOn);
    stealth.classList.toggle("stealth-off", !stealthOn);
    stealth.title = stealthOn
      ? "隱身中：截圖、螢幕分享、錄影都看不到這個視窗。按一下關閉（Ctrl+Shift+H）"
      : "未隱身：現在截圖或分享螢幕看得到這個視窗。按一下開啟隱身（Ctrl+Shift+H）";

    this.el("#btn-restart").title = this.listening
      ? "重新開始聆聽：停止再開始收音與辨識，保留逐字稿（Ctrl+Alt+R）"
      : "開始聆聽（Ctrl+Alt+R）";
    this.renderStatusLine();
    this.doc.body.classList.toggle("click-through", this.clickThrough);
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
    const sum = summarize(this.settings, this.listening || this.starting, this.sttState, secs);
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
    this.loadingBanner = false;
    if (this.bannerTimer) clearTimeout(this.bannerTimer);
    this.bannerTimer = kind === "info" && !sticky ? setTimeout(() => this.hideBanner(), 6000) : null;
  }

  hideBanner(): void {
    this.loadingBanner = false;
    this.el("#banner").hidden = true;
  }

  private applyAppearance(s: Settings): void {
    this.applyOpacity(s.opacity);
    this.renderLayoutExtras();
    this.doc.documentElement.style.setProperty("--font-size", `${s.fontSize}px`);
    this.doc.documentElement.style.setProperty("--transcript-font-size", `${s.transcriptFontSize}px`);
  }

  private applyAuto(s: Settings): void {
    this.auto.enabled = s.autoAnswer;
    this.auto.setDelay(s.autoAnswerDelayMs);
    if (!s.autoAnswer) this.auto.reset();
  }

  private async toggleAuto(): Promise<void> {
    await this.changeSetting({ autoAnswer: !this.settings.autoAnswer });
  }

  private async toggleStealth(): Promise<void> {
    const on = !this.settings.stealth;
    if (await this.changeSetting({ stealth: on })) {
      this.showBanner(on ? "已開啟隱身：截圖與螢幕分享看不到這個視窗。" : "已關閉隱身：現在可以截圖或錄影這個視窗，用完記得再打開。", "info");
    }
  }

  /**
   * Settings that can change outside the settings form (header buttons,
   * hotkeys, tray): mirror them into every control that shows them, so an
   * open form never shows, or saves back, a stale value.
   */
  private syncLiveControls(): void {
    const s = this.settings;
    this.el<HTMLSelectElement>("#preset").value = s.promptPreset;
    this.field("stealth").checked = s.stealth;
    this.field("autoAnswer").checked = s.autoAnswer;
    this.field("promptPreset").value = s.promptPreset;
    this.field("fontSize").value = String(s.fontSize);
    this.field("micGain").value = String(s.micGain);
    this.field("micSensitivity").value = String(s.micSensitivity);
    this.field("systemGain").value = String(s.systemGain);
    this.field("systemSensitivity").value = String(s.systemSensitivity);
    this.renderTuningOutputs();
    this.renderPresetDescription();
  }

  private async toggleMaximize(): Promise<void> {
    try {
      const maximized = await this.backend.toggleMaximize();
      const btn = this.el("#btn-maximize");
      btn.textContent = maximized ? "❐" : "□";
      btn.title = maximized ? "還原視窗大小" : "最大化";
    } catch (e) {
      this.showBanner(String(e), "error");
    }
  }

  /** Control bar (UX §8.2): restart split button, session menu, layout extras. */
  private bindControls(): void {
    const menu = this.el("#session-menu");
    const toggle = this.el("#btn-session");
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      this.layout.closeMenus();
      menu.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector<HTMLElement>("button")?.focus();
    });
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      this.closeSessionMenu();
      toggle.focus();
    });
    this.doc.addEventListener("click", () => this.closeSessionMenu());
    this.el("#btn-restart").addEventListener("click", () => void this.restartListening());
    this.el("#btn-restart-item").addEventListener("click", () => {
      this.closeSessionMenu();
      void this.restartListening();
    });
    this.el("#btn-clear-restart").addEventListener("click", () => {
      this.closeSessionMenu();
      void this.clearAndRestart();
    });
    const opacity = this.el<HTMLInputElement>("#layout-opacity");
    opacity.addEventListener("input", () => {
      this.applyOpacity(Number(opacity.value));
      // Save once the slider rests (UX §8.6: throttle writes to settings.json).
      if (this.opacityTimer) clearTimeout(this.opacityTimer);
      this.opacityTimer = setTimeout(() => void this.changeSetting({ opacity: Number(opacity.value) }), 300);
    });
    this.el("#btn-window-reset").addEventListener("click", () => void this.backend.resetWindow());
    this.el("#resize-grip").addEventListener("pointerdown", (e) => {
      e.preventDefault();
      void this.backend.startResize();
    });
    this.doc.addEventListener("keydown", (e) => {
      if (!this.el("#settings-view").hidden) return;
      if (this.layout.handleKey(e)) e.preventDefault();
    });
  }

  private opacityTimer: ReturnType<typeof setTimeout> | null = null;

  private closeSessionMenu(): void {
    this.el("#session-menu").hidden = true;
    this.el("#btn-session").setAttribute("aria-expanded", "false");
  }

  /** Values shown in the layout menu (opacity, font sizes). */
  private renderLayoutExtras(): void {
    if (!this.settings) return;
    const opacity = this.el<HTMLInputElement>("#layout-opacity");
    if (this.doc.activeElement !== opacity) opacity.value = String(this.settings.opacity);
    this.el("#layout-opacity-value").textContent = `${Math.round(Number(opacity.value) * 100)}%`;
    this.el("#layout-font").textContent = String(this.settings.fontSize);
  }

  /** A− / A+ in the layout menu: transcript and answer together (each within its own limits). */
  private async bumpFont(step: number): Promise<void> {
    const clamp = (v: number, min: number) => Math.max(min, Math.min(22, v + step));
    const fontSize = clamp(this.settings.fontSize, 11);
    const transcriptFontSize = clamp(this.settings.transcriptFontSize, 10);
    if (fontSize === this.settings.fontSize && transcriptFontSize === this.settings.transcriptFontSize) return;
    await this.changeSetting({ fontSize, transcriptFontSize });
  }

  /** Save one or more settings right away (main-window toggles). */
  private async changeSetting(patch: Partial<Settings>): Promise<boolean> {
    const next = { ...this.settings, ...patch };
    try {
      const warning = await this.backend.saveSettings(next);
      this.settings = next;
      if (warning) this.showBanner(warning, "error");
      this.applyAuto(next);
      this.applyAppearance(next);
      this.syncLiveControls();
      this.renderStatus();
      return true;
    } catch (e) {
      this.showBanner(String(e), "error");
      this.syncLiveControls();
      return false;
    }
  }

  // ---- audio meters ---------------------------------------------------------

  private renderMeters(): void {
    this.el("#meters").hidden = !this.listening;
    for (const speaker of ["them", "me"] as const) {
      const row = this.el(`.meter[data-speaker="${speaker}"]`);
      row.hidden = speaker === "me" && !this.settings?.captureMic;
      const st = this.sttState[speaker];
      const label = row.querySelector<HTMLElement>(".state")!;
      const local = this.settings?.sttEngine === "whisper";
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
    const fill = this.doc.querySelector<HTMLElement>(`.meter[data-speaker="${p.speaker}"] .fill`);
    if (!fill) return;
    fill.style.width = `${levelToPct(p.level).toFixed(0)}%`;
    if (p.threshold > 0) {
      this.liveThreshold[p.speaker] = p.threshold;
      this.renderThresholds();
    }
    // Bright while above the threshold the speech detector really uses
    // (local Whisper only: Deepgram detects speech itself).
    const local = this.settings?.sttEngine === "whisper";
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
    const cloud = this.settings.sttEngine !== "whisper";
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
    const local = this.settings?.sttEngine === "whisper";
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
    const custom = this.field("deepgramModel").value === CUSTOM_MODEL;
    this.el("#deepgram-custom-row").hidden = !custom;
    const warning = this.field("sttEngine").value === "deepgram"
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
    this.answerText = this.log[next].answer;
    this.showShotButton(this.log[next].screenshot);
    this.el("#answer").scrollTop = 0;
    this.renderAnswer();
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

  private toggleShotPreview(): void {
    const img = this.el<HTMLImageElement>("#shot-preview");
    img.hidden = !img.hidden;
    this.el("#btn-shot").setAttribute("aria-expanded", String(!img.hidden));
  }

  private onAutoTrigger(question: string): void {
    // Never replace an answer the user asked for themselves.
    if (this.running && !this.currentAuto) return;
    void this.run("assist", `對方剛剛的問題：${question}`, true);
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
    for (const l of this.store.all()) if (l.isFinal) out.push(`- **${SPEAKER_LABEL[l.speaker]}**：${l.text}`);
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
    if (label) label.textContent = `${Math.round(value * 100)}%`;
    const menuLabel = this.doc.querySelector("#layout-opacity-value");
    if (menuLabel) menuLabel.textContent = `${Math.round(value * 100)}%`;
  }

  // ---- transcript ---------------------------------------------------------

  renderTranscript(): void {
    const box = this.el("#transcript");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    box.replaceChildren();
    if (this.store.isEmpty()) {
      const p = this.doc.createElement("div");
      p.className = "placeholder";
      p.textContent = this.listening ? "聆聽中，等待說話…" : "按 🎙 或 Ctrl+Shift+L 開始聆聽，逐字稿會出現在這裡。";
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
      box.append(row);
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  /** Stop the current run, including one still waiting for its screenshot. */
  private stopRun(): void {
    this.runGen++;
    this.running = false;
    this.assistant.abort();
    this.setBusy(false);
  }

  /** Clear the conversation; the banner offers undo for 6 seconds (F9.10). */
  clearSession(): void {
    const snapshot = {
      lines: this.store.snapshot(),
      history: this.assistant.snapshot(),
      log: [...this.log],
      answerText: this.answerText,
    };
    const hadContent = snapshot.lines.length > 0 || snapshot.log.length > 0;
    this.auto.reset();
    this.runGen++;
    this.running = false;
    this.assistant.clear();
    this.store.clear();
    this.answerText = "";
    this.log.length = 0;
    this.viewIndex = null;
    this.renderHistoryNav();
    this.setBusy(false);
    this.renderTranscript();
    this.renderAnswerPlaceholder();
    if (hadContent) {
      this.showBanner("已清除對話", "info", false, [
        {
          label: "復原",
          run: () => {
            this.store.restore(snapshot.lines);
            this.assistant.restore(snapshot.history);
            this.log.unshift(...snapshot.log);
            this.answerText = snapshot.answerText;
            this.renderTranscript();
            if (this.log.length) this.showHistory(0);
          },
        },
      ]);
    }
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
  private async restartListening(showLoading = true): Promise<void> {
    if (this.restarting) return;
    if (!this.listening) return this.toggleListening();
    this.restarting = true;
    this.renderStatus();
    try {
      await this.backend.stopListening();
      if (showLoading && this.settings.sttEngine === "whisper") this.showLoadingBanner();
      await this.backend.startListening();
    } catch (e) {
      this.showBanner(String(e), "error");
    } finally {
      this.restarting = false;
      this.renderStatus();
    }
  }

  private restarting = false;

  /** A new interview: clear, and reconnect when listening (Ctrl+Shift+R). */
  private async clearAndRestart(): Promise<void> {
    const wasListening = this.listening;
    this.clearSession();
    // Keep the "cleared · undo" banner; the status line shows the model loading.
    if (wasListening) await this.restartListening(false);
  }

  /** Stays until the model is ready (connected), speech arrives or listening stops. */
  private showLoadingBanner(): void {
    this.showBanner("正在載入本機 Whisper 模型，第一次可能要幾秒鐘…", "info", true);
    this.loadingBanner = true;
  }

  async toggleListening(): Promise<void> {
    try {
      if (this.listening) await this.backend.stopListening();
      else {
        if (this.settings.sttEngine === "whisper") this.showLoadingBanner();
        await this.backend.startListening();
      }
    } catch (e) {
      this.showBanner(String(e), "error");
    }
  }

  // ---- answers ------------------------------------------------------------

  private renderAnswerPlaceholder(): void {
    this.el("#answer").innerHTML =
      '<div class="placeholder">按「建議回答」或 Ctrl+Shift+Enter，AI 會根據逐字稿和螢幕給你建議。</div>';
    this.clearCode();
  }

  private clearCode(): void {
    this.el("#code").innerHTML = '<div class="placeholder">回答裡的程式碼會顯示在這裡。</div>';
    this.layout.setCodeCount(0);
  }

  /**
   * Code blocks go to the code pane when it is open (each with its language,
   * a copy button and a link from the answer); otherwise they stay inline.
   */
  private placeCode(box: HTMLElement): void {
    const blocks = [...box.querySelectorAll("pre")];
    const codeBox = this.el("#code");
    const toPane = this.layout.isVisible("code") && blocks.length > 0;
    if (!toPane) {
      for (const pre of blocks) pre.append(this.copyButton("複製程式碼"));
      this.clearCode();
      return;
    }
    codeBox.replaceChildren();
    blocks.forEach((pre, i) => {
      const n = i + 1;
      const lang = /language-([\w#+.-]+)/.exec(pre.querySelector("code")?.className ?? "")?.[1] ?? "";
      const block = this.doc.createElement("div");
      block.className = "code-block";
      block.dataset.index = String(n);
      const head = this.doc.createElement("div");
      head.className = "code-head";
      const title = this.doc.createElement("span");
      title.textContent = lang ? `#${n} · ${lang}` : `#${n}`;
      head.append(title, this.copyButton("複製"));
      const ref = this.doc.createElement("button");
      ref.type = "button";
      ref.className = "code-ref";
      ref.dataset.index = String(n);
      ref.textContent = `⌨ 程式碼 #${n}${lang ? `（${lang}）` : ""} → 程式碼區`;
      pre.replaceWith(ref);
      block.append(head, pre);
      codeBox.append(block);
    });
    this.layout.setCodeCount(blocks.length);
  }

  private copyButton(label: string): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "copy-code";
    btn.textContent = label;
    return btn;
  }

  private renderAnswer(): void {
    if (this.renderPending) return;
    this.renderPending = true;
    this.schedule(() => {
      this.renderPending = false;
      const box = this.el("#answer");
      box.innerHTML = renderMarkdown(this.answerText);
      this.placeCode(box);
    });
  }

  private setBusy(busy: boolean): void {
    this.el("#btn-stop").hidden = !busy;
    this.el("#answer").classList.toggle("streaming", busy);
  }

  private async screenshotFor(mode: Mode): Promise<Screenshot | null> {
    const wanted =
      mode === "assist" || mode === "screen" || (mode === "ask" && this.el<HTMLInputElement>("#attach-screen").checked);
    if (!wanted) return null;
    try {
      return await this.backend.captureScreen();
    } catch (e) {
      if (mode === "screen") throw new Error(`截圖失敗：${e}`);
      return null; // assist still works from the transcript alone
    }
  }

  /** Run one AI request and stream it into the answer box. */
  async run(mode: Mode, question?: string, auto = false): Promise<void> {
    if (!auto) this.auto.cancel(); // a manual request wins over a pending auto answer
    const gen = ++this.runGen;
    const current = () => gen === this.runGen;
    this.currentAuto = auto;
    this.running = true;
    this.viewIndex = null;
    this.closeSettings();
    this.hideBanner();
    this.answerText = "";
    const box = this.el("#answer");
    const label = auto ? "自動回答" : MODE_LABEL[mode];
    // Answers stay anchored at the top: the first lines are the ones to say.
    box.scrollTop = 0;
    box.innerHTML = `<div class="placeholder">${label}：思考中…</div>`;
    this.clearCode();
    this.setBusy(true);
    try {
      const screenshot = await this.screenshotFor(mode);
      if (!current()) return; // a newer run (or stop) arrived while capturing
      this.showShotButton(screenshot);
      const transcript = this.store.recentText(this.settings.transcriptContextChars);
      const result = await this.assistant.ask({ mode, question, transcript, screenshot }, this.settings, {
        onText: (delta) => {
          if (!current()) return;
          this.answerText += delta;
          this.renderAnswer();
        },
      });
      if (result === null || !current()) return; // superseded or stopped
      this.answerText = result.text;
      if (result.notice) this.answerText += `\n\n> ⚠ ${result.notice}`;
      if (!this.answerText.trim()) this.answerText = "（沒有回答內容）";
      else this.log.push({ time: new Date(), label: question ? `${label}｜${question}` : label, answer: this.answerText, screenshot });
      this.renderHistoryNav();
      this.renderAnswer();
      this.setBusy(false);
    } catch (e) {
      if (!current()) return;
      this.setBusy(false);
      box.innerHTML = "";
      this.clearCode();
      const err = this.doc.createElement("div");
      err.className = "error";
      err.textContent = e instanceof Error ? e.message : String(e);
      box.append(err);
    } finally {
      if (current()) this.running = false;
    }
  }

  // ---- settings -----------------------------------------------------------

  private get form(): HTMLFormElement {
    return this.el<HTMLFormElement>("#settings-form");
  }

  async openSettings(): Promise<void> {
    const [keys, models] = await Promise.all([this.backend.secretStatus(), this.backend.whisperModels()]);
    this.fillForm(this.settings, models);
    void this.loadDevices(false);
    this.el("#anthropic-status").textContent = SOURCE_LABEL[keys.anthropic];
    this.el("#deepgram-status").textContent = SOURCE_LABEL[keys.deepgram];
    this.el("#settings-error").hidden = true;
    void this.backend.appVersion().then(
      (v) => (this.el("#app-version").textContent = `版本 ${v}`),
      () => {},
    );
    this.el("#main-view").hidden = true;
    this.el("#settings-view").hidden = false;
  }

  closeSettings(): void {
    this.el("#settings-view").hidden = true;
    this.el("#main-view").hidden = false;
    this.applyAppearance(this.settings);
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
    for (const name of [
      "sttEngine",
      "sttLanguage",
      "whisperModel",
      "llmModel",
      "llmEffort",
      "answerLanguage",
      "userContext",
      "proxy",
      "anthropicWorkspaceId",
      "promptPreset",
      "customPrompt",
    ] as const) {
      this.field(name).value = String(s[name]);
    }
    this.field("transcriptContextChars").value = String(s.transcriptContextChars);
    const { choice, custom } = modelChoice(s.deepgramModel);
    this.field("deepgramModel").value = choice;
    this.field("deepgramModelCustom").value = custom;
    this.renderDeepgramModel();
    this.field("opacity").value = String(s.opacity);
    this.field("captureMic").checked = s.captureMic;
    this.field("whisperGpu").checked = s.whisperGpu;
    this.field("micGain").value = String(s.micGain);
    this.field("micSensitivity").value = String(s.micSensitivity);
    this.field("systemGain").value = String(s.systemGain);
    this.field("systemSensitivity").value = String(s.systemSensitivity);
    this.renderTuningOutputs();
    this.field("stealth").checked = s.stealth;
    this.fillDevices(true);
    this.renderPresetDescription();
    this.field("autoAnswer").checked = s.autoAnswer;
    this.field("autoAnswerDelayMs").value = String(s.autoAnswerDelayMs);
    this.field("fontSize").value = String(s.fontSize);
    this.field("transcriptFontSize").value = String(s.transcriptFontSize);
    this.applyOpacity(s.opacity);

    const hk = this.el("#hotkey-fields");
    hk.replaceChildren();
    for (const [action, label] of Object.entries(HOTKEY_LABELS) as [HotkeyAction, string][]) {
      const l = this.doc.createElement("label");
      l.textContent = label;
      const input = this.doc.createElement("input");
      input.name = `hotkey.${action}`;
      input.value = s.hotkeys[action] ?? DEFAULT_HOTKEYS[action];
      input.addEventListener("keydown", (e) => {
        const combo = acceleratorFromEvent(e);
        if (!combo) return; // plain typing still edits the text
        e.preventDefault();
        input.value = combo;
      });
      l.append(input);
      hk.append(l);
    }
    (this.el<HTMLInputElement>("#key-anthropic")).value = "";
    (this.el<HTMLInputElement>("#key-deepgram")).value = "";
  }

  readForm(): Settings {
    const hotkeys = { ...this.settings.hotkeys };
    for (const action of Object.keys(HOTKEY_LABELS) as HotkeyAction[]) {
      hotkeys[action] = this.field(`hotkey.${action}`).value.trim();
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
      llmModel: this.field("llmModel").value,
      llmEffort: this.field("llmEffort").value as Settings["llmEffort"],
      answerLanguage: this.field("answerLanguage").value.trim(),
      transcriptContextChars: Number(this.field("transcriptContextChars").value),
      userContext: this.field("userContext").value,
      opacity: Number(this.field("opacity").value),
      autoAnswer: this.field("autoAnswer").checked,
      autoAnswerDelayMs: Number(this.field("autoAnswerDelayMs").value),
      fontSize: Number(this.field("fontSize").value),
      transcriptFontSize: Number(this.field("transcriptFontSize").value),
      proxy: this.field("proxy").value.trim(),
      anthropicWorkspaceId: this.field("anthropicWorkspaceId").value.trim(),
      hotkeys,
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
      const warning = await this.backend.saveSettings(next);
      this.settings = next;
      this.applyAppearance(next);
      this.applyAuto(next);
      this.renderStatus();
      this.closeSettings();
      this.hideBanner();
      // A taken hotkey matters more than the restart hint, and must stay until read.
      if (warning) this.showBanner(warning, "error");
      else if (this.listening) this.showBanner("語音辨識設定會在下次開始聆聽時生效。", "info");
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

  private async clearKey(name: "anthropic" | "deepgram"): Promise<void> {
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
