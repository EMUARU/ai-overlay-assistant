// @vitest-environment jsdom
// Live translation of the other side's lines (#20).
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assistant } from "../src/llm";
import { TranscriptStore } from "../src/transcript";
import { alreadyIn, buildTranslation, MAX_REQUESTS, MAX_WAITING, readTranslation, type TranslateInput, Translator } from "../src/translate";
import { defaults, setup } from "./appHarness";
import { errorResponse, fakeFetch, type Responder } from "./helpers";
import { TEST_SETTINGS as settings } from "./settings";

const flush = () => new Promise((r) => setTimeout(r));

describe("when a line needs a translation", () => {
  it.each([
    ["請你介紹一下你自己", "zh-TW", true],
    ["我們用 Kafka 和 Redis 做快取", "zh-TW", true],
    ["Could you walk me through 台積電 as a customer", "zh-TW", false],
    ["システムの設計を説明してください", "zh-TW", false],
    ["안녕하세요", "zh-CN", false],
    ["システムの設計を説明してください", "ja", true],
    ["請你介紹一下你自己", "ja", false],
    ["안녕하세요", "ko", true],
    ["Bonjour à tous", "en", false], // the model decides
    ["123", "zh-TW", false],
  ])("%s → %s: %s", (text, language, want) => {
    expect(alreadyIn(text, language)).toBe(want);
  });

  it("reads the reply: '=' and an unchanged line show nothing", () => {
    expect(readTranslation(" = \n", "Hello")).toBe("");
    expect(readTranslation("Hello", "Hello ")).toBe("");
    expect(readTranslation("<line>\n你好\n</line>", "Hello")).toBe("你好");
  });

  it("names the target language and gives the line before as context", () => {
    const { system, content } = buildTranslation({ text: "It scales.", before: "We use Kafka." }, "zh-TW");
    expect(system).toContain("Traditional Chinese as used in Taiwan");
    expect(content).toBe("<previous_line>\nWe use Kafka.\n</previous_line>\n<line>\nIt scales.\n</line>");
    expect(buildTranslation({ text: "嗨", before: "" }, "ja").system).toContain("Japanese");
  });
});

describe("Translator", () => {
  function make() {
    const store = new TranscriptStore();
    const calls: { input: TranslateInput; signal: AbortSignal; ok(t: string): void; fail(m: string): void }[] = [];
    const changed = vi.fn();
    const failed = vi.fn();
    const tr = new Translator({
      line: (id) => store.get(id),
      before: (id) => store.finalBefore(id),
      translate: (input, signal) => new Promise((ok, no) => calls.push({ input, signal, ok, fail: (m) => no(new Error(m)) })),
      changed,
      failed,
    });
    tr.setLanguage("zh-TW");
    const say = (text: string) => {
      store.apply({ speaker: "them", text, isFinal: true, start: 0, duration: 0 });
      const id = store.lastFinalLine("them")!.id;
      tr.add(id);
      return id;
    };
    /** A line of its own: my turn in between keeps them apart. */
    const line = (text: string) => {
      store.apply({ speaker: "me", text: "嗯", isFinal: true, start: 0, duration: 0 });
      return say(text);
    };
    return { store, tr, calls, say, line, changed, failed };
  }

  it("pieces said while a request runs are translated once, as the whole line", async () => {
    const t = make();
    const id = t.say("Could you walk me");
    t.say("through your");
    t.say("system design?");
    expect(t.calls).toHaveLength(1);
    t.calls[0].ok("你可以帶我");
    await flush();
    expect(t.store.get(id)!.translation).toBe("你可以帶我"); // shown until the better one comes
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1].input.text).toBe("Could you walk me through your system design?");
    t.calls[1].ok("你可以說明你的系統設計嗎？");
    await flush();
    expect(t.store.get(id)!.translation).toBe("你可以說明你的系統設計嗎？");
    expect(t.calls).toHaveLength(2);
    expect(t.tr.isPending(id)).toBe(false);
  });

  it("limits requests at a time and gives up the oldest waiting lines", async () => {
    const t = make();
    const ids = Array.from({ length: MAX_REQUESTS + MAX_WAITING + 2 }, (_, i) => t.line(`line number ${i}`));
    expect(t.calls).toHaveLength(MAX_REQUESTS);
    expect(t.tr.isPending(ids[MAX_REQUESTS])).toBe(false);
    expect(t.tr.isPending(ids[MAX_REQUESTS + 2])).toBe(true);
    t.calls[0].ok("一");
    await flush();
    expect(t.calls).toHaveLength(MAX_REQUESTS + 1);
    expect(t.calls[MAX_REQUESTS].input).toEqual({ text: `line number ${MAX_REQUESTS + 2}`, before: "嗯" });
  });

  it("sends nothing when off or already in the language", () => {
    const t = make();
    t.say("請介紹你自己");
    t.tr.setLanguage(null);
    t.line("Hello there");
    expect(t.calls).toHaveLength(0);
  });

  it("clearing drops what runs and waits; a late reply changes nothing", async () => {
    const t = make();
    const id = t.say("Hello there");
    t.tr.reset();
    expect(t.calls[0].signal.aborted).toBe(true);
    t.calls[0].ok("你好");
    await flush();
    expect(t.store.get(id)!.translation).toBeUndefined();
    expect(t.changed).not.toHaveBeenCalled();
  });

  it("one failure is silent, a second in a row is reported once; the next lines go on", async () => {
    const t = make();
    for (let i = 0; i < 4; i++) {
      t.line(`line ${i}`);
      t.calls[i].fail("斷線");
      await flush();
      expect(t.failed).toHaveBeenCalledTimes(i === 0 ? 0 : 1);
    }
    expect(t.failed).toHaveBeenCalledWith("斷線");
    const id = t.line("line 4");
    t.calls[4].ok("第四行");
    await flush();
    expect(t.store.get(id)!.translation).toBe("第四行");
  });
});

