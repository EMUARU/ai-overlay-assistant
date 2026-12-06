// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/api";
import { acceleratorFromEvent, App, SLOW_PREFIX } from "../src/app";
import { AutoAnswerer } from "../src/autoAnswer";
import { Assistant } from "../src/llm";
import type { Settings } from "../src/types";
import { fakeFetch, sseResponse, streamBody } from "./helpers";

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));

import { TEST_SETTINGS as defaults } from "./settings";

function fakeBackend(overrides: Partial<Backend> = {}) {
  const handlers = new Map<string, (p: unknown) => void>();
  const backend: Backend = {
    getSettings: vi.fn(async () => structuredClone(defaults)),
    saveSettings: vi.fn(async () => {}),
    secretStatus: vi.fn(async () => ({ anthropic: "missing" as const, deepgram: "stored" as const })),
    setSecret: vi.fn(async () => ({ anthropic: "stored" as const, deepgram: "stored" as const })),
    getAnthropicKey: vi.fn(async () => "sk-ant-test"),
    captureScreen: vi.fn(async () => ({ mediaType: "image/jpeg" as const, data: "SU1H", width: 4, height: 3 })),
    audioDevices: vi.fn(async () => ({
      outputs: ["喇叭 (Realtek)", "耳機 (USB)"],
      inputs: ["麥克風 (USB)"],
      defaultOutput: "喇叭 (Realtek)",
      defaultInput: "麥克風 (USB)",
    })),
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(async () => {}),
    uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: null })),
    setClickThrough: vi.fn(async () => {}),
    whisperModels: vi.fn(async () => [
      { id: "small" as const, file: "ggml-small.bin", size: 1, sha256: "x", label: "small", installed: true },
      { id: "base" as const, file: "ggml-base.bin", size: 1, sha256: "x", label: "base", installed: false },
    ]),
    downloadModel: vi.fn(async () => {}),
    cancelDownload: vi.fn(async () => {}),
    hideOverlay: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => true),
    quitApp: vi.fn(async () => {}),
    startResize: vi.fn(async () => {}),
    resetWindow: vi.fn(async () => {}),
    appVersion: vi.fn(async () => "0.2.0"),
    frontendReady: vi.fn(async () => {}),
    on: vi.fn(async (event: string, h: (p: never) => void) => {
      handlers.set(event, h as (p: unknown) => void);
      return () => handlers.delete(event);
    }),
    ...overrides,
  };
  const emit = (event: string, payload: unknown) => handlers.get(event)?.(payload);
  return { backend, emit };
}

