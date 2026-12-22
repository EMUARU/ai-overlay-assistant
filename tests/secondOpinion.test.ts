import { afterEach, describe, expect, it, vi } from "vitest";
import { AutoAnswerer, judge } from "../src/autoAnswer";
import { Assistant, SECOND_OPINION_MODEL } from "../src/llm";
import { type CaseSet, FRESH, LISTENER_NAMES, MORE, TUNE } from "./data/autoAnswerCases";
import { errorResponse, fakeFetch, type Responder } from "./helpers";
import { TEST_SETTINGS as settings } from "./settings";

const INPUT = { transcript: "我：你好\n對方：Kevin，這個你怎麼看？", question: "Kevin，這個你怎麼看？", names: ["小安"], oneOnOne: false };

function reply(text: string, stop_reason = "end_turn"): Response {
  const message = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: SECOND_OPINION_MODEL,
    content: text ? [{ type: "text", text }] : [],
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 300, output_tokens: 2 },
  };
  return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
}

function make(responder: Responder, key: string | null = "sk-ant-test") {
  const f = fakeFetch(responder);
  return { assistant: new Assistant({ getApiKey: async () => key, fetch: f.fetch }), requests: f.requests };
}

afterEach(() => vi.useRealTimers());

describe("Assistant.secondOpinion (#69)", () => {
  it("sends only the last lines, the question and the names: no screenshot, no background", async () => {
    const { assistant, requests } = make(() => reply("NO"));
    const s = { ...settings, userContext: "機密履歷", anthropicWorkspaceId: "wrkspc_1" };
    expect(await assistant.secondOpinion(INPUT, s)).toBe(false);
    expect(requests).toHaveLength(1);
    const { body, headers } = requests[0];
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.max_tokens).toBeLessThanOrEqual(10);
    expect(headers["anthropic-workspace-id"]).toBe("wrkspc_1");
    expect(body.messages).toHaveLength(1);
    expect(typeof body.messages[0].content).toBe("string"); // text only
    expect(body.messages[0].content).toContain(INPUT.transcript);
    expect(body.system).toContain("小安");
    expect(JSON.stringify(body)).not.toContain("機密履歷");
    expect(assistant.usage.total.requests).toBe(1);
  });

  it.each([
    ["YES", true],
    ["Yes.", true],
    ["no", false],
    ["NO\n", false],
    ["Maybe", null],
    ["Nobody asked", null],
    ["", null],
  ])("reads %j as %j", async (text, want) => {
    expect(await make(() => reply(text)).assistant.secondOpinion(INPUT, settings)).toBe(want);
  });

  it("no opinion on a refusal, an API error (without retrying) or a missing key", async () => {
    expect(await make(() => reply("YES", "refusal")).assistant.secondOpinion(INPUT, settings)).toBeNull();
    const down = make(() => errorResponse(529, "overloaded_error", "busy"));
    expect(await down.assistant.secondOpinion(INPUT, settings)).toBeNull();
    expect(down.requests).toHaveLength(1);
    expect(await make(() => reply("YES"), null).assistant.secondOpinion(INPUT, settings)).toBeNull();
  });

  it("gives up after 1.2 seconds and cancels the request", async () => {
    vi.useFakeTimers();
    const { assistant, requests } = make(() => new Promise(() => {}));
    let result: boolean | null | undefined;
    void assistant.secondOpinion(INPUT, settings).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(1199);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBeNull();
    expect(requests[0].signal?.aborted).toBe(true);
  });
});

