// @vitest-environment jsdom
// (#120) What the user changes in the settings shows everywhere it is named, and
// nothing they typed gets lost on the way.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../src/types";
import { defaults, setup } from "./appHarness";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const flush = () => new Promise((r) => setTimeout(r, 0));
const field = (name: string) => $<HTMLInputElement>(`#settings-form [name="${name}"]`);
const edit = (name: string, value: string | boolean) => {
  const f = field(name);
  if (typeof value === "boolean") f.checked = value;
  else f.value = value;
  f.dispatchEvent(new Event("change", { bubbles: true }));
};
const withSettings = (patch: Partial<Settings>) => ({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), ...patch })) });

afterEach(() => vi.useRealTimers());

describe("a changed hotkey", () => {
  it("shows in every text that names it, right after 儲存", async () => {
    const { app, emit } = await setup();
    await app.openSettings();
    edit("hotkey.toggleListening", "alt+shift+ctrl+KeyJ");
    edit("hotkey.assist", "Ctrl+Shift+Alt+F2");
    edit("hotkey.shorter", "Ctrl+Shift+Alt+F3");
    edit("hotkey.toggleOverlay", "Ctrl+Shift+Alt+F4");
    edit("hotkey.toggleStealth", "Ctrl+Shift+Alt+F6");
    expect(await app.saveSettings()).toBe(true);
    expect($("#transcript").textContent).toContain("Ctrl+Shift+Alt+J");
    expect($("#btn-listen").title).toContain("Ctrl+Shift+Alt+J");
    expect($("#answer").textContent).toContain("Ctrl+Shift+Alt+F2");
    expect($('#actions [data-mode="assist"]').title).toContain("Ctrl+Shift+Alt+F2");
    expect($('[data-hotkey="shorter"]').textContent).toBe("Ctrl+Shift+Alt+F3");
    expect($('[data-hotkey="toggleOverlay"]').textContent).toBe("Ctrl+Shift+Alt+F4");
    expect($("#btn-minimize").title).toContain("Ctrl+Shift+Alt+F4");
    expect($("#btn-stealth").title).toContain("Ctrl+Shift+Alt+F6");
    emit("listening", true);
    expect($("#answer").textContent).toContain("按「回答」或 Ctrl+Shift+Alt+F2");
  });

  it("says when a key works only while listening, and follows the user's choice", async () => {
    const { emit } = await setup(withSettings({ hotkeysListeningOnly: { summary: false, toggleOverlay: true, toggleStealth: true }, stealth: false }));
    const title = (mode: string) => $(`#actions [data-mode="${mode}"]`).title;
    expect(title("assist")).toContain("聆聽中可用");
    expect(title("summary")).not.toContain("聆聽中可用");
    // Pressing it now would do nothing: the tray icon is the way back.
    expect($("#btn-minimize").title).toMatch(/系統匣圖示叫回.*只在聆聽中可用/);
    expect($("#notice").textContent).toBe("未隱身：分享畫面時對方看得到，點這裡開啟");
    emit("listening", true);
    expect(title("assist")).not.toContain("聆聽中可用");
    expect($("#btn-minimize").title).toContain("按 Ctrl+Shift+Alt+H");
    expect($("#notice").textContent).toContain("或按 Ctrl+Shift+Alt+P");
  });
});

describe("附上畫面 per mode", () => {
  it("the texts do not promise the screen when the mode leaves it out", async () => {
    await setup(withSettings({ modeOverrides: { interview: { attachScreen: false } } }));
    expect($("#answer").textContent).toContain("AI 會看逐字稿，");
    expect($('#actions [data-mode="assist"]').title).toContain("看逐字稿，");
    const mode = $<HTMLSelectElement>("#preset");
    mode.value = "sales";
    mode.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect($("#answer").textContent).toContain("逐字稿和畫面"));
  });
});

