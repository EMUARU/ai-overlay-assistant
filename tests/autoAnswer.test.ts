import { describe, expect, it } from "vitest";
import { AutoAnswerer, lastSentence, looksLikeQuestion } from "../src/autoAnswer";

describe("looksLikeQuestion", () => {
  it.each([
    "你為什麼想加入我們公司？",
    "可以介紹一下你最有成就感的專案",
    "你對微服務有什麼看法",
    "你會用 Kubernetes 嗎",
    "說說你遇過最難的 bug",
    "Tell me about yourself.",
    "How would you design a URL shortener",
    "Can you walk me through your last project",
    "我們先看第一題。請問這段程式的時間複雜度是多少",
    "So what's your expected salary?",
  ])("detects %s", (q) => expect(looksLikeQuestion(q)).toBe(true));

  it.each([
    "好的，謝謝你。",
    "我們今天的議程有三項。",
    "That sounds great.",
    "接下來換我分享。",
    "",
  ])("ignores %s", (q) => expect(looksLikeQuestion(q)).toBe(false));

  it("judges by the last sentence", () => {
    expect(looksLikeQuestion("你好嗎？我們開始吧。")).toBe(false);
    expect(lastSentence("先自我介紹。你最近在做什麼？")).toBe("你最近在做什麼？");
  });
});

function harness(delayMs = 1000, cooldownMs = 5000) {
  let now = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let nextId = 1;
  const triggered: string[] = [];
  const auto = new AutoAnswerer({
    delayMs,
    cooldownMs,
    onTrigger: (q) => triggered.push(q),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn, id: nextId++ };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const t of [...timers].sort((a, b) => a.at - b.at)) {
      if (t.at <= now) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    }
  };
  const say = (speaker: "them" | "me", text: string, isFinal = true) =>
    auto.onTranscript({ speaker, text, isFinal, start: 0, duration: 0 });
  return { auto, advance, say, triggered };
}

describe("AutoAnswerer", () => {
  it("answers after the other side asks and pauses", () => {
    const h = harness();
    h.say("them", "你為什麼離開上一份工作？");
    h.advance(999);
    expect(h.triggered).toEqual([]);
    h.advance(1);
    expect(h.triggered).toEqual(["你為什麼離開上一份工作？"]);
  });

  it("waits while they keep talking", () => {
    const h = harness();
    h.say("them", "你為什麼離開上一份工作？");
    h.advance(600);
    h.say("them", "還有", false); // interim: still speaking
    h.advance(1000);
    expect(h.triggered).toEqual([]);
    h.say("them", "還有你期望的薪資是多少？");
    h.advance(1000);
    expect(h.triggered).toHaveLength(1);
    expect(h.triggered[0]).toContain("薪資是多少");
  });

  it("does not answer statements", () => {
    const h = harness();
    h.say("them", "好，我們今天先到這裡。");
    h.advance(5000);
    expect(h.triggered).toEqual([]);
  });

  it("stands down when the user starts answering", () => {
    const h = harness();
    h.say("them", "你會 Rust 嗎？");
    h.advance(300);
    h.say("me", "會，我用了三年");
    h.advance(5000);
    expect(h.triggered).toEqual([]);
  });

  it("respects the cooldown and can be disabled", () => {
    const h = harness(1000, 5000);
    h.say("them", "第一個問題是什麼？");
    h.advance(1000);
    h.say("them", "第二個問題是什麼？");
    h.advance(1000);
    expect(h.triggered).toHaveLength(1);
    h.advance(5000);
    h.say("them", "第三個問題是什麼？");
    h.advance(1000);
    expect(h.triggered).toHaveLength(2);

    h.auto.enabled = false;
    h.say("them", "第四個問題是什麼？");
    h.advance(10_000);
    expect(h.triggered).toHaveLength(2);
  });

  it("uses the new delay after setDelay", () => {
    const h = harness(1000);
    h.auto.setDelay(300);
    h.say("them", "What is a mutex?");
    h.advance(300);
    expect(h.triggered).toEqual(["What is a mutex?"]);
  });
});
