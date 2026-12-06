// First-run setup wizard (#13, SPEC F9.15, UX §3.3).
//
// Five steps: Anthropic key -> STT engine -> audio devices (live meters) ->
// 10-second trial -> stealth with a screenshot test. Each step writes its
// settings only on "下一步"; "略過" writes nothing. "完成" (or skipping the
// last step) writes `setupCompleted: true`; closing early writes nothing, so
// the wizard opens again next time while there is still no key.

import type { Backend } from "./api";
import { levelToPct } from "./tuning";
import type {
  AudioLevelPayload,
  DeviceList,
  DownloadProgress,
  ModelStatus,
  SecretSource,
  Settings,
  Speaker,
  SttEngine,
  TranscriptPayload,
  WhisperModel,
} from "./types";

export const WIZARD_STEPS = 5;
/** Trial length (UX ⑥). */
export const TRIAL_MS = 10_000;
/** A meter that stays below this for `SILENCE_MS` shows the no-sound hint (UX ⑤). */
export const HEARD_LEVEL = 0.01;
export const SILENCE_MS = 3_000;

/** Auto-open only when the wizard was never finished and there is no key at all (env var included). */
export function shouldAutoOpen(settings: Settings, anthropic: SecretSource): boolean {
  return !settings.setupCompleted && anthropic === "missing";
}

/** Suggested local model: small runs well on a GPU, base is the safe CPU choice (UX ③). */
export function suggestedModel(gpu: string | null): WhisperModel {
  return gpu ? "small" : "base";
}

/** What the wizard needs from the app; the app keeps owning settings and listening state. */
export interface WizardHost {
  backend: Backend;
  settings(): Settings;
  /** Save a settings change (shows its own error); false when it failed. */
  save(patch: Partial<Settings>): Promise<boolean>;
  /** Test an Anthropic key (the typed one, or the stored one when empty); resolves with the model name. */
  testKey(key: string | undefined): Promise<string>;
  startListening(): Promise<boolean>;
  stopListening(): Promise<void>;
  isListening(): boolean;
  /** Show a short info line to the user. */
  notify(text: string): void;
  /** The wizard closed; `completed` when it wrote `setupCompleted`. */
  closed(completed: boolean): void;
}

const SOURCE_TEXT: Record<SecretSource, string> = {
  stored: "（已設定）",
  env: "（使用環境變數）",
  missing: "（尚未設定）",
};

