// @vitest-environment jsdom
import { STALL_SOUND_MS } from "../src/stall";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceleratorFromEvent, App, SLOW_PREFIX } from "../src/app";
import type { Backend } from "../src/api";
import type { Settings } from "../src/types";
import { defaults, setup } from "./appHarness";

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
    expect($("#btn-listen").getAttribute("aria-label")).toBe("開始聆聽");
    expect($("#btn-listen").title).toContain("Ctrl+Shift+Alt+A");
    expect($("#btn-listen").getAttribute("aria-pressed")).toBe("false");
    expect($("#notice").hidden).toBe(true); // nothing unusual: no notice line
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

  it("remembers what the other side asked with each answer, for follow-ups (#15)", async () => {
    const { emit, requests } = await setup();
    emit("transcript", { speaker: "them", text: "你最大的缺點是什麼？", isFinal: true, start: 0, duration: 1 });
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    emit("transcript", { speaker: "them", text: "那你怎麼改進？", isFinal: true, start: 1, duration: 1 });
    emit("hotkey", "assist");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].body.messages[0]).toEqual({ role: "user", content: "［回答］對方：你最大的缺點是什麼？（附截圖）" });
  });

  it("answers from the transcript when the screenshot fails", async () => {
    const { requests } = await setup({ captureScreen: vi.fn(async () => Promise.reject("no monitor")) });
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages[0].content[0].type).toBe("text");
  });

  it("typed questions are sent with the screen when the mode attaches it (default)", async () => {
    const { requests, backend } = await setup();
    ($("#prompt") as HTMLInputElement).value = "什麼是 CAP 定理？";
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(backend.captureScreen).toHaveBeenCalledOnce();
    expect(requests[0].body.messages[0].content[1].text).toContain("什麼是 CAP 定理？");
    expect(($("#prompt") as HTMLInputElement).value).toBe("");
    expect(document.querySelector("#attach-screen")).toBeNull(); // no 📷 checkbox any more
  });

  it("with 附上畫面 off for the mode, 回答, auto answers and typed questions take no screenshot", async () => {
    const { app, backend, requests, emit } = await setup(
      { getSettings: vi.fn(async () => ({ ...structuredClone(defaults), modeOverrides: { interview: { attachScreen: false } } })) },
    );
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    ($("#prompt") as HTMLInputElement).value = "這題呢？";
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    emit("listening", true);
    emit("transcript", { speaker: "them", text: "你為什麼想加入我們？", isFinal: true, start: 0, duration: 1 });
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(backend.captureScreen).not.toHaveBeenCalled();
    // Other modes keep their own value.
    await app.switchMode("coding");
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(backend.captureScreen).toHaveBeenCalledOnce());
  });

  it("listening and click-through events update the status line", async () => {
    const { emit } = await setup();
    emit("listening", true);
    expect($("#btn-listen").getAttribute("aria-pressed")).toBe("true");
    expect($("#btn-listen").classList.contains("active")).toBe(true);
    // Nothing unusual: no notice line.
    expect($("#notice").hidden).toBe(true);
    emit("stt-status", { speaker: "them", state: "reconnecting", message: "網路中斷" });
    expect($("#notice").textContent).toContain("重新連線中");
    expect($("#btn-listen").classList.contains("warn")).toBe(true);
    emit("stt-status", { speaker: "them", state: "connected", message: "" });
    emit("click-through", true);
    expect($("#notice").textContent).toBe("滑鼠穿透中，Ctrl+Shift+Alt+X 關閉");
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
    expect($("#answer").textContent).toContain("按「回答」（聆聽中也可以按 Ctrl+Shift+Alt+Enter）");
  });

  it("settings round trip: fill, edit, save", async () => {
    const { backend, app } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    expect($("#main-view").hidden).toBe(true);
    expect(document.querySelectorAll("#hotkey-fields input:not([type=checkbox])")).toHaveLength(20);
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
    expect(saved.hotkeys.toggleOverlay).toBe("Ctrl+Shift+Alt+H");
    expect(saved.hotkeysListeningOnly).toEqual({});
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
    expect(input.value).toBe("Ctrl+Shift+Alt+P");
  });

  it("tests the typed key before saving", async () => {
    const { lookups } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    ($("#key-anthropic") as HTMLInputElement).value = "sk-ant-usr-typed";
    $("#btn-test-key").click();
    await vi.waitFor(() => expect($("#test-key-status").textContent).not.toBe("測試中…"));
    expect(lookups[0].url).toContain("/v1/models/claude-opus-5-5");
    const h = lookups[0].headers;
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

  it("the proxy password goes to the credential store, never into the settings (#28)", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    const proxy = form.elements.namedItem("proxy") as HTMLInputElement;
    const password = $("#key-proxy") as HTMLInputElement;
    proxy.value = "http://proxy.local:3128";
    password.value = " s3cret";
    form.requestSubmit();
    await vi.waitFor(() => expect($("#settings-error").textContent).toContain("帳號"));
    expect(backend.setSecret).not.toHaveBeenCalled();
    proxy.value = "http://me@proxy.local:3128";
    form.requestSubmit();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect(backend.setSecret).toHaveBeenCalledExactlyOnceWith("proxy", " s3cret");
    expect(JSON.stringify(vi.mocked(backend.saveSettings).mock.calls)).not.toContain("s3cret");
    await app.openSettings();
    expect(password.value).toBe("");
    $("#clear-proxy").click();
    await vi.waitFor(() => expect(backend.setSecret).toHaveBeenLastCalledWith("proxy", ""));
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

  it("names in settings decide whose question it is; the interview mode answers all without them (#66)", async () => {
    const { emit, requests, app, backend } = await setup();
    emit("listening", true);
    const ask = async (text: string) => {
      emit("transcript", { speaker: "them", text, isFinal: true, start: 0, duration: 1 });
      await new Promise((r) => setTimeout(r, 30));
    };
    await ask("Kevin，你為什麼想換工作？");
    expect(requests).toHaveLength(1);
    await app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    (form.elements.namedItem("userNames") as HTMLInputElement).value = " 小安、Andy ";
    form.requestSubmit();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect(vi.mocked(backend.saveSettings).mock.calls.at(-1)![0].userNames).toBe("小安、Andy");
    app.auto.setDelay(0); // saving applied the real pause
    await ask("Kevin，你最大的缺點是什麼？");
    expect(requests).toHaveLength(1);
    await ask("Andy，你最大的缺點是什麼？");
    expect(requests).toHaveLength(2);
  });

  it("the hide button and the setting say how to get the window back (#70)", async () => {
    const { app, backend } = await setup();
    const min = $("#btn-minimize");
    expect(min.title).toContain("Ctrl+Shift+Alt+H");
    expect(min.title).toContain("系統匣圖示會留著"); // only when the hotkey is taken
    await app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    const box = form.elements.namedItem("hideTrayInStealth") as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    form.requestSubmit();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect(vi.mocked(backend.saveSettings).mock.calls.at(-1)![0].hideTrayInStealth).toBe(false);
    await vi.waitFor(() => expect(min.title).toContain("或點系統匣圖示"));
  });

  it("asks the small model about unsure questions only when switched on in settings (#69)", async () => {
    const { emit, requests, app, backend } = await setup();
    const opinion = vi.spyOn(app.assistant, "secondOpinion").mockResolvedValue(false);
    emit("listening", true);
    const ask = async (text: string) => {
      emit("transcript", { speaker: "them", text, isFinal: true, start: 0, duration: 1 });
      await new Promise((r) => setTimeout(r, 30));
    };
    await ask("資料庫為什麼慢");
    expect(opinion).not.toHaveBeenCalled(); // off by default
    expect(requests).toHaveLength(1);
    await app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    (form.elements.namedItem("autoAnswerSecondOpinion") as HTMLInputElement).checked = true;
    form.requestSubmit();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    app.auto.setDelay(0); // saving applied the real pause
    await ask("快取為什麼失效");
    expect(opinion).toHaveBeenCalledOnce();
    const input = opinion.mock.calls[0][0];
    expect(input.question).toBe("快取為什麼失效");
    expect(input.transcript).toContain("資料庫為什麼慢");
    expect(input.transcript.length).toBeLessThanOrEqual(600);
    expect(input.oneOnOne).toBe(true);
    expect(requests).toHaveLength(1); // the model said no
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
    expect($("#btn-stealth").textContent).toBe("⚠");
    expect($("#btn-stealth").getAttribute("aria-pressed")).toBe("false");
    // The notice line warns while visible; a click turns stealth back on.
    expect($("#notice").hidden).toBe(false);
    expect($("#notice").dataset.kind).toBe("error");
    expect($("#notice").textContent).toContain("未隱身：分享畫面時對方看得到");
    expect($("#notice").textContent).toContain("Ctrl+Shift+Alt+P");
    $("#notice").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(2));
    expect($("#btn-stealth").textContent).toBe("👁");
    expect($("#notice").hidden).toBe(true);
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
    expect($("#btn-stealth").textContent).toBe("⚠");
    // The checkbox applies at once, without pressing save.
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(1));
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0].stealth).toBe(true);
    expect($("#btn-stealth").textContent).toBe("👁");
    // Saving the form afterwards keeps the current state instead of a stale one.
    ($("#settings-form") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalledTimes(2));
    expect((backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[1][0].stealth).toBe(true);
  });

  it("window controls: minimize hides, close quits; no maximize (UX §9.2)", async () => {
    const { backend } = await setup();
    $("#btn-minimize").click();
    expect(backend.hideOverlay).toHaveBeenCalledOnce();
    expect(document.querySelector("#btn-maximize")).toBeNull();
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
    expect(requests[0].body.system[0].text).toContain("### 程式碼");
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
    expect($("#btn-auto").getAttribute("aria-label")).toBe("自動回答：開");
    expect($("#btn-auto").getAttribute("aria-pressed")).toBe("true");
    $("#btn-auto").click();
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.autoAnswer).toBe(false);
    expect(saved.modeOverrides.interview?.autoAnswer).toBe(false); // remembered for this mode
    expect($("#btn-auto").getAttribute("aria-label")).toBe("自動回答：關");
    expect($("#btn-auto").getAttribute("aria-pressed")).toBe("false");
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

  it("the status line (on the settings page) follows the engine", async () => {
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
    expect(line.closest("#settings-view")).not.toBeNull(); // moved off the meeting screen (UX §9.5)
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
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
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

  it("does not offer the base model to someone who already uses it", async () => {
    const { emit } = await setup();
    emit("settings-changed", { ...defaults, sttEngine: "whisper", whisperModel: "base" });
    emit("listening", true);
    emit("stt-status", { speaker: "them", state: "error", message: `${SLOW_PREFIX}這台電腦只能用 CPU 跑 Whisper` });
    await vi.waitFor(() => expect($("#banner").hidden).toBe(false));
    expect([...document.querySelectorAll("#banner button")].map((b) => b.textContent)).toEqual(["改用 Deepgram（雲端、即時）"]);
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
  it("records the key the backend will register, whatever the layout", () => {
    const mods = { ctrlKey: true, shiftKey: true, altKey: true };
    const rec = (code: string, keyCode: number) => acceleratorFromEvent(ev({ key: "x", code, keyCode, ...mods }));
    expect(rec("KeyQ", 65)).toBe("Ctrl+Shift+Alt+A"); // AZERTY: labelled A
    expect(rec("KeyY", 90)).toBe("Ctrl+Shift+Alt+Z"); // QWERTZ: labelled Z
    expect(rec("Equal", 222)).toBe("Ctrl+Shift+Alt+Quote"); // JIS "^" is VK_OEM_7
    expect(rec("Semicolon", 187)).toBe("Ctrl+Shift+Alt+Equal"); // JIS ";" is VK_OEM_PLUS
    expect(rec("NumpadSubtract", 109)).toBe("Ctrl+Shift+Alt+NumpadSubtract");
    expect(rec("NumpadEnter", 13)).toBe("Ctrl+Shift+Alt+Enter"); // same virtual key
    expect(rec("Numpad9", 33)).toBe("Ctrl+Shift+Alt+PageUp"); // NumLock off
    expect(rec("KeyS", 229)).toBe("Ctrl+Shift+Alt+S"); // IME active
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

  it("🎙 off and on again restarts listening and keeps the transcript; 🗑 clears with undo", async () => {
    const { backend, emit } = await setup();
    emit("listening", true);
    emit("transcript", { speaker: "them", text: "請自我介紹", isFinal: true, start: 0, duration: 1 });
    $("#btn-listen").click();
    await flush();
    emit("listening", false);
    $("#btn-listen").click();
    await flush();
    expect(backend.stopListening).toHaveBeenCalledTimes(1);
    expect(backend.startListening).toHaveBeenCalledTimes(1);
    expect($("#transcript").textContent).toContain("請自我介紹");
    expect(document.querySelector("#btn-restart")).toBeNull(); // no ↻ button (UX §9.5)

    $("#btn-clear").click();
    expect($("#transcript").textContent).not.toContain("請自我介紹");
    expect($("#banner").textContent).toContain("已清除對話");
    const undo = [...document.querySelectorAll<HTMLButtonElement>("#banner button")].find((b) => b.textContent === "復原")!;
    undo.click();
    expect($("#transcript").textContent).toContain("請自我介紹");

    // The clear hotkey only clears; it no longer restarts listening.
    emit("hotkey", "clearSession");
    expect($("#transcript").textContent).not.toContain("請自我介紹");
    await flush();
    expect(backend.startListening).toHaveBeenCalledTimes(1);
  });
;

  it("the 🎚 panel says sensitivity is Whisper-only while Deepgram is the engine", async () => {
    const { emit, backend } = await setup();
    emit("listening", true);
    ($('.tune[data-speaker="them"]') as HTMLElement).click();
    expect($("#tune-popover .tune-whisper-only").hidden).toBe(false);
    (backend.getSettings as ReturnType<typeof vi.fn>).mockResolvedValue({ ...defaults, sttEngine: "whisper" });
    emit("settings-changed", { ...defaults, sttEngine: "whisper" });
    emit("listening", false); // the running session keeps its engine
    emit("listening", true);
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
      secretStatus: vi.fn(async () => ({ anthropic: "stored" as const, deepgram: "stored" as const, proxy: "missing" as const })),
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
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect($("#answer").innerHTML).toContain("<strong>"));
    expect(requests).toHaveLength(1);
    expect($("#btn-shot").hidden).toBe(false);
    expect($("#shot-preview").hidden).toBe(true);
    $("#btn-shot").click();
    expect($("#shot-preview").hidden).toBe(false);
    expect(($("#shot-preview") as HTMLImageElement).src).toBe("data:image/jpeg;base64,SU1H");
    $("#shot-preview").click();
    expect($("#shot-preview").hidden).toBe(true);
    // An answer without a screenshot (摘要) has no 🖼; going back shows it again.
    $("#actions [data-mode=summary]").click();
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect($("#history-pos").textContent).toBe("2/2"));
    expect($("#btn-shot").hidden).toBe(true);
    $("#btn-prev").click();
    expect($("#btn-shot").hidden).toBe(false);
  });
});

describe("meeting screen (UX §9.2)", () => {
  it("one header row of icons, one row of one-click actions, no layout controls", async () => {
    const { emit } = await setup();
    const header = [...document.querySelectorAll("header button")].map((b) => b.textContent);
    expect(header).toEqual(["🎙", "⚡", "👁", "⚙", "⤡", "—", "✕"]);
    const actions = () => [...document.querySelectorAll<HTMLElement>("#actions button")].filter((b) => !b.hidden).map((b) => b.textContent);
    expect(actions()).toEqual(["回答", "摘要", "反問", "報告", "⬇", "🗑"]);
    emit("listening", true); // the report is for afterwards (#18)
    expect(actions()).toEqual(["回答", "摘要", "反問", "⬇", "🗑"]);
    expect(($("#preset") as HTMLSelectElement).options[1].textContent).toBe("技術面試");
    for (const gone of ["#controls", "#btn-layout", "#layout-menu", "#session-menu", "#code", "[data-mode=screen]", "#meters #btn-listen", "#attach-screen"]) {
      expect(document.querySelector(`#main-view ${gone}, header ${gone}`), gone).toBeNull();
    }
    // Meters and the status line live on the settings page now.
    expect($("#meters").closest("#settings-view")).not.toBeNull();
    // Buttons say their hotkey on hover.
    expect($("#actions [data-mode=assist]").title).toContain("Ctrl+Shift+Alt+Enter");
    expect($("#actions [data-mode=summary]").title).toContain("Ctrl+Shift+Alt+S");
    expect($("#actions [data-mode=followup]").title).toContain("Ctrl+Shift+Alt+Q");
    expect($("#btn-prev").title).toContain("Ctrl+Shift+Alt+9");
  });

  it("every in-meeting hotkey does its action without focus", async () => {
    const { emit, requests } = await setup(undefined, ["第一則"]);
    emit("hotkey", "summary");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages[0].content.at(-1).text).toContain("待辦事項");
    emit("hotkey", "followup");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].body.messages.at(-1).content.at(-1).text).toContain("問對方");
    await vi.waitFor(() => expect($("#history-pos").textContent).toBe("2/2"));
    emit("hotkey", "prevAnswer");
    expect($("#history-pos").textContent).toBe("1/2");
    emit("hotkey", "nextAnswer");
    expect($("#history-pos").textContent).toBe("2/2");
    const box = $("#answer");
    box.scrollTop = 0;
    emit("hotkey", "scrollDown");
    emit("hotkey", "scrollUp"); // jsdom has no layout; checks they do not throw
    expect($("#transcript-pane").classList.contains("expanded")).toBe(false);
    emit("hotkey", "toggleTranscript");
    expect($("#transcript-pane").classList.contains("expanded")).toBe(true);
  });

  it("the transcript shows 1–2 lines and expands; remembered per mode (一般會議 starts expanded)", async () => {
    const { app, backend } = await setup();
    const pane = $("#transcript-pane");
    expect(pane.classList.contains("expanded")).toBe(false);
    $("#btn-transcript").click();
    expect(pane.classList.contains("expanded")).toBe(true);
    expect($("#btn-transcript").getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    expect(app.settings.modeOverrides.interview?.transcriptExpanded).toBe(true);
    await app.switchMode("meeting");
    expect(pane.classList.contains("expanded")).toBe(true); // meeting default
    expect(app.settings.autoAnswer).toBe(false); // meeting default: auto answer off
    $("#btn-transcript").click();
    await app.switchMode("coding");
    expect(pane.classList.contains("expanded")).toBe(false);
    expect(app.settings.autoAnswer).toBe(true);
    await app.switchMode("meeting");
    expect(pane.classList.contains("expanded")).toBe(false); // the user's choice for meeting
    await app.switchMode("interview");
    expect(pane.classList.contains("expanded")).toBe(true);
  });

  it("a quick second press of the transcript key flips it back before the first save returns", async () => {
    let release!: () => void;
    const { emit } = await setup({ saveSettings: vi.fn(() => new Promise<void>((r) => (release = r))) });
    emit("hotkey", "toggleTranscript");
    emit("hotkey", "toggleTranscript");
    expect($("#transcript-pane").classList.contains("expanded")).toBe(false);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
  });

  it("the settings page has the per-mode switches; 自動回答 off in one mode stays in that mode", async () => {
    const { app } = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    const field = (n: string) => ($("#settings-form") as HTMLFormElement).elements.namedItem(n) as HTMLInputElement;
    expect(field("attachScreen").checked).toBe(true);
    field("attachScreen").checked = false;
    field("attachScreen").dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(app.settings.modeOverrides.interview?.attachScreen).toBe(false));
    expect(field("bilingual").checked).toBe(true); // on in 面試 (#77)
    field("bilingual").checked = false;
    field("bilingual").dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(app.settings.modeOverrides.interview?.bilingual).toBe(false));
    const preset = $("#settings-preset") as HTMLSelectElement;
    preset.value = "sales";
    preset.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(app.settings.promptPreset).toBe("sales"));
    expect(field("attachScreen").checked).toBe(true);
    expect(($("#preset") as HTMLSelectElement).value).toBe("sales");
  });

  it("tells the user once that the hotkeys moved", async () => {
    await setup({
      uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: null, hotkeysMigrated: true })),
    });
    expect($("#banner").textContent).toContain("部分快捷鍵的預設換了");
  });

  it("says so when an old proxy password could not be moved to the credential store (#28)", async () => {
    await setup({
      uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: null, proxyPasswordUnsaved: true })),
    });
    expect($("#banner").textContent).toContain("Proxy 密碼存不進 Windows 認證管理員");
    expect($("#banner").classList.contains("error")).toBe(true);
  });
});