async function setup(overrides: Partial<Backend> = {}, chunks = ["**建議**：先談專案經驗"]) {
  document.body.innerHTML = body;
  const { backend, emit } = fakeBackend(overrides);
  const f = fakeFetch(() => sseResponse(streamBody(chunks)));
  const assistant = new Assistant({ getApiKey: () => backend.getAnthropicKey(), fetch: f.fetch });
  const copied: string[] = [];
  const app = new App(document, {
    backend,
    assistant,
    schedule: (fn) => fn(),
    // Zero delay so the auto-answer fires on the next tick in tests.
    autoAnswerer: (onTrigger) => new AutoAnswerer({ delayMs: 0, cooldownMs: 0, onTrigger }),
    copyText: async (t) => {
      copied.push(t);
    },
  });
  await app.init();
  app.auto.setDelay(0);
  return { app, backend, emit, requests: f.requests, copied };
}

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("App", () => {
  it("starts up, reports readiness and warns about a missing key", async () => {
    const { backend } = await setup();
    expect(backend.frontendReady).toHaveBeenCalledOnce();
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("Anthropic 金鑰");
    expect($("#btn-listen").textContent).toBe("○ 開始聆聽");
    expect($("#btn-listen").getAttribute("aria-pressed")).toBe("false");
    expect($("#status").textContent).toBe(""); // nothing unusual
    expect($("#transcript").textContent).toContain("開始聆聽");
  });

  it("renders live transcript lines with speaker labels", async () => {
    const { emit } = await setup();
    emit("transcript", { speaker: "them", text: "請自我介紹", isFinal: true, start: 0, duration: 1 });
    emit("transcript", { speaker: "me", text: "好的我", isFinal: false, start: 1, duration: 1 });
    const lines = document.querySelectorAll("#transcript .line");
    expect(lines).toHaveLength(2);
    expect(lines[0].textContent).toBe("對方請自我介紹");
    expect(lines[1].classList.contains("interim")).toBe(true);
    expect(lines[1].querySelector(".who")!.textContent).toBe("我");
  });

  it("assist hotkey sends transcript + screenshot and renders the answer", async () => {
    const { emit, backend, requests } = await setup();
    emit("transcript", { speaker: "them", text: "你最大的缺點是什麼？", isFinal: true, start: 0, duration: 1 });
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>建議</strong>"));
    expect(backend.captureScreen).toHaveBeenCalledOnce();
    const content = requests[0].body.messages[0].content;
    expect(content[0].source.data).toBe("SU1H");
    expect(content[1].text).toContain("對方：你最大的缺點是什麼？");
    expect($("#btn-stop").hidden).toBe(true);
  });

  it("answers from the transcript when the screenshot fails", async () => {
    const { requests } = await setup({ captureScreen: vi.fn(async () => Promise.reject("no monitor")) });
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages[0].content[0].type).toBe("text");
  });

  it("screen mode reports a failed screenshot", async () => {
    const { requests } = await setup({ captureScreen: vi.fn(async () => Promise.reject("no monitor")) });
    $("#actions [data-mode=screen]").click();
    await vi.waitFor(() => expect($("#answer .error")?.textContent).toContain("截圖失敗"));
    expect(requests).toHaveLength(0);
  });

  it("typed questions are sent and only attach a screenshot when asked", async () => {
    const { requests, backend } = await setup();
    ($("#prompt") as HTMLInputElement).value = "什麼是 CAP 定理？";
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(backend.captureScreen).not.toHaveBeenCalled();
    expect(requests[0].body.messages[0].content[0].text).toContain("什麼是 CAP 定理？");
    expect(($("#prompt") as HTMLInputElement).value).toBe("");
  });

  it("listening and click-through events update the status line", async () => {
    const { emit } = await setup();
    emit("listening", true);
    expect($("#btn-listen").textContent).toBe("● 聆聽中");
    expect($("#btn-listen").getAttribute("aria-pressed")).toBe("true");
    expect($("#btn-listen").classList.contains("on")).toBe(true);
    // State is said once: the title bar stays quiet while all is normal.
    expect($("#status").textContent).toBe("");
    emit("stt-status", { speaker: "them", state: "reconnecting", message: "網路中斷" });
    expect($("#status").textContent).toContain("重新連線中");
    expect($("#btn-listen").textContent).toBe("◌ 重新連線中");
    emit("click-through", true);
    expect($("#status").textContent).toContain("滑鼠穿透中（Ctrl+Shift+X 關閉）");
  });

  it("a fatal STT error stops listening and shows why", async () => {
    const { emit, backend } = await setup();
    emit("stt-status", { speaker: "them", state: "fatal", message: "Deepgram 金鑰無效或沒有權限（HTTP 401）" });
    expect(backend.stopListening).toHaveBeenCalled();
    expect($("#banner").textContent).toContain("HTTP 401");
  });

  it("the listen button starts and stops", async () => {
    const { emit, backend } = await setup();
    $("#btn-listen").click();
    await flush();
    expect(backend.startListening).toHaveBeenCalled();
    emit("listening", true);
    $("#btn-listen").click();
    await flush();
    expect(backend.stopListening).toHaveBeenCalled();
  });

  it("the Whisper loading notice goes away once speech comes through", async () => {
    const { emit, backend } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    $("#btn-listen").click();
    await flush();
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("正在載入本機 Whisper 模型");
    emit("listening", true); // sent once the model has loaded
    expect($("#banner").hidden).toBe(true);
    // Also when the model reports ready first.
    emit("listening", false);
    $("#btn-listen").click();
    await flush();
    expect($("#banner").hidden).toBe(false);
    emit("stt-status", { speaker: "them", state: "connected", message: "GPU：RTX 3060" });
    expect($("#banner").hidden).toBe(true);
  });

  it("clear empties transcript and answer", async () => {
    const { emit } = await setup();
    emit("transcript", { speaker: "them", text: "hello", isFinal: true, start: 0, duration: 1 });
    $("#btn-clear").click();
    expect(document.querySelectorAll("#transcript .line")).toHaveLength(0);
    expect($("#answer").textContent).toContain("建議回答");
  });

  it("settings round trip: fill, edit, save", async () => {
    const { backend, app } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    expect($("#main-view").hidden).toBe(true);
    expect(document.querySelectorAll("#hotkey-fields input")).toHaveLength(11);
    await vi.waitFor(() => expect($("#app-version").textContent).toBe("版本 0.2.0"));
    await vi.waitFor(() => expect(($("#output-device") as HTMLSelectElement).options.length).toBe(3));
    expect($("#output-device").textContent).toContain("Windows 預設（喇叭 (Realtek)）");
    expect(($("#settings-preset") as HTMLSelectElement).value).toBe("interview");
    expect($("#preset-description").textContent).toContain("STAR");
    expect($("#anthropic-status").textContent).toContain("未設定");
    expect($("#whisper-model").textContent).toContain("✓ 已下載");

    const form = $("#settings-form") as HTMLFormElement;
    (form.elements.namedItem("llmModel") as HTMLSelectElement).value = "claude-sonnet-5-5";
    (form.elements.namedItem("captureMic") as HTMLInputElement).checked = true;
    (form.elements.namedItem("userContext") as HTMLTextAreaElement).value = "我的履歷";
    (form.elements.namedItem("hotkey.assist") as HTMLInputElement).value = "Ctrl+J";
    (form.elements.namedItem("proxy") as HTMLInputElement).value = " http://127.0.0.1:7890 ";
    (form.elements.namedItem("anthropicWorkspaceId") as HTMLInputElement).value = " wrkspc_01Ab ";
    ($("#key-anthropic") as HTMLInputElement).value = "  sk-ant-new  ";
    (form.elements.namedItem("outputDevice") as HTMLSelectElement).value = "耳機 (USB)";
    (form.elements.namedItem("promptPreset") as HTMLSelectElement).value = "coding";
    (form.elements.namedItem("customPrompt") as HTMLTextAreaElement).value = "用 Go 回答";
    (form.elements.namedItem("stealth") as HTMLInputElement).checked = false;
    form.dispatchEvent(new Event("submit", { cancelable: true }));

    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.llmModel).toBe("claude-sonnet-5-5");
    expect(saved.captureMic).toBe(true);
    expect(saved.userContext).toBe("我的履歷");
    expect(saved.hotkeys.assist).toBe("Ctrl+J");
    expect(saved.proxy).toBe("http://127.0.0.1:7890");
    expect(saved.anthropicWorkspaceId).toBe("wrkspc_01Ab");
    expect(saved.outputDevice).toBe("耳機 (USB)");
    expect(saved.inputDevice).toBe("");
    expect(saved.promptPreset).toBe("coding");
    expect(saved.customPrompt).toBe("用 Go 回答");
    expect(saved.stealth).toBe(false);
    expect(saved.hotkeys.toggleOverlay).toBe("Ctrl+Backslash");
    expect(saved.transcriptContextChars).toBe(6000);
    expect(saved.opacity).toBe(0.85);
    expect(backend.setSecret).toHaveBeenCalledExactlyOnceWith("anthropic", "sk-ant-new");
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(true));
    expect(app.settings.llmModel).toBe("claude-sonnet-5-5");
  });

  it("keeps a saved device that is unplugged selectable", async () => {
    const { app } = await setup();
    app.settings.inputDevice = "舊麥克風";
    $("#btn-settings").click();
    await vi.waitFor(() => expect(($("#input-device") as HTMLSelectElement).options.length).toBe(3));
    expect(($("#input-device") as HTMLSelectElement).value).toBe("舊麥克風");
    expect($("#input-device").textContent).toContain("舊麥克風（目前未連接）");
  });

  it("records a hotkey from a key press", async () => {
    await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    const input = document.querySelector<HTMLInputElement>('input[name="hotkey.toggleStealth"]')!;
    const ev = new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, altKey: true, cancelable: true });
    input.dispatchEvent(ev);
    expect(input.value).toBe("Ctrl+Alt+K");
    expect(ev.defaultPrevented).toBe(true);
    $("#btn-reset-hotkeys").click();
    expect(input.value).toBe("Ctrl+Shift+H");
  });

  it("tests the typed key before saving", async () => {
    const { requests } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    ($("#key-anthropic") as HTMLInputElement).value = "sk-ant-usr-typed";
    $("#btn-test-key").click();
    await vi.waitFor(() => expect($("#test-key-status").textContent).not.toBe("測試中…"));
    expect(requests[0].url).toContain("/v1/models/claude-opus-5-5");
    const h = requests[0].headers;
    expect(h["authorization"] ?? h["x-api-key"]).toContain("sk-ant-usr-typed");
  });

  it("a rejected save keeps the form open with the reason", async () => {
    const { backend } = await setup({
      saveSettings: vi.fn(async () => Promise.reject("快捷鍵 Ctrl+J 同時用在 Assist 與 MoveUp")),
    });
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    ($("#settings-form") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($("#settings-error").hidden).toBe(false));
    expect($("#settings-error").textContent).toContain("同時用在");
    expect($("#settings-view").hidden).toBe(false);
    expect(backend.setSecret).not.toHaveBeenCalled();
  });

  it("answers automatically when the other side asks a question", async () => {
    const { emit, requests, backend } = await setup();
    emit("listening", true);
    emit("transcript", { speaker: "them", text: "你為什麼想換工作？", isFinal: true, start: 0, duration: 1 });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(backend.captureScreen).toHaveBeenCalled();
    const text = requests[0].body.messages[0].content[1].text;
    expect(text).toContain("對方剛剛的問題：你為什麼想換工作？");
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>建議</strong>"));
  });

  it("does not auto-answer statements, when not listening, or when turned off", async () => {
    const { emit, requests, app } = await setup();
    emit("transcript", { speaker: "them", text: "你好嗎？", isFinal: true, start: 0, duration: 1 }); // not listening
    emit("listening", true);
    emit("transcript", { speaker: "them", text: "我們開始吧。", isFinal: true, start: 0, duration: 1 });
    app.settings.autoAnswer = false;
    app.auto.enabled = false;
    emit("transcript", { speaker: "them", text: "你會什麼語言？", isFinal: true, start: 0, duration: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(requests).toHaveLength(0);
  });

  it("an auto answer never replaces a manual request still taking its screenshot", async () => {
    let release!: () => void;
    const shot = { mediaType: "image/jpeg" as const, data: "SU1H", width: 4, height: 3 };
    const captureScreen = vi.fn(
      () => new Promise<typeof shot>((res) => (release = () => res(shot))),
    );
    const { emit, requests } = await setup({ captureScreen });
    emit("listening", true);
    emit("hotkey", "assist"); // manual run, now waiting on the screenshot
    emit("transcript", { speaker: "them", text: "你為什麼想換工作？", isFinal: true, start: 0, duration: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(captureScreen).toHaveBeenCalledOnce(); // the auto answer did not start
    release();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages[0].content.at(-1).text).not.toContain("對方剛剛的問題");
  });

  it("stop during the screenshot cancels the request", async () => {
    let release!: () => void;
    const shot = { mediaType: "image/jpeg" as const, data: "SU1H", width: 4, height: 3 };
    const captureScreen = vi.fn(
      () => new Promise<typeof shot>((res) => (release = () => res(shot))),
    );
    const { emit, requests } = await setup({ captureScreen });
    emit("hotkey", "assist");
    await flush();
    $("#btn-stop").click();
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(requests).toHaveLength(0);
    expect($("#btn-stop").hidden).toBe(true);
  });

  it("the 👁 button turns stealth off and on, and the status warns while visible", async () => {
    const { backend } = await setup();
    $("#btn-stealth").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(1));
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].stealth).toBe(false);
    expect($("#btn-stealth").textContent).toBe("⚠ 未隱身");
    expect($("#btn-stealth").getAttribute("aria-pressed")).toBe("false");
    expect($("#btn-stealth").classList.contains("stealth-off")).toBe(true);
    $("#btn-stealth").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(2));
    expect($("#btn-stealth").textContent).toBe("👁 隱身中");
  });

  it("stealth stays in sync between the header, the open settings form and hotkeys", async () => {
    const { backend, emit } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    const box = document.querySelector<HTMLInputElement>('input[name="stealth"]')!;
    expect(box.checked).toBe(true);
    // Toggled by the hotkey / tray while the form is open.
    emit("settings-changed", { ...defaults, stealth: false });
    expect(box.checked).toBe(false);
    expect($("#btn-stealth").textContent).toBe("⚠ 未隱身");
    // The checkbox applies at once, without pressing save.
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(1));
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].stealth).toBe(true);
    expect($("#btn-stealth").textContent).toBe("👁 隱身中");
    // Saving the form afterwards keeps the current state instead of a stale one.
    ($("#settings-form") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(2));
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[1][0].stealth).toBe(true);
  });

  it("window controls: minimize hides, maximize toggles, close quits", async () => {
    const { backend } = await setup();
    $("#btn-minimize").click();
    expect(backend.hideOverlay).toHaveBeenCalledOnce();
    $("#btn-maximize").click();
    await vi.waitFor(() => expect($("#btn-maximize").title).toBe("還原視窗大小"));
    $("#btn-close").click();
    expect(backend.quitApp).toHaveBeenCalledOnce();
  });

  it("switching the preset in the main window saves it and changes the prompt", async () => {
    const { backend, requests, emit } = await setup();
    const preset = $("#preset") as HTMLSelectElement;
    expect(preset.options.length).toBe(5);
    preset.value = "coding";
    preset.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    emit("hotkey", "assist");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.system[0].text).toContain("**參考程式碼**");
  });

  it("shows audio meters and connection state while listening", async () => {
    const { emit } = await setup();
    expect($("#meters").hidden).toBe(true);
    emit("listening", true);
    expect($("#meters").hidden).toBe(false);
    expect($("#transcript").textContent).toContain("聆聽中");
    expect(document.querySelector<HTMLElement>('.meter[data-speaker="me"]')!.hidden).toBe(true);
    emit("audio-level", { speaker: "them", level: 0.1 }); // -20 dBFS
    expect(document.querySelector<HTMLElement>('.meter[data-speaker="them"] .fill')!.style.width).toBe("67%");
    emit("stt-status", { speaker: "them", state: "reconnecting", message: "x" });
    emit("stt-status", { speaker: "them", state: "error", message: "音訊裝置錯誤" });
    const state = document.querySelector<HTMLElement>('.meter[data-speaker="them"] .state')!;
    expect(state.textContent).toBe("重新連線中"); // a device warning must not hide it
    emit("stt-status", { speaker: "them", state: "connected", message: "" });
    expect(state.textContent).toBe("已連線");
    emit("listening", false);
    expect($("#meters").hidden).toBe(true);
  });

  it("browses earlier answers", async () => {
    const { emit } = await setup();
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>建議</strong>"));
    expect($("#history-pos").textContent).toBe("");
    expect(($("#btn-prev") as HTMLButtonElement).disabled).toBe(true);
    ($("#prompt") as HTMLInputElement).value = "第二題";
    ($("#ask") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($("#history-pos").textContent).toBe("2/2"));
    $("#btn-prev").click();
    expect($("#history-pos").textContent).toBe("1/2");
    expect(($("#btn-next") as HTMLButtonElement).disabled).toBe(false);
    $("#btn-next").click();
    expect($("#history-pos").textContent).toBe("2/2");
    expect(($("#btn-next") as HTMLButtonElement).disabled).toBe(true);
  });

  it("the ⚡ button toggles auto-answer and saves it", async () => {
    const { backend } = await setup();
    expect($("#btn-auto").textContent).toBe("⚡ 自動回答");
    expect($("#btn-auto").getAttribute("aria-pressed")).toBe("true");
    $("#btn-auto").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.autoAnswer).toBe(false);
    expect($("#btn-auto").textContent).toBe("⚡ 自動回答 關");
    expect($("#btn-auto").getAttribute("aria-pressed")).toBe("false");
  });

  it("code blocks move to the code pane with a copy button and a link from the answer", async () => {
    const { emit, copied } = await setup({}, ["**思路**：位元運算\n\n```c\nint f(void) { return 1; }\n```\n\n**複雜度**：O(1)"]);
    const codePane = $('.pane[data-pane="code"]');
    expect(codePane.classList.contains("collapsed")).toBe(true); // nothing to show yet
    emit("hotkey", "assist");
    await vi.waitFor(() => expect(document.querySelector("#code .code-block pre")).not.toBeNull());
    expect(codePane.classList.contains("collapsed")).toBe(false);
    expect(codePane.querySelector(".pane-count")?.textContent).toBe("1");
    expect($("#code .code-head").textContent).toContain("c");
    expect(document.querySelector("#answer pre")).toBeNull();
    expect($("#answer .code-ref").textContent).toContain("程式碼 #1");
    expect($("#answer").textContent).toContain("複雜度");
    ($("#code .copy-code") as HTMLElement).click();
    await vi.waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0].trim()).toBe("int f(void) { return 1; }");
  });

  it("closing the code pane puts code back inline; ＋ brings it back", async () => {
    const { emit, copied } = await setup({}, ["```py\nprint(1)\n```"]);
    emit("hotkey", "assist");
    await vi.waitFor(() => expect(document.querySelector("#code pre")).not.toBeNull());
    ($('.pane[data-pane="code"] .pane-close') as HTMLElement).click();
    expect($('.pane[data-pane="code"]').hidden).toBe(true);
    await vi.waitFor(() => expect(document.querySelector("#answer pre .copy-code")).not.toBeNull());
    ($("#answer pre .copy-code") as HTMLElement).click();
    await vi.waitFor(() => expect(copied[0]?.trim()).toBe("print(1)"));
    ($('#pane-restore .restore-chip[data-pane="code"]') as HTMLElement).click();
    expect($('.pane[data-pane="code"]').hidden).toBe(false);
    await vi.waitFor(() => expect(document.querySelector("#code pre")).not.toBeNull());
  });

  it("panes can be closed, collapsed and are remembered", async () => {
    await setup();
    const transcript = $('.pane[data-pane="transcript"]');
    ($('.pane[data-pane="transcript"] .pane-collapse') as HTMLElement).click();
    expect(transcript.classList.contains("collapsed")).toBe(true);
    ($('.pane[data-pane="transcript"] .pane-close') as HTMLElement).click();
    expect(transcript.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem("paneLayout.v1")!).transcript.visible).toBe(false);
    // A fresh window (same storage) keeps the layout.
    document.body.innerHTML = "";
    await setup();
    expect($('.pane[data-pane="transcript"]').hidden).toBe(true);
    // The last visible pane cannot be closed.
    ($('.pane[data-pane="code"] .pane-close') as HTMLElement).click();
    ($('.pane[data-pane="answer"] .pane-close') as HTMLElement).click();
    expect($('.pane[data-pane="answer"]').hidden).toBe(false);
    expect(($('.pane[data-pane="answer"] .pane-close') as HTMLButtonElement).disabled).toBe(true);
    // Clicking the current preset again restores it.
    $("#btn-layout").click();
    ($('#layout-menu [data-preset="interview"]') as HTMLElement).click();
    expect($('.pane[data-pane="transcript"]').hidden).toBe(false);
    expect(document.querySelectorAll("#panes .pane-splitter")).toHaveLength(2);
  });

  it("closed panes come back from a + button under the panes; title bars toggle", async () => {
    await setup();
    const transcript = $('.pane[data-pane="transcript"]');
    expect($("#pane-restore").hidden).toBe(true);
    ($('.pane[data-pane="transcript"] .pane-close') as HTMLElement).click();
    expect(transcript.hidden).toBe(true);
    const chip = document.querySelector<HTMLElement>('#pane-restore .restore-chip[data-pane="transcript"]')!;
    expect(chip.textContent).toContain("逐字稿");
    chip.click();
    expect(transcript.hidden).toBe(false);
    expect($("#pane-restore").hidden).toBe(true);
    // Clicking anywhere on the title bar collapses / expands.
    ($('.pane[data-pane="transcript"] .pane-title') as HTMLElement).click();
    expect(transcript.classList.contains("collapsed")).toBe(true);
    ($('.pane[data-pane="transcript"] .pane-head') as HTMLElement).click();
    expect(transcript.classList.contains("collapsed")).toBe(false);
    // The empty code pane opens too (to show its hint) and closes again.
    const code = $('.pane[data-pane="code"]');
    expect(code.classList.contains("collapsed")).toBe(true);
    ($('.pane[data-pane="code"] .pane-head') as HTMLElement).click();
    expect(code.classList.contains("collapsed")).toBe(false);
    expect($("#code").textContent).toContain("程式碼會顯示在這裡");
    ($('.pane[data-pane="code"] .pane-collapse') as HTMLElement).click();
    expect(code.classList.contains("collapsed")).toBe(true);
    // The tool area of a title bar ("1/3", gaps between buttons) does not toggle.
    const answer = $('.pane[data-pane="answer"]');
    ($("#history-pos") as HTMLElement).click();
    expect(answer.classList.contains("collapsed")).toBe(false);
    expect($('.pane[data-pane="answer"] .pane-collapse').getAttribute("aria-expanded")).toBe("true");
  });

  it("tunes mic gain and sensitivity live from the meter", async () => {
    const { emit, backend } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper", captureMic: true });
    emit("settings-changed", { ...defaults, sttEngine: "whisper", captureMic: true });
    emit("listening", true);
    const meter = $('.meter[data-speaker="me"]');
    const line = meter.querySelector<HTMLElement>(".threshold")!;
    expect(line.hidden).toBe(false);
    const before = parseFloat(line.style.left);
    // Quiet speech below the threshold shows dim, above it bright.
    const fill = meter.querySelector<HTMLElement>(".fill")!;
    emit("audio-level", { speaker: "me", level: 0.003 });
    expect(fill.classList.contains("speech")).toBe(false);

    ($('.meter[data-speaker="me"] .tune') as HTMLElement).click();
    const pop = $("#tune-popover");
    expect(pop.hidden).toBe(false);
    expect(pop.textContent).toContain("麥克風");
    const gain = pop.querySelector<HTMLInputElement>(".tune-gain")!;
    const sens = pop.querySelector<HTMLInputElement>(".tune-sens")!;
    expect(gain.max).toBe("8");
    gain.value = "3";
    gain.dispatchEvent(new Event("input"));
    sens.value = "9";
    sens.dispatchEvent(new Event("input"));
    expect(parseFloat(line.style.left)).toBeLessThan(before);
    emit("audio-level", { speaker: "me", level: 0.003 });
    expect(fill.classList.contains("speech")).toBe(true);
    await vi.waitFor(() =>
      expect(backend.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ micGain: 3, micSensitivity: 9 })),
    );
    // The settings form shows the same values.
    expect(($('[name="micGain"]') as HTMLInputElement).value).toBe("3");
    expect($("#mic-sens-value").textContent).toBe("9");
    // Reset, and clicking elsewhere closes it.
    (pop.querySelector(".tune-reset") as HTMLElement).click();
    expect(gain.value).toBe("1");
    document.body.click();
    expect(pop.hidden).toBe(true);
  });

  it("the status line follows the engine and opens settings", async () => {
    const { emit, backend } = await setup();
    const line = $("#status-line");
    expect(line.textContent).toContain("Deepgram nova-3 · 未聆聽");
    expect(line.textContent).toContain("Claude Opus 5.5");
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    // Real backend order: starting -> (model loads) -> worker Connected -> listening.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      emit("listening-starting", null);
      expect(line.textContent).toContain("Whisper small · 載入模型中… 0 秒");
      expect(line.dataset.state).toBe("loading");
      vi.advanceTimersByTime(3000);
      expect(line.textContent).toContain("載入模型中… 3 秒");
    } finally {
      vi.useRealTimers();
    }
    emit("stt-status", { speaker: "them", state: "connected", message: "GPU：RTX 3060" });
    expect(line.textContent).toContain("Whisper small · GPU");
    emit("listening", true);
    expect(line.textContent).toContain("Whisper small · GPU");
    expect(line.dataset.state).toBe("ready");
    line.click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
  });

  it("a hotkey start shows the loading state and banner; a failed start clears them", async () => {
    const { emit, backend } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening-starting", null); // started from Rust, the UI never called startListening
    expect($("#status-line").dataset.state).toBe("loading");
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("正在載入本機 Whisper 模型");
    emit("listening", false); // e.g. the model file was missing
    expect($("#status-line").dataset.state).toBe("idle");
    expect($("#banner").hidden).toBe(true);
  });

  it("hides the threshold line for Deepgram and never highlights speech there", async () => {
    const { emit } = await setup();
    emit("listening", true);
    expect($('.meter[data-speaker="them"] .threshold').hidden).toBe(true);
    emit("audio-level", { speaker: "them", level: 0.5, threshold: 0 });
    expect($('.meter[data-speaker="them"] .fill').classList.contains("speech")).toBe(false);
  });

  it("the threshold line follows the detector's real threshold (background noise)", async () => {
    const { emit, backend } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening", true);
    const meter = $('.meter[data-speaker="them"]');
    const line = meter.querySelector<HTMLElement>(".threshold")!;
    const fill = meter.querySelector<HTMLElement>(".fill")!;
    const quiet = parseFloat(line.style.left);
    // A fan raised the noise floor: 0.02 is above the fixed floor but not speech.
    emit("audio-level", { speaker: "them", level: 0.02, threshold: 0.05 });
    expect(parseFloat(line.style.left)).toBeGreaterThan(quiet);
    expect(fill.classList.contains("speech")).toBe(false);
    emit("audio-level", { speaker: "them", level: 0.2, threshold: 0.05 });
    expect(fill.classList.contains("speech")).toBe(true);
  });

  it("keeps the saved tuning when the backend refuses a change, Esc closes the panel", async () => {
    const { emit, backend } = await setup();
    (backend.saveSettings as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("麥克風增益必須介於 0.5 與 8 倍之間"));
    emit("listening", true);
    ($('.meter[data-speaker="them"] .tune') as HTMLElement).click();
    const pop = $("#tune-popover");
    const gain = pop.querySelector<HTMLInputElement>(".tune-gain")!;
    expect(document.activeElement).toBe(gain);
    gain.value = "3";
    gain.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect($("#banner").textContent).toContain("增益"));
    await vi.waitFor(() => expect(gain.value).toBe("1"));
    pop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(pop.hidden).toBe(true);
    expect(document.activeElement).toBe($('.meter[data-speaker="them"] .tune'));
  });

  it("shows whether Whisper runs on the GPU or the CPU", async () => {
    const { emit, backend } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening", true);
    const state = document.querySelector<HTMLElement>('.meter[data-speaker="them"] .state')!;
    emit("stt-status", { speaker: "them", state: "connected", message: "GPU：NVIDIA GeForce RTX 3060" });
    await vi.waitFor(() => expect(state.textContent).toBe("本機 · GPU"));
    expect(state.title).toContain("RTX 3060");
    emit("stt-status", { speaker: "them", state: "connected", message: "CPU（8 執行緒）" });
    expect(state.textContent).toBe("本機 · CPU");
  });

  it("a slow-Whisper warning offers one-click fixes and does not mark the connection broken", async () => {
    const { emit, backend } = await setup();
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening", true);
    emit("stt-status", { speaker: "them", state: "connected", message: "CPU（4 執行緒）" });
    emit("stt-status", { speaker: "them", state: "error", message: `${SLOW_PREFIX}這台電腦只能用 CPU 跑 Whisper` });
    await vi.waitFor(() => expect($("#banner").hidden).toBe(false));
    const state = document.querySelector<HTMLElement>('.meter[data-speaker="them"] .state')!;
    expect(state.classList.contains("bad")).toBe(false);
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("#banner button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["改用 base 模型（最快）", "改用 Deepgram（雲端、即時）"]);
    buttons[0].click();
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalled());
    expect(backend.downloadModel).toHaveBeenCalledWith("base");
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0];
    expect(saved.whisperModel).toBe("base");
    expect(backend.stopListening).toHaveBeenCalled();
  });

  it("one A− / A+ pair changes transcript and answer fonts together", async () => {
    const { backend } = await setup();
    ($('#layout-menu [data-font="both"][data-step="-1"]') as HTMLElement).click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(saved.transcriptFontSize).toBe(11);
    expect(saved.fontSize).toBe(12);
    expect(document.querySelectorAll("[data-font]")).toHaveLength(2);
  });

  it("Deepgram model is a dropdown with a custom option and a language check", async () => {
    const { backend } = await setup({
      getSettings: vi.fn(async () => ({ ...defaults, sttEngine: "deepgram" as const, deepgramModel: "nova-3-general" })),
    });
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    const form = $("#settings-form") as HTMLFormElement;
    const model = form.elements.namedItem("deepgramModel") as HTMLSelectElement;
    const custom = form.elements.namedItem("deepgramModelCustom") as HTMLInputElement;
    // An unknown stored name shows up as "custom" with the name filled in.
    expect([...model.options].map((o) => o.value)).toEqual(["nova-3", "nova-2", "nova-3-medical", "custom"]);
    expect(model.value).toBe("custom");
    expect(custom.value).toBe("nova-3-general");
    expect($("#deepgram-custom-row").hidden).toBe(false);
    expect($("#deepgram-warning").hidden).toBe(true);

    model.value = "nova-2";
    model.dispatchEvent(new Event("change"));
    expect($("#deepgram-custom-row").hidden).toBe(true);
    const lang = form.elements.namedItem("sttLanguage") as HTMLSelectElement;
    lang.value = "multi";
    lang.dispatchEvent(new Event("change"));
    expect($("#deepgram-warning").hidden).toBe(false);
    expect($("#deepgram-warning").textContent).toContain("nova-2 不支援");
    // No warning when Whisper is the engine.
    const engine = form.elements.namedItem("sttEngine") as HTMLSelectElement;
    engine.value = "whisper";
    engine.dispatchEvent(new Event("change"));
    expect($("#deepgram-warning").hidden).toBe(true);

    engine.value = "deepgram";
    lang.value = "zh-TW";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].deepgramModel).toBe("nova-2");
  });

  it("A− / A+ change the answer font size and save it", async () => {
    const { backend } = await setup();
    ($('#layout-menu [data-font="both"][data-step="1"]') as HTMLElement).click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].fontSize).toBe(14);
    await vi.waitFor(() => expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("14px"));
  });

  it("copies the answer and exports the session", async () => {
    const { emit, copied } = await setup();
    emit("transcript", { speaker: "them", text: "什麼是 RAII？", isFinal: true, start: 0, duration: 1 });
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>"));
    $("#btn-copy").click();
    await vi.waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toBe("**建議**：先談專案經驗");
    $("#btn-export").click();
    await vi.waitFor(() => expect(copied).toHaveLength(2));
    expect(copied[1]).toContain("- **對方**：什麼是 RAII？");
    expect(copied[1]).toContain("## AI 回答");
    expect(copied[1]).toContain("**建議**：先談專案經驗");
  });

  it("applies font size and opacity from settings", async () => {
    await setup();
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("13px");
    expect(document.documentElement.style.getPropertyValue("--panel-alpha")).toBe("0.85");
  });

  it("shows model download progress", async () => {
    const { emit } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    emit("model-download", { model: "small", done: 50 * 1_048_576, total: 100 * 1_048_576 });
    expect($("#download-status").textContent).toBe("下載中 50 / 100 MB（50%）");
  });
});

