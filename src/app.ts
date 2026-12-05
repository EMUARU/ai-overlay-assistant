import type { Backend } from "./api";
import { AutoAnswerer } from "./autoAnswer";
import { Assistant } from "./llm";
import { renderMarkdown } from "./markdown";
import { MODE_LABEL } from "./prompt";
import { SPEAKER_LABEL, TranscriptStore } from "./transcript";
import type {
  DownloadProgress,
  HotkeyAction,
  Mode,
  ModelStatus,
  Screenshot,
  SecretSource,
  Settings,
  SttStatusPayload,
  TranscriptPayload,
} from "./types";

export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  toggleOverlay: "顯示 / 隱藏",
  assist: "建議回答",
  toggleListening: "開始 / 停止聆聽",
  toggleClickThrough: "滑鼠穿透",
  clearSession: "清除",
  moveUp: "往上移",
  moveDown: "往下移",
  moveLeft: "往左移",
  moveRight: "往右移",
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
  private readonly copyText: (text: string) => Promise<void>;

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
    this.renderTranscript();
    this.renderAnswerPlaceholder();
    this.renderStatus();
    this.bindDom();

    await Promise.all([
      b.on<TranscriptPayload>("transcript", (p) => {
        this.store.apply(p);
        this.renderTranscript();
        if (this.listening) this.auto.onTranscript(p);
      }),
      b.on<SttStatusPayload>("stt-status", (p) => this.onSttStatus(p)),
      b.on<boolean>("listening", (on) => {
        this.listening = on;
        if (!on) {
          this.sttState = {};
          this.auto.reset();
        }
        this.renderStatus();
      }),
      b.on<boolean>("click-through", (on) => {
        this.clickThrough = on;
        this.renderStatus();
      }),
      b.on<HotkeyAction>("hotkey", (a) => {
        if (a === "assist") void this.run("assist");
        if (a === "clearSession") this.clearSession();
      }),
      b.on<null>("open-settings", () => void this.openSettings()),
      b.on<string>("app-error", (msg) => this.showBanner(msg, "error")),
      b.on<DownloadProgress>("model-download", (p) => this.onDownloadProgress(p)),
      b.on<Settings>("settings-changed", (s) => {
        this.settings = s;
        this.applyAppearance(s);
        this.applyAuto(s);
        this.renderStatus();
      }),
    ]);

    if (ui.settingsBackup) {
      this.showBanner(`設定檔損毀，已備份到 ${ui.settingsBackup} 並改用預設值。`, "error");
    }
    const keys = await b.secretStatus();
    if (keys.anthropic === "missing") {
      this.showBanner("尚未設定 Anthropic 金鑰：按右上角 ⚙ 設定。", "info");
    }
    await b.frontendReady();
  }

  // ---- DOM wiring ---------------------------------------------------------

  private bindDom(): void {
    for (const btn of this.doc.querySelectorAll<HTMLButtonElement>("#actions [data-mode]")) {
      btn.addEventListener("click", () => void this.run(btn.dataset.mode as Mode));
    }
    this.el("#btn-clear").addEventListener("click", () => this.clearSession());
    this.el("#btn-copy").addEventListener("click", () => void this.copy(this.answerText, "已複製回答"));
    this.el("#btn-export").addEventListener("click", () => void this.copy(this.exportMarkdown(), "已複製逐字稿與回答"));
    this.el("#btn-auto").addEventListener("click", () => void this.toggleAuto());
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
    this.el("#btn-hide").addEventListener("click", () => void this.backend.hideOverlay());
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
    const opacity = form.elements.namedItem("opacity") as HTMLInputElement;
    opacity.addEventListener("input", () => {
      this.applyOpacity(Number(opacity.value));
    });
  }

  // ---- status -------------------------------------------------------------

  private onSttStatus(p: SttStatusPayload): void {
    this.sttState[p.speaker] = p;
    const who = SPEAKER_LABEL[p.speaker];
    if (p.state === "fatal") {
      this.showBanner(`${who}語音辨識停止：${p.message}`, "error");
      void this.backend.stopListening();
    } else if (p.state === "reconnecting" || p.state === "error") {
      this.showBanner(`${who}：${p.message}`, "error");
    } else if (p.state === "connected") {
      this.hideBanner();
    }
    this.renderStatus();
  }

  renderStatus(): void {
    const parts: string[] = [];
    if (this.listening) {
      const reconnecting = Object.values(this.sttState).some((s) => s?.state === "reconnecting");
      parts.push(reconnecting ? "◌ 重新連線中" : "● 聆聽中");
    } else {
      parts.push("○ 未聆聽");
    }
    if (this.settings?.autoAnswer) parts.push("自動回答");
    if (this.clickThrough) parts.push("滑鼠穿透中");
    this.el("#status").textContent = parts.join(" · ");
    this.el("#btn-listen").classList.toggle("active", this.listening);
    this.el("#btn-auto").classList.toggle("on", !!this.settings?.autoAnswer);
    this.doc.body.classList.toggle("click-through", this.clickThrough);
  }

  showBanner(message: string, kind: "error" | "info"): void {
    const b = this.el("#banner");
    b.textContent = message;
    b.className = `banner ${kind}`;
    b.hidden = false;
  }

  hideBanner(): void {
    this.el("#banner").hidden = true;
  }

  private applyAppearance(s: Settings): void {
    this.applyOpacity(s.opacity);
    this.doc.documentElement.style.setProperty("--font-size", `${s.fontSize}px`);
  }

  private applyAuto(s: Settings): void {
    this.auto.enabled = s.autoAnswer;
    this.auto.setDelay(s.autoAnswerDelayMs);
    if (!s.autoAnswer) this.auto.reset();
  }

  private async toggleAuto(): Promise<void> {
    const next = { ...this.settings, autoAnswer: !this.settings.autoAnswer };
    try {
      await this.backend.saveSettings(next);
      this.settings = next;
      this.applyAuto(next);
      this.renderStatus();
    } catch (e) {
      this.showBanner(String(e), "error");
    }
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
    for (const line of this.store.all()) {
      const row = this.doc.createElement("div");
      row.className = `line ${line.speaker}${line.isFinal ? "" : " interim"}`;
      const who = this.doc.createElement("span");
      who.className = "who";
      who.textContent = SPEAKER_LABEL[line.speaker];
      const text = this.doc.createElement("span");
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

  clearSession(): void {
    this.auto.reset();
    this.runGen++;
    this.running = false;
    this.assistant.clear();
    this.store.clear();
    this.answerText = "";
    this.setBusy(false);
    this.renderTranscript();
    this.renderAnswerPlaceholder();
  }

  async toggleListening(): Promise<void> {
    try {
      if (this.listening) await this.backend.stopListening();
      else await this.backend.startListening();
    } catch (e) {
      this.showBanner(String(e), "error");
    }
  }

  // ---- answers ------------------------------------------------------------

  private renderAnswerPlaceholder(): void {
    this.el("#answer").innerHTML =
      '<div class="placeholder">按「建議回答」或 Ctrl+Shift+Enter，AI 會根據逐字稿和螢幕給你建議。</div>';
  }

  private renderAnswer(): void {
    if (this.renderPending) return;
    this.renderPending = true;
    this.schedule(() => {
      this.renderPending = false;
      const box = this.el("#answer");
      box.innerHTML = renderMarkdown(this.answerText);
      box.scrollTop = box.scrollHeight;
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
    this.closeSettings();
    this.hideBanner();
    this.answerText = "";
    const box = this.el("#answer");
    const label = auto ? "自動回答" : MODE_LABEL[mode];
    box.innerHTML = `<div class="placeholder">${label}：思考中…</div>`;
    this.setBusy(true);
    try {
      const screenshot = await this.screenshotFor(mode);
      if (!current()) return; // a newer run (or stop) arrived while capturing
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
      else this.log.push({ time: new Date(), label: question ? `${label}｜${question}` : label, answer: this.answerText });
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
    this.el("#anthropic-status").textContent = SOURCE_LABEL[keys.anthropic];
    this.el("#deepgram-status").textContent = SOURCE_LABEL[keys.deepgram];
    this.el("#settings-error").hidden = true;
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
      "deepgramModel",
      "whisperModel",
      "llmModel",
      "llmEffort",
      "answerLanguage",
      "userContext",
      "proxy",
      "anthropicWorkspaceId",
    ] as const) {
      this.field(name).value = String(s[name]);
    }
    this.field("transcriptContextChars").value = String(s.transcriptContextChars);
    this.field("opacity").value = String(s.opacity);
    this.field("captureMic").checked = s.captureMic;
    this.field("autoAnswer").checked = s.autoAnswer;
    this.field("autoAnswerDelayMs").value = String(s.autoAnswerDelayMs);
    this.field("fontSize").value = String(s.fontSize);
    this.applyOpacity(s.opacity);

    const hk = this.el("#hotkey-fields");
    hk.replaceChildren();
    for (const [action, label] of Object.entries(HOTKEY_LABELS) as [HotkeyAction, string][]) {
      const l = this.doc.createElement("label");
      l.textContent = label;
      const input = this.doc.createElement("input");
      input.name = `hotkey.${action}`;
      input.value = s.hotkeys[action];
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
      deepgramModel: this.field("deepgramModel").value.trim(),
      whisperModel: this.field("whisperModel").value as Settings["whisperModel"],
      captureMic: this.field("captureMic").checked,
      llmModel: this.field("llmModel").value,
      llmEffort: this.field("llmEffort").value as Settings["llmEffort"],
      answerLanguage: this.field("answerLanguage").value.trim(),
      transcriptContextChars: Number(this.field("transcriptContextChars").value),
      userContext: this.field("userContext").value,
      opacity: Number(this.field("opacity").value),
      autoAnswer: this.field("autoAnswer").checked,
      autoAnswerDelayMs: Number(this.field("autoAnswerDelayMs").value),
      fontSize: Number(this.field("fontSize").value),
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
      await this.backend.saveSettings(next);
      this.settings = next;
      this.applyAppearance(next);
      this.applyAuto(next);
      this.renderStatus();
      this.closeSettings();
      this.hideBanner();
      if (this.listening) this.showBanner("語音辨識設定會在下次開始聆聽時生效。", "info");
      return true;
    } catch (e) {
      errBox.textContent = String(e);
      errBox.hidden = false;
      return false;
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