describe("AutoAnswerer with a second opinion (#69)", () => {
  const UNSURE_YES = "資料庫為什麼慢"; // a question word, but nothing points at the user
  const UNSURE_OTHER = "Kevin，進度如何？什麼時候會好？";

  function harness() {
    vi.useFakeTimers();
    const triggered: string[] = [];
    const asked: string[] = [];
    let answer!: (v: boolean | null) => void;
    let fail!: (e: Error) => void;
    const auto = new AutoAnswerer({ delayMs: 1000, onTrigger: (q) => triggered.push(q) });
    auto.setJudging({ names: LISTENER_NAMES });
    auto.setSecondOpinion((q) => {
      asked.push(q);
      return new Promise((res, rej) => ((answer = res), (fail = rej)));
    });
    const say = (speaker: "them" | "me", text: string, isFinal = true) =>
      auto.onTranscript({ speaker, text, isFinal, start: 0, duration: 0 });
    const settle = async (v: boolean | null | Error) => {
      if (v instanceof Error) fail(v);
      else answer(v);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { auto, triggered, asked, say, settle, pause: () => vi.advanceTimersByTimeAsync(1000) };
  }

  it("the sample sentences are unsure ones", () => {
    expect(judge(UNSURE_YES, { names: LISTENER_NAMES })).toMatchObject({ answer: true, unsure: true });
    expect(judge(UNSURE_OTHER, { names: LISTENER_NAMES })).toMatchObject({ answer: false, unsure: true, toOther: true });
  });

  it("is not asked when the rules are sure", async () => {
    const h = harness();
    h.say("them", "你為什麼想換工作？");
    await h.pause();
    expect(h.triggered).toHaveLength(1);
    h.say("them", "今天天氣很好。");
    await h.pause();
    expect(h.asked).toEqual([]);
  });

  it.each([
    [UNSURE_YES, true, 1],
    [UNSURE_YES, false, 0],
    [UNSURE_YES, null, 1],
    [UNSURE_YES, new Error("x"), 1],
    [UNSURE_OTHER, true, 1],
    [UNSURE_OTHER, false, 0],
    [UNSURE_OTHER, null, 0],
  ])("%s: opinion %s -> %i answers", async (text, opinion, n) => {
    const h = harness();
    h.say("them", text);
    await h.pause();
    expect(h.asked).toEqual([text]);
    expect(h.triggered).toEqual([]);
    await h.settle(opinion);
    expect(h.triggered).toHaveLength(n);
  });

  it.each([
    ["they go on talking", (h: ReturnType<typeof harness>) => h.say("them", "我是說", false)],
    ["the user speaks", (h: ReturnType<typeof harness>) => h.say("me", "因為沒有索引")],
    ["the user asks by hand", (h: ReturnType<typeof harness>) => h.auto.cancel()],
    ["auto answer is turned off", (h: ReturnType<typeof harness>) => (h.auto.enabled = false)],
  ])("a late opinion is ignored when %s", async (_name, act) => {
    const h = harness();
    h.say("them", UNSURE_YES);
    await h.pause();
    act(h);
    await h.settle(true);
    expect(h.triggered).toEqual([]);
  });
});

// Costs money (well under US$0.01) and needs the network, so only on request:
//   SECOND_OPINION_EVAL=1 ANTHROPIC_API_KEY=… npx vitest run tests/secondOpinion.test.ts
// Prints the accuracy with and without the second opinion on the labelled set.
describe.runIf(process.env.SECOND_OPINION_EVAL && process.env.ANTHROPIC_API_KEY)("second opinion, real model", () => {
  it("compares accuracy and latency on the labelled set", { timeout: 300_000 }, async () => {
    const assistant = new Assistant({ getApiKey: async () => process.env.ANTHROPIC_API_KEY! });
    const cases = ([TUNE, MORE, FRESH] as CaseSet[]).flatMap((set) => Object.values(set).flat());
    let rules = 0;
    let both = 0;
    let late = 0;
    const times: number[] = [];
    const changed: string[] = [];
    const check = async ([text, want]: (typeof cases)[number]) => {
      const j = judge(text, { names: LISTENER_NAMES });
      if (j.answer === want) rules++;
      let got = j.answer;
      if (j.unsure) {
        const at = performance.now();
        const opinion = await assistant.secondOpinion(
          { transcript: `對方：${text}`, question: text, names: LISTENER_NAMES, oneOnOne: false },
          settings,
        );
        times.push(performance.now() - at);
        if (opinion === null) late++;
        got = opinion ?? j.answer;
        if (got !== j.answer) changed.push(`${got === want ? "fixed" : "broke"}: ${text}`);
      }
      if (got === want) both++;
    };
    // A few at a time: quick, and still like one user's requests.
    for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(check));
    times.sort((a, b) => a - b);
    const p = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]);
    console.log(
      [
        `rules only: ${rules}/${cases.length}; with second opinion: ${both}/${cases.length}`,
        `asked ${times.length}, no reply in time ${late}, p50 ${p(0.5)} ms, p95 ${p(0.95)} ms`,
        `cost US$${assistant.usage.total.costUsd.toFixed(5)}`,
        ...changed,
      ].join("\n"),
    );
    expect(late).toBeLessThan(times.length); // the model could be reached
  });
});