describe("hotkey settings (UX §9.2a)", () => {
  async function openHotkeys() {
    const ctx = await setup();
    $("#btn-settings").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    const row = (a: string) => document.querySelector<HTMLElement>(`.hotkey-row[data-action="${a}"]`)!;
    const input = (a: string) => row(a).querySelector<HTMLInputElement>("input:not([type=checkbox])")!;
    const scope = (a: string) => row(a).querySelector<HTMLInputElement>("input[type=checkbox]")!;
    return { ...ctx, row, input, scope };
  }

  it("each key has 只在聆聽中; 開始 / 停止聆聽 is always on", async () => {
    const { scope, backend } = await openHotkeys();
    expect(scope("assist").checked).toBe(true);
    expect(scope("toggleStealth").checked).toBe(false);
    expect(scope("toggleListening").checked).toBe(false);
    expect(scope("toggleListening").disabled).toBe(true);
    scope("toggleStealth").checked = true;
    scope("assist").checked = false;
    ($("#settings-form") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls[0][0] as Settings;
    expect(saved.hotkeysListeningOnly).toEqual({ toggleStealth: true, assist: false });
  });

  it("marks duplicates red and known conflicts yellow, live", async () => {
    const { row, input } = await openHotkeys();
    expect(document.querySelectorAll(".hotkey-row.dup")).toHaveLength(0);
    // The arrow keys are a known JetBrains / Teams conflict out of the box.
    expect(row("moveUp").classList.contains("conflict")).toBe(true);
    expect(row("moveUp").textContent).toContain("Teams");
    input("summary").value = "Ctrl+Shift+Alt+Q";
    input("summary").dispatchEvent(new Event("input"));
    expect(row("summary").classList.contains("dup")).toBe(true);
    expect(row("summary").textContent).toContain("和「反問」重複");
    expect(row("followup").classList.contains("dup")).toBe(true);
    input("summary").value = "Ctrl+Shift+Alt+L";
    input("summary").dispatchEvent(new Event("input"));
    expect(row("summary").classList.contains("dup")).toBe(false);
    expect(row("summary").classList.contains("conflict")).toBe(true);
    expect(row("summary").textContent).toContain("VS Code");
  });
});

describe("answers with code (UX §9.2b, §9.2c)", () => {
  const coding = [
    "### 思路\n**用雜湊表記住看過的數，一次掃描。**\n- 先查再存\n\n",
    "### 程式碼\n```python\ndef two_sum(nums, t):\n    seen = {}\n```\n\n",
    "### 複雜度\n時間 O(n)、空間 O(n)\n\n### 測試\n- [3,3], 6 → [0,1]（重複值）\n",
  ];

  const codingMode = { getSettings: vi.fn(async () => ({ ...structuredClone(defaults), promptPreset: "coding" as const })) };
  const labels = () => [...document.querySelectorAll("#answer .sec-label")].map((l) => l.textContent);

  it("splits a coding answer into 思路 / 程式碼 / 複雜度 / 測試 with code inline and a copy button", async () => {
    const { copied } = await setup(codingMode, coding);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(labels()).toEqual(["思路", "程式碼", "複雜度", "測試"]));
    // The pinned line is a direct child of .coding, so it sticks for the whole answer.
    const pin = $("#answer .coding > .pin");
    expect(pin.querySelector(".say")!.textContent).toBe("用雜湊表記住看過的數，一次掃描。");
    expect(pin.textContent).not.toContain("先查再存"); // only the bold line
    expect($("#answer .sec-approach").textContent).toContain("先查再存");
    expect(document.querySelectorAll("#answer .pin")).toHaveLength(1);
    const copy = $("#answer .sec-code pre .copy-code");
    copy.click();
    await vi.waitFor(() => expect(copied.at(-1)).toContain("def two_sum"));
  });

  it("accepts English headings", async () => {
    await setup(codingMode, ["## Approach\n**Hash map.**\n\n## Code\n```js\nf()\n```\n\n## Complexity\nO(n)\n\n## Tests\n- [] → []\n"]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(labels()).toEqual(["思路", "程式碼", "複雜度", "測試"]));
  });

  it("falls back to Markdown when the first line is not a heading", async () => {
    await setup(codingMode, ["**結論先講**：這是概念題。\n", "### 思路\n不會變成分區\n"]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect($("#answer").textContent).toContain("不會變成分區"));
    expect(document.querySelector("#answer .coding")).toBeNull();
    expect($("#answer h3").textContent).toBe("思路");
  });

  it("waits for the first full line before choosing, then never reflows", async () => {
    const { app } = await setup(codingMode, ["### 思", "路\n**一句話**\n", "\n### 程式碼\n```py\nx\n```\n"]);
    const layouts: (string | null)[] = [];
    const render = (app as unknown as { renderAnswer: () => void }).renderAnswer.bind(app);
    (app as unknown as { renderAnswer: () => void }).renderAnswer = () => {
      render();
      layouts.push(document.querySelector("#answer .coding") ? "sections" : "markdown");
    };
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(labels()).toEqual(["思路", "程式碼"]));
    // Half a heading shows as plain text; from the first full line on it is sections only.
    expect(layouts[0]).toBe("markdown");
    const first = layouts.indexOf("sections");
    expect(layouts.slice(first).every((l) => l === "sections")).toBe(true);
  });

  it("a fix shows removed and added lines and copies only the new ones", async () => {
    const { copied } = await setup(codingMode, [
      "### 問題\n**第 4 行先存再查，[3,3] 會回傳 [0,0]。**\n\n### 改成（取代第 4–5 行）\n```diff\n-    seen[n] = i\n-    if t - n in seen:\n+    if t - n in seen:\n+        return [seen[t - n], i]\n+    seen[n] = i\n```\n",
    ]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(document.querySelectorAll("#answer .diff-add")).toHaveLength(3));
    expect(document.querySelectorAll("#answer .diff-del")).toHaveLength(2);
    expect($("#answer .sec-fix .sec-label").textContent).toBe("改成（取代第 4–5 行）");
    const copy = $("#answer .sec-fix .copy-code");
    expect(copy.textContent).toBe("複製新的行");
    copy.click();
    await vi.waitFor(() => expect(copied.at(-1)).toBe("    if t - n in seen:\n        return [seen[t - n], i]\n    seen[n] = i"));
  });

  it("the section layout is only for technical-interview answers and questions", async () => {
    const { app, requests } = await setup(undefined, ["### 問題\n**客戶的問題是價格。**\n"]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await vi.waitFor(() => expect($("#answer h3")?.textContent).toBe("問題"));
    expect(document.querySelector("#answer .coding")).toBeNull();
    // 摘要 in the coding mode stays Markdown too.
    await app.switchMode("coding");
    $("#actions [data-mode=summary]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect($("#answer h3")?.textContent).toBe("問題"));
    expect(document.querySelector("#answer .coding")).toBeNull();
    // 回答 in the coding mode uses it, and going back in history keeps each answer's own layout.
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(document.querySelector("#answer .coding")).not.toBeNull());
    $("#btn-prev").click();
    expect(document.querySelector("#answer .coding")).toBeNull();
  });

  it("a diff without +/- lines copies the whole block", async () => {
    const { copied } = await setup(codingMode, ["### 改成\n```diff\nfoo()\n```\n"]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(document.querySelector("#answer .copy-code")).not.toBeNull());
    $("#answer .copy-code").click();
    await vi.waitFor(() => expect(copied.at(-1)).toBe("foo()"));
  });

  it("code in an ordinary answer stays inline with its own copy button", async () => {
    await setup(undefined, ["**用 RAII。**\n\n```cpp\nstd::lock_guard g(m);\n```\n"]);
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(document.querySelectorAll("#answer pre .copy-code")).toHaveLength(1));
    expect($("#answer pre .copy-code").textContent).toBe("複製");
  });
});