describe("acceleratorFromEvent", () => {
  const ev = (o: Partial<KeyboardEvent>) =>
    ({ key: "", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...o }) as KeyboardEvent;
  it("builds accelerators the backend accepts", () => {
    expect(acceleratorFromEvent(ev({ key: "H", code: "KeyH", ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+H");
    expect(acceleratorFromEvent(ev({ key: "\\", code: "Backslash", ctrlKey: true }))).toBe("Ctrl+Backslash");
    expect(acceleratorFromEvent(ev({ key: "ArrowUp", code: "ArrowUp", ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+ArrowUp");
    expect(acceleratorFromEvent(ev({ key: "1", code: "Digit1", altKey: true }))).toBe("Alt+1");
    expect(acceleratorFromEvent(ev({ key: "F9", code: "F9" }))).toBe("F9");
  });
  it("ignores plain typing and lone modifiers", () => {
    expect(acceleratorFromEvent(ev({ key: "a", code: "KeyA" }))).toBeNull();
    expect(acceleratorFromEvent(ev({ key: "A", code: "KeyA", shiftKey: true }))).toBeNull();
    expect(acceleratorFromEvent(ev({ key: "Control", code: "ControlLeft", ctrlKey: true }))).toBeNull();
  });
});

describe("SLOW_PREFIX", () => {
  it("matches the backend's slow-transcription warning", () => {
    const rust = readFileSync(resolve(__dirname, "../src-tauri/crates/overlay-core/src/whisper.rs"), "utf8");
    expect(rust).toContain(`pub const SLOW_PREFIX: &str = "${SLOW_PREFIX}";`);
  });
});

describe("status line ticker", () => {
  it("stops by itself once the page is gone", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { emit } = await setup();
      emit("listening", true); // loading: the ticker runs
      document.body.innerHTML = "";
      expect(() => vi.advanceTimersByTime(3000)).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("unified controls (#33, UX §8)", () => {
  const pane = (id: string) => $(`.pane[data-pane="${id}"]`);
  const preset = () => document.querySelector<HTMLElement>("#layout-menu [data-preset].on")?.dataset.preset;
  const presetBtn = (id: string) => $(`#layout-menu [data-preset="${id}"]`) as HTMLButtonElement;
  const key = (k: string, alt = true) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, altKey: alt, bubbles: true }));

  it("one-click presets and Alt+1…4; the current preset again resets; manual changes become 我的版面", async () => {
    await setup();
    $("#btn-layout").click();
    expect($("#layout-menu").hidden).toBe(false);
    expect($("#btn-layout").getAttribute("aria-expanded")).toBe("true");
    expect(preset()).toBe("interview");
    expect(presetBtn("interview").getAttribute("aria-pressed")).toBe("true");
    expect(presetBtn("custom").disabled).toBe(true); // nothing adjusted yet
    // 技術面試: transcript collapsed, code shown.
    key("2");
    expect(pane("transcript").classList.contains("collapsed")).toBe(true);
    expect(preset()).toBe("technical");
    // 只看回答: transcript and code hidden.
    presetBtn("answerOnly").click();
    expect(pane("transcript").hidden).toBe(true);
    expect(pane("code").hidden).toBe(true);
    expect($("#layout-adjusted").hidden).toBe(true);
    // A manual change marks it adjusted and saves it as "my layout".
    ($('#pane-restore .restore-chip[data-pane="transcript"]') as HTMLElement).click();
    expect($("#layout-adjusted").hidden).toBe(false);
    expect(presetBtn("custom").disabled).toBe(false);
    // Clicking the current preset again restores its own proportions.
    presetBtn("answerOnly").click();
    expect(pane("transcript").hidden).toBe(true);
    expect($("#layout-adjusted").hidden).toBe(true);
    // Alt+4 brings back my layout.
    key("4");
    expect(pane("transcript").hidden).toBe(false);
    expect(preset()).toBe("custom");
    // Without Alt, or Alt+0, nothing happens.
    key("1", false);
    key("0");
    expect(preset()).toBe("custom");
  });

  it("the layout menu holds only presets, opacity, one font pair and window reset", async () => {
    await setup();
    const menu = $("#layout-menu");
    expect(menu.querySelectorAll("[data-preset]")).toHaveLength(4);
    expect(menu.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
    expect(menu.querySelectorAll("button")).toHaveLength(7); // 4 presets, A−, A+, window reset
    expect(menu.querySelector("#layout-opacity")).not.toBeNull();
  });

  it("each pane title bar has one ✕ (no ⋯ menu); the last shown pane cannot be hidden", async () => {
    await setup();
    expect(document.querySelectorAll(".pane-head .pane-more, .pane-menu")).toHaveLength(0);
    expect(document.querySelectorAll(".pane-head .pane-close")).toHaveLength(3);
    key("3"); // only the answer is shown
    const close = $('.pane[data-pane="answer"] .pane-close') as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    expect(close.title).toContain("至少");
    close.click();
    expect(pane("answer").hidden).toBe(false);
  });

  it("splitters are keyboard accessible; double-click splits evenly", async () => {
    await setup();
    await flush();
    const s = document.querySelector<HTMLElement>("#panes .pane-splitter")!;
    expect(s.getAttribute("role")).toBe("separator");
    expect(s.getAttribute("aria-orientation")).toBe("horizontal");
    expect(s.tabIndex).toBe(0);
    expect(s.getAttribute("aria-valuenow")).toBe("25"); // transcript 1 : answer 3
    s.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const after = document.querySelector<HTMLElement>("#panes .pane-splitter")!;
    await flush();
    expect(after.getAttribute("aria-valuenow")).toBe("30");
    after.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(document.querySelector<HTMLElement>("#panes .pane-splitter")!.getAttribute("aria-valuenow")).toBe("50");
  });

  it("↻ restarts listening (or starts it); the menu clears with undo", async () => {
    const { backend, emit } = await setup();
    $("#btn-restart").click();
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalledTimes(1));
    expect(backend.stopListening).not.toHaveBeenCalled();
    emit("listening", true);
    $("#btn-restart").click();
    expect($("#btn-listen").textContent).toBe("◌ 重新啟動中…");
    expect($("#status").textContent).toContain("重新啟動中");
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalledTimes(2));
    expect(backend.stopListening).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect($("#btn-listen").textContent).toBe("● 聆聽中"));
    // Hotkey Ctrl+Alt+R does the same.
    emit("hotkey", "restartListening");
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalledTimes(3));

    emit("transcript", { speaker: "them", text: "請自我介紹", isFinal: true, start: 0, duration: 1 });
    $("#btn-session").click();
    expect($("#session-menu").hidden).toBe(false);
    $("#btn-clear").click();
    expect($("#session-menu").hidden).toBe(true);
    expect($("#transcript").textContent).not.toContain("請自我介紹");
    expect($("#banner").textContent).toContain("已清除對話");
    const undo = [...document.querySelectorAll<HTMLButtonElement>("#banner button")].find((b) => b.textContent === "復原")!;
    undo.click();
    expect($("#transcript").textContent).toContain("請自我介紹");

    // 清除並重新開始 (Ctrl+Shift+R) clears and reconnects.
    emit("hotkey", "clearSession");
    expect($("#transcript").textContent).not.toContain("請自我介紹");
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalledTimes(4));
  });

  it("Ctrl+Shift+R under Whisper keeps the undo banner (no loading notice over it)", async () => {
    const { backend, emit } = await setup();
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening", true);
    emit("transcript", { speaker: "them", text: "請自我介紹", isFinal: true, start: 0, duration: 1 });
    emit("hotkey", "clearSession");
    await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalled());
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("已清除對話");
    expect($("#banner").textContent).toContain("復原");
  });

  it("a click on a splitter without dragging is not a layout change", async () => {
    await setup();
    const s = document.querySelector<HTMLElement>("#panes .pane-splitter")!;
    s.dispatchEvent(new MouseEvent("pointerdown", { clientY: 100, bubbles: true }));
    s.dispatchEvent(new MouseEvent("pointerup", { clientY: 100, bubbles: true }));
    expect(JSON.parse(localStorage.getItem("paneLayout.preset.v1") ?? "{}").adjusted ?? false).toBe(false);
    s.dispatchEvent(new MouseEvent("pointerdown", { clientY: 100, bubbles: true }));
    s.dispatchEvent(new MouseEvent("pointermove", { clientY: 130, bubbles: true }));
    s.dispatchEvent(new MouseEvent("pointerup", { clientY: 130, bubbles: true }));
    expect(JSON.parse(localStorage.getItem("paneLayout.preset.v1")!).adjusted).toBe(true);
  });

  it("opacity in the layout menu applies live and saves once it rests; window buttons call the backend", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { backend } = await setup();
      const slider = $("#layout-opacity") as HTMLInputElement;
      slider.value = "0.6";
      slider.dispatchEvent(new Event("input"));
      slider.value = "0.5";
      slider.dispatchEvent(new Event("input"));
      expect(document.documentElement.style.getPropertyValue("--panel-alpha")).toBe("0.5");
      expect($("#layout-opacity-value").textContent).toBe("50%");
      expect(backend.saveSettings).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(backend.saveSettings).toHaveBeenCalledTimes(1);
      expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].opacity).toBe(0.5);
      $("#btn-window-reset").click();
      expect(backend.resetWindow).toHaveBeenCalledOnce();
      $("#resize-grip").dispatchEvent(new Event("pointerdown"));
      expect(backend.startResize).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the 🎚 panel says sensitivity is Whisper-only while Deepgram is the engine", async () => {
    const { emit, backend } = await setup();
    emit("listening", true);
    ($('.tune[data-speaker="them"]') as HTMLElement).click();
    expect($("#tune-popover .tune-whisper-only").hidden).toBe(false);
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    ($('.tune[data-speaker="them"]') as HTMLElement).click(); // close
    ($('.tune[data-speaker="them"]') as HTMLElement).click(); // reopen
    expect($("#tune-popover .tune-whisper-only").hidden).toBe(true);
  });
});

