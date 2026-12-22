// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { compactView, headline } from "../src/compact";
import { setup } from "./appHarness";

describe("headline (#17)", () => {
  it.each([
    ["**我把結帳延遲從 2 秒降到 300 毫秒。**\n\n- 用快取", "我把結帳延遲從 2 秒降到 300 毫秒。"],
    ["**我把結帳", "我把結帳"], // still streaming
    ["### 思路\n**用雜湊表一次掃描。**\n- 先查再存", "用雜湊表一次掃描。"],
    ["**思路**：先排序再雙指標\n\n### 程式碼", "先排序再雙指標"],
    ["```python\nprint(1)\n```\n這段印出 1", "這段印出 1"],
    ["- 第一點 `O(n)`", "第一點 O(n)"],
    ["> 1. [文件](https://example.com) 有寫", "文件 有寫"],
    ["---\n\n好", "好"],
    ["```python\nprint(1)", ""],
    ["", ""],
  ])("%j -> %j", (md, want) => {
    expect(headline(md)).toBe(want);
  });
});

describe("compactView (#17)", () => {
  const base = { answer: "", running: false, listening: false, waiting: "", error: "", stealth: true, clickThrough: false };
  it.each([
    [{}, "idle", "未聆聽", "還沒有回答"],
    [{ listening: true, answer: "**好**" }, "listening", "", "好"],
    [{ listening: true, running: true }, "busy", "", "思考中…"],
    [{ listening: true, waiting: "重新連線中", answer: "好" }, "busy", "重新連線中", "好"],
    [{ listening: true, error: "金鑰無效" }, "error", "有錯誤", "金鑰無效"],
    [{ listening: true, error: "金鑰無效", answer: "好" }, "error", "有錯誤", "金鑰無效"],
    [{ listening: true, running: true, error: "金鑰無效", answer: "好" }, "error", "有錯誤", "好"],
    [{ listening: true, clickThrough: true, answer: "好" }, "listening", "滑鼠穿透中", "好"],
    [{ listening: true, stealth: false, answer: "好" }, "listening", "⚠ 未隱身", "好"],
  ])("%j", (over, light, state, line) => {
    const v = compactView({ ...base, ...over });
    expect([v.light, v.state, v.line]).toEqual([light, state, line]);
    expect(v.label).not.toBe(""); // never color alone
  });
});

describe("compact mode in the app (#17)", () => {
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
  const compact = () => document.body.classList.contains("compact");

  it("the button and the hotkey switch it, and it is saved", async () => {
    const { emit, backend } = await setup();
    expect(compact()).toBe(false);
    expect(backend.setCompact).not.toHaveBeenCalled();
    $("#btn-compact").click();
    await vi.waitFor(() => expect(compact()).toBe(true));
    expect($("#compact-view").hidden).toBe(false);
    expect(vi.mocked(backend.saveSettings).mock.calls.at(-1)![0].compactMode).toBe(true);
    expect(backend.setCompact).toHaveBeenLastCalledWith(44);
    emit("hotkey", "toggleCompact");
    await vi.waitFor(() => expect(compact()).toBe(false));
    expect(backend.setCompact).toHaveBeenLastCalledWith(null);
    $("#btn-compact").click();
    await vi.waitFor(() => expect(compact()).toBe(true));
    $("#btn-expand").click();
    await vi.waitFor(() => expect(compact()).toBe(false));
  });

  it("starts compact when it was left so, and shows the first line as it streams", async () => {
    const { defaults } = await import("./appHarness");
    const { emit, backend } = await setup(
      { getSettings: vi.fn(async () => ({ ...structuredClone(defaults), compactMode: true })) },
      ["**先講", "結論。**\n\n- 細節"],
    );
    expect(compact()).toBe(true);
    expect(backend.setCompact).toHaveBeenCalledTimes(1);
    emit("listening", true);
    expect($("#compact-light").dataset.light).toBe("listening");
    emit("hotkey", "assist");
    expect($("#compact-light").dataset.light).toBe("busy");
    await vi.waitFor(() => expect($("#compact-line").textContent).toBe("先講結論。"));
    await vi.waitFor(() => expect($("#compact-light").dataset.light).toBe("listening"));
    emit("app-error", "測試錯誤");
    expect($("#compact-light").dataset.light).toBe("error");
    expect($("#compact-line").textContent).toBe("測試錯誤");
    expect($("#compact-line").hasAttribute("data-tauri-drag-region")).toBe(false); // it would swallow the click
    $("#compact-line").click();
    expect($("#compact-line").hasAttribute("data-tauri-drag-region")).toBe(true);
    expect($("#compact-line").textContent).toBe("先講結論。");
    expect($("#compact-light").dataset.light).toBe("listening");
    emit("click-through", true);
    expect($("#compact-state").textContent).toBe("滑鼠穿透中");
  });

  it("settings open in the full window and closing them goes back", async () => {
    const { app, backend } = await setup();
    await app.toggleCompact();
    await app.openSettings();
    await vi.waitFor(() => expect(compact()).toBe(false));
    expect(backend.setCompact).toHaveBeenLastCalledWith(null);
    app.closeSettings();
    await vi.waitFor(() => expect(compact()).toBe(true));
    expect(backend.setCompact).toHaveBeenLastCalledWith(44);
  });
});