describe("notice line (UX §9.2 item 2, §9.5)", () => {
  it("a microphone that never picked anything up shows a notice that opens the tuning panel", async () => {
    const { app, emit } = await setup({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), captureMic: true })) });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      emit("listening", true);
      emit("audio-level", { speaker: "me", level: 0.0005, threshold: 0 });
      expect($("#notice").hidden).toBe(true);
      vi.advanceTimersByTime(App.LOW_MIC_MS + 1000);
      emit("audio-level", { speaker: "me", level: 0.0005, threshold: 0 });
      expect($("#notice").textContent).toBe("麥克風收音很小，點這裡調整");
    } finally {
      vi.useRealTimers();
    }
    $("#notice").click();
    await vi.waitFor(() => expect($("#settings-view").hidden).toBe(false));
    expect($("#tune-popover").hidden).toBe(false);
    expect($("#tune-popover .tune-title").textContent).toContain("麥克風");
    expect(app.listening).toBe(true);
  });

  it("a noise-suppressed mic that went quiet after the user spoke is not flagged (review 🟡5)", async () => {
    const { emit } = await setup({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), captureMic: true })) });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      emit("listening", true);
      emit("audio-level", { speaker: "me", level: 0.02, threshold: 0 }); // the user said something once
      emit("transcript", { speaker: "me", text: "好", isFinal: true, start: 0, duration: 1 });
      vi.advanceTimersByTime(App.LOW_MIC_MS * 3); // then only the other side talks
      emit("transcript", { speaker: "them", text: "很長的題目", isFinal: true, start: 1, duration: 1 });
      emit("audio-level", { speaker: "me", level: 0, threshold: 0 });
      expect($("#notice").hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  /** `ms` of loud audio levels, as the backend sends them. */
  const hear = async (emit: (event: string, p: unknown) => void, ms: number, speaker = "them", level = 0.2) => {
    for (let t = 0; t <= ms; t += 100) {
      emit("audio-level", { speaker, level, threshold: 0 });
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  const line = (text: string, speaker = "them") => ({ speaker, text, isFinal: true, start: 0, duration: 1 });

  it("a stuck engine is restarted once by itself; if that does not help, the user is asked", async () => {
    const { emit, backend } = await setup();
    vi.useFakeTimers();
    try {
      vi.mocked(backend.stopListening).mockImplementation(async () => emit("listening", false));
      vi.mocked(backend.startListening).mockImplementation(async () => emit("listening", true));
      emit("listening", true);
      emit("transcript", line("第一句"));
      await hear(emit, STALL_SOUND_MS - 500);
      expect(backend.startListening).not.toHaveBeenCalled();
      await hear(emit, 1000);
      expect(backend.stopListening).toHaveBeenCalledTimes(1);
      expect(backend.startListening).toHaveBeenCalledTimes(1);
      expect(backend.startListening).toHaveBeenCalledWith(false, true); // a new engine
      expect($("#notice").textContent).toBe("辨識停住了，已自動重新啟動（逐字稿保留）");
      expect($("#transcript").textContent).toContain("第一句");
      await vi.advanceTimersByTimeAsync(App.RESTART_NOTE_MS);
      expect($("#notice").hidden).toBe(true);

      await hear(emit, STALL_SOUND_MS * 3);
      expect(backend.startListening).toHaveBeenCalledTimes(1);
      expect($("#notice").textContent).toBe("辨識好像停住了，點這裡重新聽（逐字稿會保留）");
      $("#notice").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(backend.startListening).toHaveBeenCalledTimes(2);
      emit("transcript", line("第二句"));
      expect($("#notice").hidden).toBe(true);

      await hear(emit, STALL_SOUND_MS + 1000); // stuck again later: again by itself
      expect(backend.startListening).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("silence, then the first words, is not a stall", async () => {
    const { emit, backend } = await setup();
    vi.useFakeTimers();
    try {
      emit("listening", true);
      await hear(emit, STALL_SOUND_MS * 3, "them", 0.0001);
      await hear(emit, 2000);
      expect($("#notice").hidden).toBe(true);
      expect(backend.startListening).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconnecting is not a stall", async () => {
    const { emit, backend } = await setup();
    vi.useFakeTimers();
    try {
      emit("listening", true);
      emit("stt-status", { speaker: "them", state: "reconnecting", message: "斷線" });
      await hear(emit, STALL_SOUND_MS * 2);
      expect(backend.startListening).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a restart that fails says why", async () => {
    const { emit, backend } = await setup();
    vi.useFakeTimers();
    try {
      emit("listening", true);
      vi.mocked(backend.startListening).mockRejectedValue("找不到裝置");
      await hear(emit, STALL_SOUND_MS + 500);
      expect($("#banner").textContent).toContain("找不到裝置");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("setup wizard (#13, F9.15, UX §3.3)", () => {
  const fresh = (patch: Partial<Settings> = {}) => vi.fn(async () => ({ ...structuredClone(defaults), setupCompleted: false, ...patch }));
  const saves = (backend: Backend) => (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as Settings);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const click = async (sel: string) => {
    $(sel).click();
    await flush();
    await flush();
  };

  it("opens on first run without a key, in place of the main view", async () => {
    const { app } = await setup({ getSettings: fresh() });
    expect(app.wizard.isOpen).toBe(true);
    expect($("#wizard-view").hidden).toBe(false);
    expect($("#main-view").hidden).toBe(true);
    expect($("header .tools").hidden).toBe(true);
    expect($("#wizard-count").textContent).toBe("1 / 5");
    expect($("#wizard-back").hidden).toBe(true);
    expect($("#banner").textContent).not.toContain("尚未設定 Anthropic 金鑰");
  });

  it("does not open for a user who has a key (stored or env) or finished it", async () => {
    for (const anthropic of ["stored", "env"] as const) {
      const { app } = await setup({
        getSettings: fresh(),
        secretStatus: vi.fn(async () => ({ anthropic, deepgram: "missing" as const, proxy: "missing" as const })),
      });
      expect(app.wizard.isOpen).toBe(false);
      expect($("#main-view").hidden).toBe(false);
    }
    const { app } = await setup({ getSettings: fresh({ setupCompleted: true }) });
    expect(app.wizard.isOpen).toBe(false);
    expect($("#banner").textContent).toContain("尚未設定 Anthropic 金鑰");
  });

  it("step 1: 下一步 stores the typed key, 略過 writes nothing", async () => {
    const { backend } = await setup({ getSettings: fresh() });
    await click("#wizard-skip");
    expect(backend.setSecret).not.toHaveBeenCalled();
    expect($("#wizard-count").textContent).toBe("2 / 5");
    await click("#wizard-back");
    ($("#wz-key-anthropic") as HTMLInputElement).value = " sk-ant-new ";
    await click("#wizard-next");
    expect(backend.setSecret).toHaveBeenCalledWith("anthropic", "sk-ant-new");
    expect(saves(backend)).toEqual([]);
  });

  it("step 1: 測試 checks the typed key without spending tokens", async () => {
    await setup({ getSettings: fresh() });
    ($("#wz-key-anthropic") as HTMLInputElement).value = "sk-ant-typed";
    // The fake fetch answers the models lookup with a streaming body, which the SDK rejects:
    // the result line must still say whether it worked.
    await click("#wz-test-key");
    await vi.waitFor(() => expect($("#wz-test-status").textContent).toMatch(/^[✓✗]/));
  });

  it("step 2: suggests a model from the GPU and writes engine + model + Deepgram key", async () => {
    const { backend } = await setup({
      getSettings: fresh({ whisperModel: "large-v3-turbo-q5" }),
      detectGpu: vi.fn(async () => "NVIDIA GeForce RTX 3060"),
    });
    await click("#wizard-skip");
    expect($("#wz-gpu").textContent).toContain("RTX 3060");
    expect($("#wz-gpu").textContent).toContain("small");
    // The large model is not downloaded, so the suggestion is preselected.
    expect(($("#wz-whisper-model") as HTMLSelectElement).value).toBe("small");
    expect($("#wz-download").hidden).toBe(true); // small is installed
    const whisper = document.querySelector<HTMLInputElement>('input[name="wz-engine"][value="whisper"]')!;
    whisper.checked = true;
    whisper.dispatchEvent(new Event("change"));
    ($("#wz-key-deepgram") as HTMLInputElement).value = "dg-key";
    await click("#wizard-next");
    expect(backend.setSecret).toHaveBeenCalledWith("deepgram", "dg-key");
    expect(saves(backend).at(-1)).toMatchObject({ sttEngine: "whisper", whisperModel: "small" });
    expect($("#wizard-count").textContent).toBe("3 / 5");
  });

  it("step 2: without a GPU suggests base and offers its download", async () => {
    const { backend } = await setup({ getSettings: fresh({ whisperModel: "large-v3-turbo-q5" }) });
    await click("#wizard-skip");
    expect($("#wz-gpu").textContent).toContain("base");
    expect(($("#wz-whisper-model") as HTMLSelectElement).value).toBe("base");
    expect($("#wz-download").hidden).toBe(false);
    await click("#wz-download");
    expect(backend.downloadModel).toHaveBeenCalledWith("base");
  });

  it("opening while listening stops it, so the device test and trial use the wizard's devices (review 🟠1)", async () => {
    const { app, backend, emit } = await setup();
    emit("listening", true);
    await app.wizard.open();
    expect(backend.stopListening).toHaveBeenCalledOnce();
    expect($("#banner").textContent).toContain("已停止聆聽");
  });

  it("step 3 while listening (always-on hotkey) shows no meters from the session's devices", async () => {
    const { backend, emit } = await setup({ getSettings: fresh() });
    await click("#wizard-skip");
    await click("#wizard-skip");
    await vi.waitFor(() => expect(backend.startLevelTest).toHaveBeenCalledOnce());
    emit("listening", true);
    await vi.waitFor(() => expect(backend.stopLevelTest).toHaveBeenCalled());
    expect($('.wz-meter[data-speaker="them"] .hint').textContent).toContain("聆聽中無法測試裝置");
    emit("audio-level", { speaker: "them", level: 0.1, threshold: 0 });
    expect($('.wz-meter[data-speaker="them"] .hint').textContent).not.toContain("有收到聲音");
    emit("listening", false);
    await vi.waitFor(() => expect(backend.startLevelTest).toHaveBeenCalledTimes(2));
  });

  it("a slow device start is stopped after it finishes, not before (review 🟡2)", async () => {
    const calls: string[] = [];
    let release = () => {};
    const { backend } = await setup({
      getSettings: fresh(),
      startLevelTest: vi.fn(async (out: string) => {
        calls.push(`start ${out}`);
        if (out === "耳機 (USB)") await new Promise<void>((r) => (release = r));
        calls.push(`started ${out}`);
      }),
      stopLevelTest: vi.fn(async () => {
        calls.push("stop");
      }),
    });
    await click("#wizard-skip");
    await click("#wizard-skip");
    await vi.waitFor(() => expect(backend.startLevelTest).toHaveBeenCalledOnce());
    const output = $("#wz-output-device") as HTMLSelectElement;
    output.value = "耳機 (USB)";
    output.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(calls).toContain("start 耳機 (USB)"));
    $("#wizard-next").click();
    await flush();
    expect(calls.at(-1)).toBe("start 耳機 (USB)"); // the stop waits
    release();
    await vi.waitFor(() => expect(calls.at(-1)).toBe("stop"));
    expect(calls.slice(-2)).toEqual(["started 耳機 (USB)", "stop"]);
  });

  it("device-test errors don't stay on the main screen after the wizard closes (review ⚪4)", async () => {
    const { app, emit } = await setup({ getSettings: fresh() });
    emit("stt-status", { speaker: "me", state: "error", message: "麥克風：裝置無法開啟" });
    await app.wizard.close(false);
    expect((app as unknown as { sttState: Record<string, unknown> }).sttState).toEqual({});
  });

  it("step 3: live meters without STT, a no-sound hint after 3 s, devices written on 下一步", async () => {
    const { backend, emit } = await setup({ getSettings: fresh() });
    await click("#wizard-skip");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      $("#wizard-skip").click();
      await vi.waitFor(() => expect(backend.startLevelTest).toHaveBeenCalledWith("", null));
      expect(backend.startListening).not.toHaveBeenCalled();
      expect($('.wz-meter[data-speaker="me"]').hidden).toBe(true);
      // Turning on the mic restarts the test with both devices.
      const output = $("#wz-output-device") as HTMLSelectElement;
      output.value = "耳機 (USB)";
      ($("#wz-capture-mic") as HTMLInputElement).checked = true;
      $("#wz-capture-mic").dispatchEvent(new Event("change"));
      await vi.waitFor(() => expect(backend.startLevelTest).toHaveBeenLastCalledWith("耳機 (USB)", ""));
      emit("audio-level", { speaker: "them", level: 0.1, threshold: 0 });
      expect($('.wz-meter[data-speaker="them"] .hint').textContent).toContain("有收到聲音");
      expect(($('.wz-meter[data-speaker="them"] .fill') as HTMLElement).style.width).not.toBe("0%");
      await vi.advanceTimersByTimeAsync(3000);
      expect($('.wz-meter[data-speaker="them"] .hint').textContent).toContain("有收到聲音");
      expect($('.wz-meter[data-speaker="me"] .hint').textContent).toContain("沒收到聲音");
    } finally {
      vi.useRealTimers();
    }
    await click("#wizard-next");
    expect(backend.stopLevelTest).toHaveBeenCalled();
    expect(saves(backend).at(-1)).toMatchObject({ outputDevice: "耳機 (USB)", captureMic: true, inputDevice: "" });
  });

  it("step 4: a 10-second trial shows the transcript, stops by itself and never auto-answers", async () => {
    const { app, backend, emit, requests } = await setup({ getSettings: fresh() });
    for (let i = 0; i < 3; i++) await click("#wizard-skip");
    expect($("#wizard-count").textContent).toBe("4 / 5");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      $("#wz-trial").click();
      await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalled());
      emit("listening", true);
      emit("transcript", { speaker: "them", text: "請自我介紹一下？", isFinal: true, start: 0, duration: 1 });
      expect($("#wz-trial-lines").textContent).toContain("請自我介紹一下");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(backend.stopListening).toHaveBeenCalled();
      expect($("#wz-trial-result").textContent).toContain("✓");
      expect($("#wz-trial-fail").hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await flush();
    expect(requests).toHaveLength(0);
    expect(app.wizard.step).toBe(3);
  });

  it("step 4: no text offers going back to the device step", async () => {
    const { backend } = await setup({ getSettings: fresh() });
    for (let i = 0; i < 3; i++) await click("#wizard-skip");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      $("#wz-trial").click();
      await vi.waitFor(() => expect(backend.startListening).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(10_000);
    } finally {
      vi.useRealTimers();
    }
    expect($("#wz-trial-result").textContent).toContain("✗");
    await click("#wz-trial-back");
    expect($("#wizard-count").textContent).toBe("3 / 5");
  });

  it("step 4: leaving mid-trial stops listening, but not a session that was already running", async () => {
    const { backend } = await setup({ getSettings: fresh() });
    for (let i = 0; i < 3; i++) await click("#wizard-skip");
    await click("#wz-trial");
    await click("#wizard-back");
    expect(backend.stopListening).toHaveBeenCalledTimes(1);

    const run = await setup({
      getSettings: fresh(),
      uiState: vi.fn(async () => ({ listening: true, clickThrough: false, settingsBackup: null })),
    });
    // Opening stopped it once; listening is on again here (as after the always-on hotkey):
    // the trial restarts it with the wizard's settings and leaves it on.
    expect(run.backend.stopListening).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i++) await click("#wizard-skip");
    await click("#wz-trial");
    expect(run.backend.stopListening).toHaveBeenCalledTimes(2);
    expect(run.backend.startListening).toHaveBeenCalledOnce();
    await click("#wizard-back");
    expect(run.backend.stopListening).toHaveBeenCalledTimes(2);
  });

  it("step 5: stealth applies at once, the screenshot test shows a thumbnail, 完成 finishes", async () => {
    const { app, backend } = await setup({ getSettings: fresh() });
    for (let i = 0; i < 4; i++) await click("#wizard-skip");
    expect($("#wizard-next").textContent).toBe("完成");
    const box = $("#wz-stealth") as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await flush();
    expect(saves(backend).at(-1)).toMatchObject({ stealth: false });
    await click("#wz-shot");
    expect(($("#wz-shot-img") as HTMLImageElement).src).toBe("data:image/jpeg;base64,SU1H");
    expect($("#wz-shot-status").textContent).toContain("隱身關閉中");
    await click("#wizard-next");
    expect(saves(backend).at(-1)).toMatchObject({ stealth: false, setupCompleted: true });
    expect(app.wizard.isOpen).toBe(false);
    expect($("#main-view").hidden).toBe(false);
    expect($("header .tools").hidden).toBe(false);
  });

  it("skipping every step writes only setupCompleted", async () => {
    const { backend } = await setup({ getSettings: fresh() });
    for (let i = 0; i < 5; i++) await click("#wizard-skip");
    expect(backend.setSecret).not.toHaveBeenCalled();
    expect(saves(backend)).toEqual([{ ...defaults, setupCompleted: true }]);
  });

  it("closing early writes nothing; settings can run it again", async () => {
    const { app, backend } = await setup({ getSettings: fresh() });
    await click("#wizard-close");
    expect(app.wizard.isOpen).toBe(false);
    expect(saves(backend)).toEqual([]);
    await app.openSettings();
    await click("#btn-run-wizard");
    expect(app.wizard.isOpen).toBe(true);
    expect($("#settings-view").hidden).toBe(true);
    expect($("#wizard-count").textContent).toBe("1 / 5");
  });

  it("main-view hotkeys do nothing while the wizard is open", async () => {
    const { app, backend, emit } = await setup({ getSettings: fresh() });
    emit("hotkey", "assist");
    emit("hotkey", "toggleTranscript");
    await flush();
    expect(backend.saveSettings).not.toHaveBeenCalled();
    expect($("#transcript-pane").classList.contains("expanded")).toBe(false);
    await app.wizard.close(false);
    emit("hotkey", "toggleTranscript");
    expect($("#transcript-pane").classList.contains("expanded")).toBe(true);
  });

});

describe("latency diagnostics (#36)", () => {
  it("times each answer and shows p50/p95 in settings; export has no transcript text", async () => {
    const { app, emit, copied } = await setup();
    emit("stt-status", { speaker: "them", state: "connected", message: "GPU：RTX 3060" });
    emit("transcript", { speaker: "them", text: "請介紹你的秘密專案", isFinal: true, start: 0, duration: 2, latencyMs: 420, decodeMs: 300 });
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect(app.latency.all()).toHaveLength(1);
    const s = app.latency.all()[0];
    expect(s.trigger).toBe("manual");
    expect(s.stt).toBe(420);
    expect(s.total).toBeGreaterThanOrEqual(420);
    await app.openSettings();
    const rows = [...document.querySelectorAll("#latency-table tbody tr")].map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("說完 → 文字定稿");
    expect(rows[0]).toContain("0.42 秒");
    expect(rows.at(-1)).toContain("Whisper 即時倍率");
    $("#btn-export-diag").click();
    await vi.waitFor(() => expect(copied.at(-1)).toContain("ai-overlay-diagnostics"));
    expect(copied.at(-1)).not.toContain("秘密");
    expect(JSON.parse(copied.at(-1)!).env.llmModel).toBe("claude-opus-5-5");
    $("#btn-clear-diag").click();
    expect(app.latency.all()).toHaveLength(0);
  });

  it("exports the log with the latency numbers and says where it is (#39)", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    $("#btn-export-log").click();
    await vi.waitFor(() => expect($("#banner").textContent).toContain("Downloads"));
    const [stamp, latency] = vi.mocked(backend.exportDiagnostics).mock.calls[0];
    expect(stamp).toMatch(/^\d{8}-\d{6}$/);
    expect(JSON.parse(latency).kind).toBe("ai-overlay-diagnostics");
    expect(JSON.parse(latency).env.appVersion).toBeTruthy();
    vi.mocked(backend.exportDiagnostics).mockRejectedValueOnce("無法寫入「下載」資料夾");
    $("#btn-export-log").click();
    await vi.waitFor(() => expect($("#banner").textContent).toContain("無法寫入"));
    expect(($("#btn-export-log") as HTMLButtonElement).disabled).toBe(false);
  });

  it("saves the log level (#39)", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const level = document.querySelector<HTMLSelectElement>("[name=logLevel]")!;
    expect(level.value).toBe("info");
    level.value = "off";
    await app.saveSettings();
    expect(vi.mocked(backend.saveSettings).mock.lastCall![0].logLevel).toBe("off");
  });

  it("shows and exports token usage and cost (#67); clearing resets them", async () => {
    const { emit, copied, app } = await setup();
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    await app.openSettings();
    const rows = () => [...document.querySelectorAll("#usage-table tbody tr")].map((r) => r.textContent ?? "");
    expect(rows()[0]).toContain("1（0）1（0）");
    expect(rows().at(-1)).toBe("估計費用US$0.0001US$0.0001");
    expect($("#usage-note").textContent).toContain("Anthropic Console");
    $("#btn-export-diag").click();
    await vi.waitFor(() => expect(copied.at(-1)).toContain("ai-overlay-diagnostics"));
    expect(JSON.parse(copied.at(-1)!).usage.meeting).toMatchObject({ requests: 1, input: 10, output: 5 });
    $("#btn-clear-diag").click();
    expect(rows()[0]).toContain("0（0）0（0）");
  });

  it("opens the connection when listening starts, without asking for an answer (#67)", async () => {
    const { emit, requests, lookups } = await setup();
    expect(lookups).toHaveLength(0);
    emit("listening-starting", null);
    emit("listening", true);
    await vi.waitFor(() => expect(lookups).toHaveLength(1));
    emit("transcript", { speaker: "them", text: "你好", isFinal: false, start: 0, duration: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups).toHaveLength(1);
    expect(requests).toHaveLength(0);
  });

  it("the meeting screen shows no latency numbers (UX rule: no metrics in the meeting UI)", async () => {
    await setup();
    expect($("#main-view").textContent).not.toMatch(/p50|延遲|秒|token|費用|US\$/);
  });
});

describe("shorter / longer and answer length (#65)", () => {
  it("the shorter key rewrites the answer on screen with the same screenshot, no new capture", async () => {
    const { emit, backend, requests } = await setup();
    emit("transcript", { speaker: "them", text: "介紹一下你自己", isFinal: true, start: 0, duration: 1 });
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect(backend.captureScreen).toHaveBeenCalledOnce();
    // The other side moves on before the user presses shorter.
    emit("transcript", { speaker: "them", text: "那你的缺點呢", isFinal: true, start: 2, duration: 1 });
    emit("hotkey", "shorter");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect(backend.captureScreen).toHaveBeenCalledOnce(); // reused, not captured again
    const msgs = requests[1].body.messages;
    const now = msgs.at(-1).content;
    expect(now[0].source.data).toBe("SU1H");
    const task = now.at(-1).text as string;
    expect(task).toContain("裡的回答改短");
    expect(task).toMatch(/<answer>\n[\s\S]+\n<\/answer>/); // the answer being rewritten is in the request
    expect($("#history-pos").title).toContain("改短｜");
    // Memory keeps one version per question: the rewrite replaced the answer.
    emit("hotkey", "assist");
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const third = requests[2].body.messages;
    expect(third).toHaveLength(3); // one earlier pair + this turn
    expect(third[0].content).toBe("［回答］對方：介紹一下你自己（附截圖）");
    expect(JSON.stringify(third)).not.toContain("改短");
  });

  it("rewriting an older answer (browsed back) targets that answer", async () => {
    const { emit, requests } = await setup();
    emit("hotkey", "assist");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    emit("hotkey", "followup");
    await vi.waitFor(() => expect($("#history-pos").textContent).toBe("2/2"));
    emit("hotkey", "prevAnswer");
    expect($("#history-pos").textContent).toBe("1/2");
    emit("hotkey", "longer");
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const task = requests[2].body.messages.at(-1).content.at(-1).text as string;
    expect(task).toContain("裡的回答展開");
    expect(task).toContain("原本的題目：回答");
    expect(task).not.toContain("原本的題目：反問");
  });

  it("typing 詳細一點 expands the last answer; with no answer yet it is just a question", async () => {
    const { requests } = await setup();
    const ask = async (q: string) => {
      ($("#prompt") as HTMLInputElement).value = q;
      $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    };
    await ask("詳細一點");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages.at(-1).content.at(-1).text).toContain("<task>\n詳細一點");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    await ask("詳細一點");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].body.messages.at(-1).content.at(-1).text).toContain("裡的回答展開");
  });

  it("the length setting is saved for the current mode and goes with answers, not 摘要", async () => {
    const { app, backend, requests } = await setup();
    await app.openSettings();
    const sel = document.querySelector<HTMLSelectElement>('select[name="answerLength"]')!;
    expect(sel.value).toBe("standard");
    sel.value = "short";
    sel.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as Settings;
    expect(saved.modeOverrides.interview).toEqual({ answerLength: "short" });
    app.closeSettings();
    $("#actions [data-mode=assist]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.messages.at(-1).content.at(-1).text).toContain("回答長度：短");
    expect(requests[0].body.system[0].text).not.toContain("回答長度：");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    $("#actions [data-mode=summary]").click();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    const summary = requests[1].body.messages.at(-1).content.at(-1).text as string;
    expect(summary).toContain("待辦事項");
    expect(summary).not.toContain("回答長度：");
  });
});

describe("recording a hotkey in Settings (#65 real-machine feedback)", () => {
  it("global hotkeys are off while a hotkey field has focus, so the combo is recorded", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const input = document.querySelector<HTMLInputElement>('input[name="hotkey.shorter"]')!;
    input.focus();
    expect(backend.setHotkeysSuspended).toHaveBeenLastCalledWith(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, altKey: true }));
    expect(input.value).toBe("Ctrl+Shift+Alt+S");
    input.blur();
    expect(backend.setHotkeysSuspended).toHaveBeenLastCalledWith(false);
    input.focus();
    app.closeSettings(); // leaving with the field focused brings them back too
    expect(backend.setHotkeysSuspended).toHaveBeenLastCalledWith(false);
  });

  it("starts with hotkeys on; shorter with no answer yet says so", async () => {
    const { emit, backend, requests } = await setup();
    expect(backend.setHotkeysSuspended).toHaveBeenCalledWith(false);
    emit("hotkey", "shorter");
    expect($("#banner").textContent).toContain("還沒有回答可以改短");
    expect(requests).toHaveLength(0);
  });
});


describe("import resume / job description (#16)", () => {
  const pick = (name: string, body = "x") => {
    const input = $("#import-file") as HTMLInputElement;
    const file = new File([body], name);
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(body).buffer });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
  };

  it("puts the text under 【履歷：…】 in 背景資料 and saves it with 儲存", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const ctx = document.querySelector<HTMLTextAreaElement>('textarea[name="userContext"]')!;
    ctx.value = "先講結論";
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    $("#import-resume").click();
    expect(click).toHaveBeenCalled();
    pick("我的履歷.PDF", "%PDF");
    await vi.waitFor(() => expect($("#import-status").textContent).toContain("已匯入履歷"));
    const [ext, bytes] = (backend.extractDocument as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(ext).toBe(".pdf");
    expect(Array.from(bytes as Uint8Array)).toEqual([37, 80, 68, 70]); // "%PDF"
    expect(ctx.value).toBe("先講結論\n\n【履歷：我的履歷.PDF】\n後端工程師，五年 Rust 經驗\n【履歷結束】");
    expect($("#import-status").textContent).toContain("1 頁");
    expect($("#import-status").classList.contains("error")).toBe(false);
    $("#settings-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(backend.saveSettings).toHaveBeenCalled());
    const saved = (backend.saveSettings as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as Settings;
    expect(saved.userContext).toContain("【履歷：我的履歷.PDF】");
    click.mockRestore();
  });

  it("refuses a file over 20 MB without reading it", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const arrayBuffer = vi.fn();
    Object.defineProperty($("#import-file"), "files", {
      configurable: true,
      value: [{ name: "movie.pdf", size: 20 * 1024 * 1024 + 1, arrayBuffer }],
    });
    await app.importPicked();
    expect($("#import-status").textContent).toBe("檔案超過 20 MB");
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(backend.extractDocument).not.toHaveBeenCalled();
  });

  it("job import goes under 【職缺：…】; a scanned PDF shows the backend's message", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    $("#import-job").click();
    (backend.extractDocument as ReturnType<typeof vi.fn>).mockRejectedValueOnce("這個 PDF 看起來是掃描的圖片");
    pick("jd.pdf");
    await vi.waitFor(() => expect($("#import-status").classList.contains("error")).toBe(true));
    expect($("#import-status").textContent).toContain("掃描");
    pick("jd.pdf");
    await vi.waitFor(() => expect($("#import-status").textContent).toContain("已匯入職缺"));
    expect(document.querySelector<HTMLTextAreaElement>('textarea[name="userContext"]')!.value).toContain("【職缺：jd.pdf】");
    pick("old.doc");
    await vi.waitFor(() => expect($("#import-status").textContent).toContain("只支援"));
    expect(backend.extractDocument).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });

  it("refuses an import that would go over 50,000 characters", async () => {
    const { app } = await setup();
    await app.openSettings();
    const ctx = document.querySelector<HTMLTextAreaElement>('textarea[name="userContext"]')!;
    ctx.value = "字".repeat(49_990);
    pick("cv.txt");
    await vi.waitFor(() => expect($("#import-status").textContent).toContain("超過背景資料上限"));
    expect(ctx.value).toHaveLength(49_990);
  });

  it("HTML in the file name or text stays text (TC-16-07)", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    (backend.extractDocument as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      text: "<script>alert(1)</script>",
      pages: null,
      truncated: false,
    });
    pick("<img src=x onerror=alert(1)>.md");
    await vi.waitFor(() => expect($("#import-status").textContent).toContain("已匯入"));
    expect(document.querySelector("#import-status img, #settings-form script")).toBeNull();
    expect(document.querySelector<HTMLTextAreaElement>('textarea[name="userContext"]')!.value).toContain("<script>alert(1)</script>");
  });
});
