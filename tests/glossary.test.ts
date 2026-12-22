// @vitest-environment jsdom
// Explaining a picked term (#21).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildExplanation, contextOf, place, termOf } from "../src/glossary";
import { Assistant } from "../src/llm";
import { setup } from "./appHarness";
import { fakeFetch } from "./helpers";
import { TEST_SETTINGS as settings } from "./settings";

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const flush = () => new Promise((r) => setTimeout(r));

describe("what counts as a term", () => {
  it.each([
    [" Kafka ", "Kafka"],
    ["event\n sourcing，", "event sourcing"],
    ["「最終一致性」", "最終一致性"],
    ["C++", "C++"],
    [".", null],
    ["", null],
    ["x".repeat(41), null],
  ])("%j → %j", (text, want) => expect(termOf(text)).toBe(want));

  it("context stays short and keeps the term", () => {
    const c = contextOf(`${"前".repeat(500)}Kafka${"後".repeat(500)}`, "Kafka");
    expect(c).toHaveLength(300);
    expect(c).toContain("Kafka");
    expect(contextOf("用 Kafka\n  做佇列", "Kafka")).toBe("用 Kafka 做佇列");
  });
});

describe("where the box goes", () => {
  const view = { width: 320, height: 400 };
  const size = { width: 280, height: 80 };
  it("below, above near the bottom, never outside", () => {
    expect(place({ left: 20, top: 100, bottom: 116 }, size, view)).toEqual({ left: 20, top: 120 });
    expect(place({ left: 200, top: 350, bottom: 366 }, size, view)).toEqual({ left: 36, top: 266 });
    expect(place({ left: -5, top: 40, bottom: 390 }, size, view)).toEqual({ left: 4, top: 4 });
  });
});

describe("Assistant.explain", () => {
  it("asks the small model with the term and its sentence only", async () => {
    const reply = {
      id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5",
      content: [{ type: "text", text: " 分散式事件串流平台。\n" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    };
    const f = fakeFetch(() => new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } }));
    const a = new Assistant({ getApiKey: async () => "k", fetch: f.fetch });
    expect(await a.explain({ term: "Kafka", context: "我們用 Kafka" }, { ...settings, userContext: "機密履歷" })).toBe("分散式事件串流平台。");
    const { body } = f.requests[0];
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.messages[0].content).toBe(buildExplanation({ term: "Kafka", context: "我們用 Kafka" }, "").content);
    expect(body.system).toContain("繁體中文");
    expect(JSON.stringify(body)).not.toContain("機密履歷");
  });
});

describe("picking a term", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let explain: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    t = await setup();
    explain = vi.fn(async () => "<img src=x>分散式事件串流平台");
    t.assistant.explain = explain as never;
    t.emit("transcript", { speaker: "them", text: "We use Kafka for events", isFinal: true, start: 0, duration: 0 });
  });

  function pick(from: number, to: number, detail = 2): void {
    const node = $("#transcript .text").firstChild!;
    document.getSelection()!.setBaseAndExtent(node, from, node, to);
    $("#transcript .text").dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail }));
  }

  it("a selection alone sends nothing until 解釋 is pressed: it may be for copying", async () => {
    pick(3, 12, 1);
    expect(explain).not.toHaveBeenCalled();
    expect($("#term").hidden).toBe(true);
    expect($("#term-ask").hidden).toBe(false);
    $("#term-ask").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    $("#term-ask").click();
    await flush();
    expect(explain).toHaveBeenCalledWith({ term: "use Kafka", context: "We use Kafka for events" }, expect.anything());
    expect($("#term").hidden).toBe(false);
    expect($("#term-ask").hidden).toBe(true);
    // Ignored: gone with the next click or Esc.
    for (const leave of [
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      () => $("#answer").dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    ]) {
      pick(3, 12, 1);
      leave();
      expect($("#term-ask").hidden).toBe(true);
    }
  });

  it("shows the explanation as plain text; the same term is asked once", async () => {
    pick(7, 12);
    expect($("#term").hidden).toBe(false);
    expect($(".term-text").textContent).toBe("查詢中…");
    await flush();
    expect(explain).toHaveBeenCalledWith({ term: "Kafka", context: "We use Kafka for events" }, expect.anything());
    expect($(".term-name").textContent).toBe("Kafka");
    expect($(".term-text").textContent).toBe("<img src=x>分散式事件串流平台");
    expect($("#term img")).toBeNull();
    pick(7, 12);
    await flush();
    expect(explain).toHaveBeenCalledTimes(1);
  });

  it("closes with Esc, ✕ or a click elsewhere, also while waiting", async () => {
    let done!: (v: string) => void;
    explain.mockImplementation(() => new Promise((r) => (done = r)));
    pick(7, 12);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect($("#term").hidden).toBe(true);
    done("晚到的解釋");
    await flush();
    expect($("#term").hidden).toBe(true);
    pick(7, 12); // answered meanwhile
    await flush();
    expect($(".term-text").textContent).toBe("晚到的解釋");
    $("#term button").click();
    expect($("#term").hidden).toBe(true);
    pick(7, 12);
    await flush();
    $("#answer").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect($("#term").hidden).toBe(true);
  });

  it("a failure is shown and can be tried again; a plain click asks nothing", async () => {
    explain.mockRejectedValueOnce(new Error("網路連線失敗"));
    pick(7, 12);
    await flush();
    expect($(".term-text").textContent).toBe("網路連線失敗");
    pick(7, 12);
    await flush();
    expect(explain).toHaveBeenCalledTimes(2);
    pick(3, 3);
    expect(explain).toHaveBeenCalledTimes(2);
  });
});
