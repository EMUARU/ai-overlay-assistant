// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/api";
import { App } from "../src/app";
import { AutoAnswerer } from "../src/autoAnswer";
import { Assistant } from "../src/llm";
import type { Settings } from "../src/types";
import { fakeFetch, sseResponse, streamBody } from "./helpers";

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));

const defaults: Settings = {
  sttEngine: "deepgram",
  sttLanguage: "zh-TW",
  deepgramModel: "nova-3",
  whisperModel: "small",
  captureMic: false,
  llmModel: "claude-opus-5-5",
  llmEffort: "low",
  transcriptContextChars: 6000,
  userContext: "",
  answerLanguage: "繁體中文",
  autoAnswer: true,
  autoAnswerDelayMs: 1200,
  opacity: 0.85,
  fontSize: 13,
  proxy: "",
  anthropicWorkspaceId: "",
  hotkeys: {
    toggleOverlay: "Ctrl+Backslash",
    assist: "Ctrl+Shift+Enter",
    toggleListening: "Ctrl+Shift+L",
    toggleClickThrough: "Ctrl+Shift+X",
    clearSession: "Ctrl+Shift+R",
    moveUp: "Ctrl+Alt+ArrowUp",
    moveDown: "Ctrl+Alt+ArrowDown",
    moveLeft: "Ctrl+Alt+ArrowLeft",
    moveRight: "Ctrl+Alt+ArrowRight",
  },
};

function fakeBackend(overrides: Partial<Backend> = {}) {
  const handlers = new Map<string, (p: unknown) => void>();
  const backend: Backend = {
    getSettings: vi.fn(async () => structuredClone(defaults)),
    saveSettings: vi.fn(async () => {}),
    secretStatus: vi.fn(async () => ({ anthropic: "missing" as const, deepgram: "stored" as const })),
    setSecret: vi.fn(async () => ({ anthropic: "stored" as const, deepgram: "stored" as const })),
    getAnthropicKey: vi.fn(async () => "sk-ant-test"),
    captureScreen: vi.fn(async () => ({ mediaType: "image/jpeg" as const, data: "SU1H", width: 4, height: 3 })),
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
    quitApp: vi.fn(async () => {}),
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
});

describe("App", () => {
  it("starts up, reports readiness and warns about a missing key", async () => {
    const { backend } = await setup();
    expect(backend.frontendReady).toHaveBeenCalledOnce();
    expect($("#banner").hidden).toBe(false);
    expect($("#banner").textContent).toContain("Anthropic 金鑰");
    expect($("#status").textContent).toContain("未聆聽");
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
    expect($("#status").textContent).toContain("聆聽中");
    expect($("#btn-listen").classList.contains("active")).toBe(true);
    emit("click-through", true);
    expect($("#status").textContent).toContain("滑鼠穿透中");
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
    expect(document.querySelectorAll("#hotkey-fields input")).toHaveLength(9);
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
    form.dispatchEvent(new Event("submit", { cancelable: true }));

    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.llmModel).toBe("claude-sonnet-5-5");
    expect(saved.captureMic).toBe(true);
    expect(saved.userContext).toBe("我的履歷");
    expect(saved.hotkeys.assist).toBe("Ctrl+J");
    expect(saved.proxy).toBe("http://127.0.0.1:7890");
    expect(saved.anthropicWorkspaceId).toBe("wrkspc_01Ab");
    expect(saved.hotkeys.toggleOverlay).toBe("Ctrl+Backslash");
    expect(saved.transcriptContextChars).toBe(6000);
    expect(saved.opacity).toBe(0.85);
    expect(backend.setSecret).toHaveBeenCalledExactlyOnceWith("anthropic", "sk-ant-new");
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(true));
    expect(app.settings.llmModel).toBe("claude-sonnet-5-5");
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

  it("the ⚡ button toggles auto-answer and saves it", async () => {
    const { backend } = await setup();
    expect($("#status").textContent).toContain("自動回答");
    $("#btn-auto").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.autoAnswer).toBe(false);
    expect($("#status").textContent).not.toContain("自動回答");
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