describe("Assistant.translate", () => {
  function reply(text: string, stop_reason = "end_turn"): Response {
    return new Response(
      JSON.stringify({
        id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5",
        content: [{ type: "text", text }], stop_reason, stop_sequence: null, usage: { input_tokens: 200, output_tokens: 20 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  function make(responder: Responder, key: string | null = "sk-ant-test") {
    const f = fakeFetch(responder);
    return { assistant: new Assistant({ getApiKey: async () => key, fetch: f.fetch }), requests: f.requests };
  }
  const run = (a: Assistant) => a.translate({ text: "Hello there", before: "" }, { ...settings, userContext: "機密履歷" }, new AbortController().signal);

  it("asks the small model with the line only, and counts the cost", async () => {
    const { assistant, requests } = make(() => reply("你好"));
    expect(await run(assistant)).toBe("你好");
    const body = requests[0].body;
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(JSON.stringify(body)).not.toContain("機密履歷");
    expect(assistant.usage.total.requests).toBe(1);
  });

  it("shows nothing for a refused or cut-off reply; errors are readable", async () => {
    expect(await run(make(() => reply("你", "refusal")).assistant)).toBe("");
    expect(await run(make(() => reply("你", "max_tokens")).assistant)).toBe("");
    await expect(run(make(() => errorResponse(401, "authentication_error", "no")).assistant)).rejects.toThrow("金鑰無效");
    await expect(run(make(() => reply("你好"), null).assistant)).rejects.toThrow("尚未設定");
  });
});

describe("the translation in the transcript", () => {
  afterEach(() => vi.restoreAllMocks());

  async function open(patch = {}) {
    const t = await setup({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), autoAnswer: false, translate: true, ...patch })) });
    let done!: (v: string) => void;
    const translate = vi.spyOn(t.assistant, "translate").mockImplementation(() => new Promise((r) => (done = r)));
    const say = (speaker: "them" | "me", text: string, isFinal = true) => t.emit("transcript", { speaker, text, isFinal, start: 0, duration: 0 });
    const shown = () => [...document.querySelectorAll(".translation")].map((e) => e.textContent);
    return { ...t, translate, say, shown, finish: async (v: string) => (done(v), await flush()) };
  }

  it("only finished lines of the other side; below the original, as plain text", async () => {
    const t = await open();
    t.say("them", "Could you", false);
    t.say("me", "My own words");
    expect(t.translate).not.toHaveBeenCalled();
    t.say("them", "Could you explain?");
    expect(t.shown()).toEqual(["翻譯中…"]);
    await t.finish("<img src=x onerror=alert(1)>可以說明嗎？");
    const row = document.querySelector(".line.them")!;
    expect(row.querySelector(".text")!.textContent).toBe("Could you explain?");
    expect(t.shown()).toEqual(["<img src=x onerror=alert(1)>可以說明嗎？"]);
    expect(row.querySelector("img")).toBeNull();
    expect(t.app.exportMarkdown()).toContain("  - 翻譯：");
    expect(t.app.store.recentText(1000)).not.toContain("可以說明嗎"); // not part of any prompt
  });

  it("the line stays when nothing comes back; off by default sends nothing", async () => {
    const t = await open();
    t.say("them", "Hello there");
    await t.finish("");
    expect(t.shown()).toEqual([]);
    expect(document.querySelector(".line.them .text")!.textContent).toBe("Hello there");

    expect(defaults.translate).toBe(false);
    const off = await open({ translate: false });
    off.say("them", "Hello there");
    expect(off.translate).not.toHaveBeenCalled();
  });

  it("undoing a clear asks again for the line that was cut off", async () => {
    const t = await open();
    t.say("them", "Hello there");
    t.app.clearSession();
    await t.finish("太晚了");
    [...document.querySelectorAll<HTMLButtonElement>("#banner button")].find((b) => b.textContent === "復原")!.click();
    expect(t.translate).toHaveBeenCalledTimes(2);
    await t.finish("你好");
    expect(t.shown()).toEqual(["你好"]);
  });

  it("switched on in Settings, with the language", async () => {
    const t = await open({ translate: false });
    await t.app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    (form.elements.namedItem("translate") as HTMLInputElement).checked = true;
    (form.elements.namedItem("translateTo") as HTMLSelectElement).value = "ja";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(t.app.settings.translate).toBe(true));
    expect(t.app.settings.translateTo).toBe("ja");
    t.say("them", "請介紹你自己");
    expect(t.translate).toHaveBeenCalledTimes(1);
  });
});