export class SetupWizard {
  step = 0;
  private opened = false;
  private devices: DeviceList | null = null;
  private models: ModelStatus[] = [];
  private gpu: string | null = null;
  private heard: Record<Speaker, boolean> = { them: false, me: false };
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private trialTimer: ReturnType<typeof setInterval> | undefined;
  private trialEnd = 0;
  private trialText = false;
  private trialRunning = false;
  /** Listening was already on before the trial: leave it on afterwards. */
  private keepListening = false;
  /** Bumped on every step change so late async results don't touch another step. */
  private visit = 0;
  /**
   * Level-test start/stop calls run one after another: opening a device can
   * take hundreds of ms, and a late start after a stop would leave the mic
   * captured in the background.
   */
  private meterChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly doc: Document,
    private readonly host: WizardHost,
  ) {}

  get isOpen(): boolean {
    return this.opened;
  }

  private el<T extends HTMLElement = HTMLElement>(sel: string): T {
    const e = this.doc.querySelector<T>(sel);
    if (!e) throw new Error(`missing element ${sel}`);
    return e;
  }

  bind(): void {
    this.el("#wizard-next").addEventListener("click", () => void this.next());
    this.el("#wizard-skip").addEventListener("click", () => void this.skip());
    this.el("#wizard-back").addEventListener("click", () => void this.go(this.step - 1));
    this.el("#wizard-close").addEventListener("click", () => void this.close(false));
    this.el("#wz-test-key").addEventListener("click", () => void this.testKey());
    for (const r of this.doc.querySelectorAll<HTMLInputElement>('input[name="wz-engine"]')) {
      r.addEventListener("change", () => this.renderEngine());
    }
    this.el("#wz-whisper-model").addEventListener("change", () => this.renderModel());
    this.el("#wz-download").addEventListener("click", () => void this.download());
    this.el("#wz-cancel-download").addEventListener("click", () => void this.host.backend.cancelDownload());
    for (const sel of ["#wz-output-device", "#wz-input-device", "#wz-capture-mic"]) {
      this.el(sel).addEventListener("change", () => void this.startMeters());
    }
    this.el("#wz-trial").addEventListener("click", () => void this.toggleTrial());
    this.el("#wz-trial-back").addEventListener("click", () => void this.go(2));
    this.el("#wz-stealth").addEventListener("change", () => void this.toggleStealth());
    this.el("#wz-shot").addEventListener("click", () => void this.screenshotTest());
  }

  async open(): Promise<void> {
    this.opened = true;
    // The device test and the trial must use the devices picked here, not a running session's.
    if (this.host.isListening()) {
      await this.host.stopListening();
      this.host.notify("已停止聆聽：設定精靈要測試你選的裝置。");
    }
    this.el("#main-view").hidden = true;
    this.el("#settings-view").hidden = true;
    this.el("header .tools").hidden = true;
    this.el("#wizard-view").hidden = false;
    await this.go(0);
  }

  async close(completed: boolean): Promise<void> {
    if (!this.opened) return;
    await this.leave();
    this.opened = false;
    this.visit++;
    this.el("#wizard-view").hidden = true;
    this.el("header .tools").hidden = false;
    this.el("#main-view").hidden = false;
    this.host.closed(completed);
  }

  /** Write this step's settings, then move on (or finish on the last step). */
  async next(): Promise<void> {
    if (!(await this.commit(this.step))) return;
    if (this.step === WIZARD_STEPS - 1) await this.finish();
    else await this.go(this.step + 1);
  }

  /** Move on without writing anything. Skipping the last step still finishes the wizard. */
  async skip(): Promise<void> {
    if (this.step === WIZARD_STEPS - 1) await this.finish();
    else await this.go(this.step + 1);
  }

  private async finish(): Promise<void> {
    if (await this.host.save({ setupCompleted: true })) await this.close(true);
  }

  async go(step: number): Promise<void> {
    if (step < 0 || step >= WIZARD_STEPS) return;
    await this.leave();
    this.step = step;
    const visit = ++this.visit;
    for (const s of this.doc.querySelectorAll<HTMLElement>(".wizard-step")) {
      s.hidden = Number(s.dataset.step) !== step;
    }
    this.el("#wizard-count").textContent = `${step + 1} / ${WIZARD_STEPS}`;
    this.el("#wizard-dots").textContent = "●".repeat(step + 1) + "○".repeat(WIZARD_STEPS - step - 1);
    this.el("#wizard-back").hidden = step === 0;
    this.el("#wizard-next").textContent = step === WIZARD_STEPS - 1 ? "完成" : "下一步";
    await this.enter(step, visit);
  }

  // ---- per-step entry / exit ----------------------------------------------

  private async enter(step: number, visit: number): Promise<void> {
    const s = this.host.settings();
    const b = this.host.backend;
    if (step === 0) {
      this.el<HTMLInputElement>("#wz-key-anthropic").value = "";
      this.el("#wz-test-status").textContent = "";
      const keys = await b.secretStatus();
      if (visit === this.visit) this.el("#wz-anthropic-status").textContent = SOURCE_TEXT[keys.anthropic];
    } else if (step === 1) {
      this.el<HTMLInputElement>("#wz-key-deepgram").value = "";
      for (const r of this.doc.querySelectorAll<HTMLInputElement>('input[name="wz-engine"]')) {
        r.checked = r.value === s.sttEngine;
      }
      const [keys, models, gpu] = await Promise.all([
        b.secretStatus(),
        b.whisperModels(),
        b.detectGpu().catch(() => null),
      ]);
      if (visit !== this.visit) return;
      this.models = models;
      this.gpu = gpu;
      this.el("#wz-deepgram-status").textContent = SOURCE_TEXT[keys.deepgram];
      const suggestion = suggestedModel(gpu);
      const label = models.find((m) => m.id === suggestion)?.label ?? suggestion;
      this.el("#wz-gpu").textContent = gpu
        ? `偵測到 GPU：${gpu} → 建議 ${label}`
        : `沒有偵測到可用的 GPU → 建議 ${label}（用 CPU 也夠快）`;
      // Keep a model that is already downloaded; otherwise preselect the suggestion.
      const current = models.find((m) => m.id === s.whisperModel);
      this.fillModels(current?.installed ? s.whisperModel : suggestion);
      this.renderEngine();
    } else if (step === 2) {
      this.el<HTMLInputElement>("#wz-capture-mic").checked = s.captureMic;
      try {
        this.devices = await b.audioDevices();
      } catch (e) {
        this.devices = { outputs: [], inputs: [], defaultOutput: null, defaultInput: null };
        this.el('.wz-meter[data-speaker="them"] .hint').textContent = `無法列出音訊裝置：${e}`;
      }
      if (visit !== this.visit) return;
      this.fillDevice("#wz-output-device", this.devices.outputs, this.devices.defaultOutput, s.outputDevice);
      this.fillDevice("#wz-input-device", this.devices.inputs, this.devices.defaultInput, s.inputDevice);
      await this.startMeters();
    } else if (step === 3) {
      this.el("#wz-trial-lines").replaceChildren();
      this.el("#wz-trial-result").textContent = "";
      this.el("#wz-trial-left").textContent = "";
      this.el("#wz-trial-fail").hidden = true;
      this.el("#wz-trial").textContent = "開始試聽";
    } else if (step === 4) {
      this.el<HTMLInputElement>("#wz-stealth").checked = s.stealth;
      this.el("#wz-shot-status").textContent = "";
      this.el<HTMLImageElement>("#wz-shot-img").hidden = true;
    }
  }

  /** Stop whatever the current step runs (meters, trial). */
  private async leave(): Promise<void> {
    if (this.step === 2) await this.stopMeters();
    if (this.step === 3 && this.trialRunning) await this.stopTrial(false);
  }

  /** Write the step's settings. False keeps the wizard on this step. */
  private async commit(step: number): Promise<boolean> {
    const b = this.host.backend;
    try {
      if (step === 0) {
        const key = this.el<HTMLInputElement>("#wz-key-anthropic").value.trim();
        if (key) await b.setSecret("anthropic", key);
        return true;
      }
      if (step === 1) {
        const key = this.el<HTMLInputElement>("#wz-key-deepgram").value.trim();
        if (key) await b.setSecret("deepgram", key);
        return this.host.save({ sttEngine: this.engine(), whisperModel: this.model() });
      }
      if (step === 2) {
        return this.host.save({
          outputDevice: this.el<HTMLSelectElement>("#wz-output-device").value,
          captureMic: this.el<HTMLInputElement>("#wz-capture-mic").checked,
          inputDevice: this.el<HTMLSelectElement>("#wz-input-device").value,
        });
      }
      if (step === 4) {
        const stealth = this.el<HTMLInputElement>("#wz-stealth").checked;
        return stealth === this.host.settings().stealth || this.host.save({ stealth });
      }
      return true;
    } catch (e) {
      this.stepError(String(e));
      return false;
    }
  }

  private stepError(message: string): void {
    const target = ["#wz-test-status", "#wz-download-status", '.wz-meter[data-speaker="them"] .hint', "#wz-trial-result", "#wz-shot-status"][
      this.step
    ];
    this.el(target).textContent = `✗ ${message}`;
  }

  // ---- step 1: key -------------------------------------------------------

  private async testKey(): Promise<void> {
    const status = this.el("#wz-test-status");
    const typed = this.el<HTMLInputElement>("#wz-key-anthropic").value.trim();
    status.textContent = "測試中…";
    try {
      const name = await this.host.testKey(typed || undefined);
      status.textContent = `✓ 金鑰有效，可以使用 ${name}`;
    } catch (e) {
      status.textContent = `✗ 金鑰無效或沒有權限：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  // ---- step 2: engine ----------------------------------------------------

  private engine(): SttEngine {
    return (this.doc.querySelector<HTMLInputElement>('input[name="wz-engine"]:checked')?.value as SttEngine) ?? "deepgram";
  }

  private model(): WhisperModel {
    return this.el<HTMLSelectElement>("#wz-whisper-model").value as WhisperModel;
  }

  private fillModels(selected: WhisperModel): void {
    const select = this.el<HTMLSelectElement>("#wz-whisper-model");
    select.replaceChildren(
      ...this.models.map((m) => {
        const o = this.doc.createElement("option");
        o.value = m.id;
        const tag = m.id === suggestedModel(this.gpu) ? "（建議）" : "";
        o.textContent = `${m.label}${tag}${m.installed ? " ✓ 已下載" : ""}`;
        return o;
      }),
    );
    select.value = selected;
  }

  private renderEngine(): void {
    const whisper = this.engine() === "whisper";
    this.el("#wz-key-deepgram").closest("label")!.classList.toggle("inactive", whisper);
    for (const sel of ["#wz-gpu", "#wz-whisper-model", "#wz-download"]) {
      const row = this.el(sel).closest(".indent") ?? this.el(sel);
      row.classList.toggle("inactive", !whisper);
    }
    this.renderModel();
  }

  private renderModel(): void {
    const m = this.models.find((x) => x.id === this.model());
    const downloading = !this.el("#wz-cancel-download").hidden;
    this.el("#wz-download").hidden = downloading || !m || m.installed;
    if (!downloading) {
      this.el("#wz-download-status").textContent = m?.installed ? "✓ 已下載，可以直接使用" : "";
    }
  }

  private async download(): Promise<void> {
    const model = this.model();
    const status = this.el("#wz-download-status");
    this.el("#wz-download").hidden = true;
    this.el("#wz-cancel-download").hidden = false;
    status.textContent = "開始下載…";
    try {
      await this.host.backend.downloadModel(model);
      this.models = await this.host.backend.whisperModels();
      this.fillModels(model);
      status.textContent = "下載完成，已驗證檔案。";
    } catch (e) {
      status.textContent = `✗ ${e}`;
    } finally {
      this.el("#wz-cancel-download").hidden = true;
      this.el("#wz-download").hidden = !!this.models.find((x) => x.id === this.model())?.installed;
    }
  }

  onDownloadProgress(p: DownloadProgress): void {
    if (!this.opened || this.step !== 1) return;
    const mb = (n: number) => (n / 1_048_576).toFixed(0);
    this.el("#wz-download-status").textContent = p.total
      ? `下載中 ${mb(p.done)} / ${mb(p.total)} MB（${Math.floor((p.done / p.total) * 100)}%）`
      : `下載中 ${mb(p.done)} MB`;
  }

  // ---- step 3: devices ---------------------------------------------------

  private fillDevice(sel: string, names: string[], def: string | null, saved: string): void {
    const select = this.el<HTMLSelectElement>(sel);
    const opts: [string, string][] = [["", `Windows 預設${def ? `（${def}）` : ""}`], ...names.map((n): [string, string] => [n, n])];
    if (saved && !names.includes(saved)) opts.push([saved, `${saved}（目前未連接）`]);
    select.replaceChildren(
      ...opts.map(([value, label]) => {
        const o = this.doc.createElement("option");
        o.value = value;
        o.textContent = label;
        return o;
      }),
    );
    select.value = saved;
  }

  private async startMeters(): Promise<void> {
    if (this.step !== 2) return;
    const mic = this.el<HTMLInputElement>("#wz-capture-mic").checked;
    this.el<HTMLSelectElement>("#wz-input-device").disabled = !mic;
    this.el('.wz-meter[data-speaker="me"]').hidden = !mic;
    this.heard = { them: false, me: false };
    clearTimeout(this.silenceTimer);
    const listening = this.host.isListening();
    for (const speaker of ["them", "me"] as Speaker[]) {
      this.setMeter(speaker, 0);
      this.el(`.wz-meter[data-speaker="${speaker}"] .hint`).textContent = listening
        ? "聆聽中無法測試裝置：先停止聆聽"
        : speaker === "them"
          ? "播放影片或音樂試試"
          : "說句話試試";
    }
    if (listening) {
      // Started from the hotkey while the wizard is open: its levels come from the session's devices.
      await this.queueMeter(() => this.host.backend.stopLevelTest());
      return;
    }
    this.silenceTimer = setTimeout(() => this.renderSilence(), SILENCE_MS);
    const output = this.el<HTMLSelectElement>("#wz-output-device").value;
    const input = mic ? this.el<HTMLSelectElement>("#wz-input-device").value : null;
    const visit = this.visit;
    await this.queueMeter(async () => {
      if (visit !== this.visit || !this.opened) return; // left the step while waiting
      try {
        await this.host.backend.startLevelTest(output, input);
      } catch (e) {
        if (visit === this.visit) this.el('.wz-meter[data-speaker="them"] .hint').textContent = `✗ ${e}`;
      }
    });
  }

  private async stopMeters(): Promise<void> {
    clearTimeout(this.silenceTimer);
    await this.queueMeter(() => this.host.backend.stopLevelTest());
  }

  private queueMeter(task: () => Promise<void>): Promise<void> {
    this.meterChain = this.meterChain.then(task).catch(() => {});
    return this.meterChain;
  }

  /** Listening turned on or off (e.g. the always-on hotkey) while the wizard is open. */
  onListening(): void {
    if (this.opened && this.step === 2) void this.startMeters();
  }

  private renderSilence(): void {
    if (!this.opened || this.step !== 2) return;
    for (const speaker of ["them", "me"] as Speaker[]) {
      if (!this.heard[speaker]) {
        this.el(`.wz-meter[data-speaker="${speaker}"] .hint`).textContent =
          speaker === "them" ? "沒收到聲音：換一個裝置，或確認有在播放" : "沒收到聲音：換一個麥克風，或靠近一點說話";
      }
    }
  }

  private setMeter(speaker: Speaker, level: number): void {
    this.el<HTMLElement>(`.wz-meter[data-speaker="${speaker}"] .fill`).style.width = `${levelToPct(level).toFixed(0)}%`;
  }

  onAudioLevel(p: AudioLevelPayload): void {
    if (!this.opened || this.step !== 2 || this.host.isListening()) return;
    this.setMeter(p.speaker, p.level);
    if (p.level >= HEARD_LEVEL && !this.heard[p.speaker]) {
      this.heard[p.speaker] = true;
      this.el(`.wz-meter[data-speaker="${p.speaker}"] .hint`).textContent = "有收到聲音 ✓";
    }
  }

  // ---- step 4: trial -----------------------------------------------------

  private async toggleTrial(): Promise<void> {
    if (this.trialRunning) {
      await this.stopTrial(true);
      return;
    }
    this.el("#wz-trial-lines").replaceChildren();
    this.el("#wz-trial-result").textContent = "啟動中…";
    this.el("#wz-trial-fail").hidden = true;
    this.trialText = false;
    this.trialRunning = true;
    this.el("#wz-trial").textContent = "停止";
    const visit = this.visit;
    this.keepListening = this.host.isListening();
    // Already listening (started from the hotkey): restart, so the trial uses the settings picked here.
    if (this.keepListening) await this.host.stopListening();
    if (!(await this.host.startListening()) || visit !== this.visit) {
      if (visit === this.visit) {
        this.trialRunning = false;
        this.el("#wz-trial").textContent = "開始試聽";
        this.el("#wz-trial-result").textContent = "✗ 無法開始聆聽（看上方的錯誤訊息）";
        this.el("#wz-trial-fail").hidden = false;
      }
      return;
    }
    this.el("#wz-trial-result").textContent = "";
    this.trialEnd = Date.now() + TRIAL_MS;
    this.tickTrial();
    this.trialTimer = setInterval(() => this.tickTrial(), 250);
  }

  private tickTrial(): void {
    const left = Math.max(0, Math.ceil((this.trialEnd - Date.now()) / 1000));
    this.el("#wz-trial-left").textContent = `剩 ${left} 秒`;
    if (left === 0) void this.stopTrial(true);
  }

  private async stopTrial(showResult: boolean): Promise<void> {
    clearInterval(this.trialTimer);
    if (!this.trialRunning) return;
    this.trialRunning = false;
    if (!this.keepListening) await this.host.stopListening();
    this.el("#wz-trial").textContent = "再試一次";
    this.el("#wz-trial-left").textContent = "";
    if (!showResult) return;
    this.el("#wz-trial-result").textContent = this.trialText ? "✓ 逐字稿正常。" : "✗ 沒有收到文字。";
    this.el("#wz-trial-fail").hidden = this.trialText;
  }

  onTranscript(p: TranscriptPayload): void {
    if (!this.opened || this.step !== 3 || !this.trialRunning || !p.text.trim()) return;
    this.trialText = true;
    const box = this.el("#wz-trial-lines");
    // One line per speaker for the interim text; a final line stays.
    let line = box.querySelector<HTMLElement>(`.interim[data-speaker="${p.speaker}"]`);
    if (!line) {
      line = this.doc.createElement("div");
      line.dataset.speaker = p.speaker;
      const who = this.doc.createElement("span");
      who.className = "who";
      who.textContent = p.speaker === "them" ? "對方" : "我";
      line.append(who, this.doc.createElement("span"));
      box.append(line);
    }
    line.lastElementChild!.textContent = p.text;
    line.classList.toggle("interim", !p.isFinal);
  }

  // ---- step 5: stealth ---------------------------------------------------

  /** Stealth applies at once (as everywhere else), so the screenshot test shows the real state. */
  private async toggleStealth(): Promise<void> {
    const box = this.el<HTMLInputElement>("#wz-stealth");
    if (!(await this.host.save({ stealth: box.checked }))) box.checked = this.host.settings().stealth;
    this.el<HTMLImageElement>("#wz-shot-img").hidden = true;
    this.el("#wz-shot-status").textContent = "";
  }

  private async screenshotTest(): Promise<void> {
    const status = this.el("#wz-shot-status");
    const img = this.el<HTMLImageElement>("#wz-shot-img");
    status.textContent = "截圖中…";
    try {
      const shot = await this.host.backend.captureScreen();
      img.src = `data:${shot.mediaType};base64,${shot.data}`;
      img.hidden = false;
      status.textContent = this.host.settings().stealth
        ? "縮圖裡看不到這個視窗 = 隱身正常 ✓"
        : "隱身關閉中：縮圖裡會看到這個視窗。";
    } catch (e) {
      status.textContent = `✗ 截圖失敗：${e}`;
    }
  }
}