describe("hotkeys another program holds (PR 60 user report)", () => {
  it("shows which hotkeys are taken at startup", async () => {
    const warning = "快捷鍵 Ctrl+Alt+R（重新開始聆聽）被其他程式占用，暫時不能用；其他快捷鍵正常。可以到設定 → 快捷鍵換一組。";
    await setup({
      uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: null, hotkeyWarning: warning })),
      secretStatus: vi.fn(async () => ({ anthropic: "stored" as const, deepgram: "stored" as const })),
    });
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("Ctrl+Alt+R（重新開始聆聽）");
  });

  it("keeps the hotkey warning next to the other startup notices", async () => {
    await setup({
      uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: "C:\\x.bak", hotkeyWarning: "快捷鍵 Ctrl+Alt+R 被其他程式占用" })),
    });
    const text = $("#banner").textContent!;
    expect(text).toContain("設定檔損毀");
    expect(text).toContain("Ctrl+Alt+R");
    expect(text).toContain("尚未設定 Anthropic 金鑰");
    expect($("#banner").classList.contains("error")).toBe(true);
  });

  it("shows the warning save_settings returns after the settings form closes", async () => {
    const warning = "快捷鍵 Ctrl+Alt+R（重新開始聆聽）被其他程式占用";
    const { app } = await setup({
      saveSettings: vi.fn(async () => warning),
      uiState: vi.fn(async () => ({ listening: true, clickThrough: false, settingsBackup: null })),
    });
    await app.openSettings();
    expect(await app.saveSettings()).toBe(true);
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("Ctrl+Alt+R");
    expect($("#banner").textContent).not.toContain("下次開始聆聽");
  });
});

describe("what the AI saw (F9.17, user report: 分析螢幕 ignored the code)", () => {
  it("🖼 shows the screenshot sent with the answer, per history entry", async () => {
    const { requests } = await setup();
    expect($("#btn-shot").hidden).toBe(true);
    $("#actions [data-mode=screen]").click();
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>"));
    expect(requests).toHaveLength(1);
    expect($("#btn-shot").hidden).toBe(false);
    expect($("#shot-preview").hidden).toBe(true);
    $("#btn-shot").click();
    expect($("#shot-preview").hidden).toBe(false);
    expect(($("#shot-preview") as HTMLImageElement).src).toBe("data:image/jpeg;base64,SU1H");
    $("#shot-preview").click();
    expect($("#shot-preview").hidden).toBe(true);
    // A typed question without 📷 has no screenshot: no 🖼; going back shows it again.
    ($("#prompt") as HTMLInputElement).value = "什麼是 RAII？";
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect($("#history-pos").textContent).toBe("2/2"));
    expect($("#btn-shot").hidden).toBe(true);
    $("#btn-prev").click();
    expect($("#btn-shot").hidden).toBe(false);
  });
});