describe("the open settings form", () => {
  it("keeps what was typed when something else is switched", async () => {
    const { app, emit } = await setup();
    await app.openSettings();
    edit("micGain", "3");
    edit("fontSize", "18");
    edit("opacity", "0.5");
    edit("stealth", false); // applies at once
    await flush();
    emit("settings-changed", { ...structuredClone(app.settings), stealth: true }); // tray
    expect(field("stealth").checked).toBe(true);
    expect(field("micGain").value).toBe("3");
    expect(field("fontSize").value).toBe("18");
    expect(document.documentElement.style.getPropertyValue("--panel-alpha")).toBe("0.5");
    await app.openSettings(); // tray 設定 while it is open
    expect(field("micGain").value).toBe("3");
  });

  it("offers to save after leaving with changes, and says nothing without", async () => {
    const { app, backend } = await setup();
    await app.openSettings();
    edit("theme", "light"); // saved at once
    await flush();
    app.closeSettings();
    expect($("#banner").textContent).not.toContain("沒有儲存");
    await app.openSettings();
    edit("userNames", "小安");
    $("#btn-settings-cancel").click();
    expect($("#banner").textContent).toContain("沒有儲存");
    $("#banner button").click();
    await flush();
    expect(backend.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ userNames: "小安" }));
    expect(app.settings.userNames).toBe("小安");
    expect($("#settings-view").hidden).toBe(true);
    expect($("#banner").hidden).toBe(true);
  });

  it("an automatic answer does not close it", async () => {
    const { app, emit, requests } = await setup(withSettings({ autoAnswer: true }));
    emit("listening", true);
    await app.openSettings();
    edit("userContext", "寫到一半");
    emit("transcript", { speaker: "them", text: "請問你為什麼想換工作？", isFinal: true, start: 0, duration: 1 });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await vi.waitFor(() => expect($("#answer").textContent).toContain("先談專案經驗"));
    expect($("#settings-view").hidden).toBe(false);
    expect(field("userContext").value).toBe("寫到一半");
    // It says so, and one click shows the answer.
    expect($("#notice").textContent).toBe("有新的自動回答，點這裡查看");
    $("#notice").click();
    expect($("#main-view").hidden).toBe(false);
    expect($("#notice").textContent).not.toContain("自動回答");
    expect($("#banner").textContent).toContain("沒有儲存");
  });

  it("dims or hides what the other choices make useless", async () => {
    const { app } = await setup(withSettings({ sttEngine: "deepgram", captureMic: false }));
    await app.openSettings();
    const shown = (name: string) => !field(name).closest<HTMLElement>("[data-engine]")!.hidden;
    expect([shown("deepgramModel"), shown("whisperModel"), shown("whisperGpu")]).toEqual([true, false, false]);
    expect(field("systemSensitivity").disabled).toBe(true);
    edit("sttEngine", "whisper");
    expect([shown("deepgramModel"), shown("whisperModel"), shown("whisperGpu")]).toEqual([false, true, true]);
    expect(field("systemSensitivity").disabled).toBe(false);
    expect(field("micGain").disabled).toBe(true);
    edit("wakeWord", "小幫手");
    expect($("#wake-warning").hidden).toBe(false);
    edit("captureMic", true);
    expect($("#wake-warning").hidden).toBe(true);
    expect(field("micGain").disabled).toBe(false);
    expect(field("translateTo").disabled).toBe(true);
    edit("promptPreset", "coding");
    await vi.waitFor(() => expect(field("bilingual").disabled).toBe(true));
    expect($<HTMLOptionElement>('[name="answerLength"] option[value="short"]').disabled).toBe(true);
    edit("theme", "contrast");
    await vi.waitFor(() => expect(field("opacity").disabled).toBe(true));
    // Disabled fields still keep their values.
    expect(app.readForm()).toMatchObject({ micGain: 1, translateTo: defaults.translateTo, opacity: defaults.opacity });
  });
});

describe("speech settings changed while listening", () => {
  it("the status keeps naming what runs, and one click restarts with the new ones", async () => {
    const { app, emit, backend } = await setup(withSettings({ sttEngine: "deepgram", deepgramModel: "nova-3" }));
    emit("listening-starting", null);
    emit("listening", true);
    await app.openSettings();
    edit("sttEngine", "whisper");
    await app.saveSettings();
    expect($("#status-line").textContent).toContain("Deepgram nova-3");
    expect($("#banner").textContent).toContain("重新聽之後才會生效");
    $("#banner button").click();
    await flush();
    expect(backend.stopListening).toHaveBeenCalled();
    expect(backend.startListening).toHaveBeenCalled();
    emit("listening", false);
    emit("listening-starting", null);
    emit("listening", true);
    expect($("#status-line").textContent).toContain("Whisper");
  });

  it("no restart hint for anything else", async () => {
    const { app, emit } = await setup();
    emit("listening", true);
    await app.openSettings();
    edit("fontSize", "18");
    await app.saveSettings();
    expect($("#banner").hidden).toBe(true);
  });
});
