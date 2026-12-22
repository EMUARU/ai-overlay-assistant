import { describe, expect, it } from "vitest";
import { Assistant, WARM_INTERVAL_MS } from "../src/llm";
import { TranscriptStore } from "../src/transcript";
import type { Settings } from "../src/types";
import { costOf, MEETING_GAP_MS, PRICES, UsageMeter } from "../src/usage";
import { errorResponse, fakeFetch, sseResponse, streamBody } from "./helpers";

const settings = {
  llmModel: "claude-opus-5-5",
  llmEffort: "low",
  answerLanguage: "繁體中文",
  promptPreset: "interview",
  userContext: "履歷：後端工程師",
  customPrompt: "口語一點",
  anthropicWorkspaceId: "wrkspc_test",
  modeOverrides: {},
} as unknown as Settings;
const sink = { onText: () => {} };
const counts = (input: number, write: number, read: number, output: number) => ({
  input_tokens: input,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
  output_tokens: output,
});

function say(store: TranscriptStore, from: number, to: number) {
  for (let i = from; i < to; i++) {
    store.apply({ speaker: i % 2 ? "me" : "them", text: `第${i}句${"說".repeat(90)}`, isFinal: true, start: i, duration: 1 });
  }
}

describe("cost", () => {
  it("prices each kind of token", () => {
    expect(costOf("claude-opus-5-5", counts(1e6, 0, 0, 0))).toBeCloseTo(4);
    expect(costOf("claude-opus-5-5", counts(0, 1e6, 1e6, 1e6))).toBeCloseTo(5 + 0.2 + 20);
    expect(costOf("claude-unknown", counts(1, 0, 0, 1))).toBeNull();
  });

  it("Haiku costs more over 100,000 prompt tokens, cached ones included", () => {
    expect(costOf("claude-haiku-5-5", counts(100_000, 0, 0, 0))).toBeCloseTo(0.01);
    expect(costOf("claude-haiku-5-5", counts(1, 0, 100_000, 0))).toBeCloseTo((0.5 + 100_000 * 0.05) / 1e6);
  });

  it("has a price for every model in the settings list", async () => {
    const html = (await import("node:fs")).readFileSync("index.html", "utf8");
    const offered = [...html.matchAll(/<option value="(claude-[^"]+)"/g)].map((m) => m[1]);
    expect(offered.length).toBeGreaterThan(0);
    for (const m of offered) expect(PRICES[m], m).toBeDefined();
  });
});

describe("UsageMeter", () => {
  it("bills each run of a refusal fallback at its own model's price", () => {
    const m = new UsageMeter();
    m.add("claude-opus-5-5", "claude-opus-4-8", {
      ...counts(100, 0, 0, 10),
      iterations: [
        { type: "message", ...counts(100, 0, 0, 0) },
        { type: "fallback_message", model: "claude-opus-4-8", ...counts(100, 0, 0, 10) },
      ],
    }, true);
    expect(m.total.costUsd).toBeCloseTo((100 * 4 + 100 * 5 + 10 * 25) / 1e6);
    expect(m.total.requests).toBe(1);
  });

  it("restarting shortly after a stop continues the meeting; a long pause starts a new one", () => {
    let t = 0;
    const m = new UsageMeter(() => t);
    const add = () => m.add("claude-opus-5-5", "claude-opus-5-5", counts(10, 0, 5, 1), true);
    add(); // before any meeting
    m.onListening(true);
    expect(m.meeting.requests).toBe(0);
    add();
    m.onListening(false);
    t += MEETING_GAP_MS;
    m.onListening(true);
    add();
    expect(m.meeting).toMatchObject({ requests: 2, cacheHits: 2, input: 20, cacheRead: 10, output: 2 });
    m.onListening(false);
    t += MEETING_GAP_MS + 1;
    m.onListening(true);
    expect(m.meeting.requests).toBe(0);
    expect(m.total.requests).toBe(3);
  });
});

