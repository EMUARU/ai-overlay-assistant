// @vitest-environment jsdom
// Which monitor the AI looks at (#24).
import { describe, expect, it, vi } from "vitest";
import { monitorName } from "../src/app";
import { defaults, setup } from "./appHarness";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const flush = () => new Promise((r) => setTimeout(r));
const PATH = "\\\\?\\DISPLAY#DEL41A8#5&2b4e0f&0&UID4353#{e6f07b5f}";
const SECOND = `\\\\.\\DISPLAY2|DELL U2720Q|${PATH}`;
const withMonitor = (captureMonitor: string) => vi.fn(async () => ({ ...structuredClone(defaults), captureMonitor }));

describe("the monitor to look at", () => {
  it("has a short name", () => {
    expect(monitorName(SECOND)).toBe("螢幕 2：DELL U2720Q");
    expect(monitorName("\\\\.\\DISPLAY1||x")).toBe("螢幕 1");
  });

  it("is chosen in Settings, and the main view then says which one", async () => {
    const t = await setup({ monitors: vi.fn(async () => [{ id: SECOND, label: "螢幕 2：DELL U2720Q（2560×1440）" }]) });
    expect($("#answer").textContent).toContain("AI 會看逐字稿和畫面，");
    await t.app.openSettings();
    await flush();
    const select = $<HTMLSelectElement>("#capture-monitor");
    expect([...select.options].map((o) => o.textContent)).toEqual(["這個視窗所在的螢幕", "螢幕 2：DELL U2720Q（2560×1440）"]);
    expect(select.value).toBe("");
    select.value = SECOND;
    $("#settings-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(t.app.settings.captureMonitor).toBe(SECOND));
    await vi.waitFor(() => expect($("#answer").textContent).toContain("「螢幕 2：DELL U2720Q」的畫面"));
    expect($('#actions [data-mode="assist"]').title).toContain("螢幕 2：DELL U2720Q");
  });

  it("stays chosen while it is unplugged", async () => {
    const t = await setup({ getSettings: withMonitor(SECOND) });
    await t.app.openSettings();
    await flush();
    const select = $<HTMLSelectElement>("#capture-monitor");
    expect(select.value).toBe(SECOND);
    expect(select.selectedOptions[0].textContent).toBe("螢幕 2：DELL U2720Q（目前未連接）");
  });

  it("stays chosen when Windows gives it another number, but not for its twin", async () => {
    const at = (n: number, path: string) => ({ id: `\\\\.\\DISPLAY${n}|DELL U2720Q|${path}`, label: `螢幕 ${n}` });
    const t = await setup({ getSettings: withMonitor(SECOND), monitors: vi.fn(async () => [at(2, "twin"), at(3, PATH)]) });
    await t.app.openSettings();
    await flush();
    const select = $<HTMLSelectElement>("#capture-monitor");
    expect(select.selectedOptions[0].textContent).toBe("螢幕 3");
    expect(select.options).toHaveLength(3);
  });

  it("missing: answers without a picture and says so once", async () => {
    const captureScreen = vi.fn(async () => Promise.reject("設定裡選的螢幕沒有接上"));
    const t = await setup({ getSettings: withMonitor(SECOND), captureScreen });
    const ask = async (n: number) => {
      $<HTMLInputElement>("#prompt").value = "這是什麼";
      $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(t.requests).toHaveLength(n));
      await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    };
    await ask(1);
    expect(JSON.stringify(t.requests[0].body)).not.toContain("image/jpeg");
    expect($("#banner").textContent).toContain("這次沒有附上畫面：設定裡選的螢幕沒有接上");
    $("#banner").textContent = "";
    await ask(2);
    expect($("#banner").textContent).toBe("");
  });
});