describe("TranscriptStore.promptParts", () => {
  it("blocks never change while the meeting goes on", () => {
    const store = new TranscriptStore();
    say(store, 0, 90);
    const a = store.promptParts(50_000);
    say(store, 90, 93);
    store.apply({ speaker: "them", text: "還在講", isFinal: false, start: 0, duration: 0 });
    say(store, 94, 300);
    const b = store.promptParts(50_000);
    expect(b.earlier.length).toBeGreaterThan(a.earlier.length);
    expect(b.earlier.slice(0, a.earlier.length)).toEqual(a.earlier);
  });

  it("loses and repeats nothing, and keeps the newest line out of the blocks", () => {
    const store = new TranscriptStore();
    say(store, 0, 101);
    store.apply({ speaker: "me", text: "嗯", isFinal: false, start: 0, duration: 0 });
    const { earlier, recent } = store.promptParts(50_000);
    expect(earlier).not.toHaveLength(0);
    expect([...earlier, recent].join("\n")).toBe(store.recentText(50_000));
    expect(recent).toContain("第100句");
    expect(recent.endsWith("我：嗯…")).toBe(true);
  });

  it("respects the length setting and drops whole old blocks", () => {
    const store = new TranscriptStore();
    say(store, 0, 300);
    const { earlier, recent } = store.promptParts(6000);
    expect(earlier.join("").length + recent.length).toBeLessThanOrEqual(6000);
    expect(earlier.length).toBeGreaterThan(1);
    expect(recent).toContain("第299句");
    const tiny = store.promptParts(500);
    expect(tiny.recent.length).toBeLessThanOrEqual(500);
  });

  it("a short transcript is not split; an empty one is empty", () => {
    const store = new TranscriptStore();
    expect(store.promptParts(6000)).toEqual({ earlier: [], recent: "" });
    say(store, 0, 3);
    expect(store.promptParts(6000)).toEqual({ earlier: [], recent: store.recentText(6000) });
  });
});

describe("Assistant caching, warm-up and usage", () => {
  /** Everything up to and including the last cache_control block, as sent. */
  function cachedPrefix(body: any): string[] {
    const blocks = [...body.system, ...body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ text: m.content }]))];
    const last = blocks.map((b: any) => Boolean(b.cache_control)).lastIndexOf(true);
    return blocks.slice(0, last + 1).map((b: any) => b.text);
  }

  it("the next answer in a meeting repeats the cached prefix byte for byte", async () => {
    const f = fakeFetch(() => sseResponse(streamBody(["答"])));
    const a = new Assistant({ getApiKey: async () => "k", fetch: f.fetch });
    const store = new TranscriptStore();
    const ask = async (mode: "assist" | "summary") => {
      const p = store.promptParts(20_000);
      await a.ask({ mode, transcript: p.recent, earlier: p.earlier }, settings, sink);
    };
    say(store, 0, 60);
    await ask("assist");
    say(store, 60, 120);
    await ask("summary");
    const [first, second] = f.requests.map((r) => cachedPrefix(r.body));
    expect(first[0]).toContain("履歷：後端工程師");
    expect(first[0]).toContain("口語一點");
    expect(first.length).toBeGreaterThan(1);
    expect(second.length).toBeGreaterThan(first.length);
    expect(second.slice(0, first.length)).toEqual(first);
    // The volatile parts come after the cached prefix, and the transcript first.
    const body = f.requests[1].body;
    expect(body.messages[0].content.at(-1)).toEqual({ type: "text", text: "</transcript_earlier>" });
    expect(body.messages[1].content).toContain("［回答］");
    expect(body.messages.at(-1).content.at(-1).cache_control).toBeUndefined();
    // The cache lookup goes back at most 20 blocks.
    expect(second.length - first.length).toBeLessThan(20);
  });

  it("warm-up is a free model lookup, at most once per interval, and never throws", async () => {
    let t = 0;
    const f = fakeFetch(() => errorResponse(500, "api_error", "down"));
    const a = new Assistant({ getApiKey: async () => "k", fetch: f.fetch, now: () => t });
    await a.warm(settings);
    await a.warm(settings);
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0].url).toContain("/v1/models/claude-opus-5-5");
    expect(f.requests[0].body).toBeNull();
    expect(f.requests[0].headers["anthropic-workspace-id"]).toBe("wrkspc_test");
    t += WARM_INTERVAL_MS;
    await a.warm(settings);
    expect(f.requests).toHaveLength(2);
    expect(a.usage.total.requests).toBe(0);

    const none = fakeFetch(() => errorResponse(500, "api_error", "down"));
    await new Assistant({ getApiKey: async () => null, fetch: none.fetch }).warm(settings);
    expect(none.requests).toHaveLength(0);
  });

  it("counts the tokens of finished and stopped answers", async () => {
    const f = fakeFetch(() => sseResponse(streamBody(["一", "二"])));
    const a = new Assistant({ getApiKey: async () => "k", fetch: f.fetch });
    await a.ask({ mode: "ask", question: "q", transcript: "" }, settings, sink);
    expect(a.usage.total).toMatchObject({ requests: 1, incomplete: 0, input: 10, output: 5 });
    expect(a.usage.total.costUsd).toBeCloseTo((10 * 4 + 5 * 20) / 1e6);
    await a.ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => a.abort() });
    expect(a.usage.total).toMatchObject({ requests: 2, input: 20 });
  });
});
