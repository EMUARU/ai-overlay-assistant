import { describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import { addressee, parseNames } from "../src/addressee";
import { AutoAnswerer, continuesSpeaking, isSmallTalk, judge, lastSentence, looksLikeQuestion } from "../src/autoAnswer";
import { CATEGORY_LABEL, type Category, FRESH, LISTENER_NAMES, MORE, TUNE } from "./data/autoAnswerCases";
import { FOUND_IN_REVIEW, HELD_OUT } from "./data/autoAnswerHeldOut";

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

  // The labelled set (#66): gates per category, and a table in the CI summary.
  it("reaches the accuracy targets on the labelled set", () => {
    const rows = (Object.keys(CATEGORY_LABEL) as Category[]).map((k) => {
      const cases = [TUNE, MORE, FRESH].flatMap((set) => set[k]);
      const wrong = cases.filter(([text, want]) => looksLikeQuestion(text, { names: LISTENER_NAMES }) !== want);
      return { k, total: cases.length, right: cases.length - wrong.length, wrong: wrong.map(([t]) => t) };
    });
    const total = rows.reduce((n, r) => n + r.total, 0);
    const right = rows.reduce((n, r) => n + r.right, 0);
    const pct = (a: number, b: number) => `${((100 * a) / b).toFixed(1)}%`;
    const md = [
      "### 自動回答判斷正確率（標註集，規則就是依這些句子調整的）",
      "",
      "| 類別 | 正確率 | 正確 / 句數 |",
      "|---|---|---|",
      ...rows.map((r) => `| ${CATEGORY_LABEL[r.k]} | ${pct(r.right, r.total)} | ${r.right} / ${r.total} |`),
      `| **整體** | **${pct(right, total)}** | ${right} / ${total} |`,
      "",
    ].join("\n");
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${md}\n`);
    const wrong = rows.flatMap((r) => r.wrong).join("\n");
    expect(total).toBeGreaterThanOrEqual(200);
    expect(right / total, wrong).toBeGreaterThanOrEqual(0.95);
    const other = rows.find((r) => r.k === "other")!;
    expect(other.right / other.total, wrong).toBeGreaterThanOrEqual(0.9);
  });

  // Reported, not gated: a gate would invite tuning the rules to these too.
  it("reports the score on sentences the rules were not tuned on", () => {
    const wrong = HELD_OUT.filter(({ text, answer, ...opts }) => looksLikeQuestion(text, { oneOnOne: true, ...opts }) !== answer);
    const right = HELD_OUT.length - wrong.length;
    const md = `沒用來調整規則的句子（\`tests/data/autoAnswerHeldOut.ts\`）：${right} / ${HELD_OUT.length} 正確${wrong.length ? `，判斷錯的：${wrong.map((c) => c.text).join("；")}` : ""}\n`;
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
    else console.info(md);
    expect(HELD_OUT.length).toBeGreaterThan(30);
  });

  // Real questions that a rule against statements, small talk or names could swallow.
  it.each([
    "你有幾年的管理經驗",
    "過去那幾年你學到什麼",
    "你帶過幾個人",
    "你有沒有什麼想補充的",
    "如果你不知道答案，你會怎麼辦",
    "有幾個同事意見不合，你會怎麼處理",
    "你會怎麼解決網路延遲",
    "你有做過麥克風降噪嗎",
    "你的畫面為什麼會卡",
    "家庭跟工作你怎麼平衡",
    "高階主管你會怎麼溝通",
    "信心你都怎麼建立",
    "Ruby 你用過嗎",
    "小組，你會怎麼分工",
    "When I say scale, what do you think of",
    "What is it like working with you",
    "Where are you based",
  ])("still answers %s", (q) => expect(looksLikeQuestion(q)).toBe(true));

  it("someone else's name: skipped, unless one of the user's names is there too", () => {
    const names = parseNames("小安、Andy, 安哥");
    expect(names).toEqual(["小安", "Andy", "安哥"]);
    expect(judge("Kevin，你怎麼看？", { names })).toEqual({ answer: false, unsure: false, toOther: true });
    expect(judge("ANDY，你怎麼看？", { names }).answer).toBe(true);
    expect(judge("Alice 跟小安，你們怎麼看？", { names }).answer).toBe(true);
    // "Andy" is not in "Andyson".
    expect(addressee("Andyson, how are the numbers?", ["Andy"])).toBe("none");
  });

  it("a follow-up after a question to someone else is still theirs, until the speaker turns", () => {
    expect(judge("Kevin，進度如何？什麼時候會好？").toOther).toBe(true);
    expect(judge("Kevin，進度如何？那你怎麼看？").answer).toBe(true);
    expect(judge("謝謝 Kevin。這個做法有什麼風險？").answer).toBe(true);
  });

  it("one interviewer: with no names set, a name is taken as the user's own", () => {
    const q = "Kevin，你為什麼想離職？";
    expect(judge(q, { oneOnOne: true })).toEqual({ answer: true, unsure: true, toOther: false });
    expect(judge(q, { oneOnOne: true, names: ["小安"] }).toOther).toBe(true);
    expect(judge(q).toOther).toBe(true);
  });

  it("marks what the rules cannot tell for sure", () => {
    expect(judge("Yulia，你覺得呢？")).toMatchObject({ answer: true, unsure: true }); // a name we don't know
    expect(judge("這兩個方案差在哪").unsure).toBe(true); // only a word hints at a question
    expect(judge("你為什麼想離職？").unsure).toBe(false);
    expect(judge("我們今天的議程有三項。").unsure).toBe(false);
  });


  it("recognises small talk and speakers who are not done", () => {
    expect(isSmallTalk("聽得到嗎？")).toBe(true);
    expect(isSmallTalk("你會怎麼設計這個系統？")).toBe(false);
    expect(continuesSpeaking("你會怎麼做？我補充一下")).toBe(true);
    expect(continuesSpeaking("請你說明一下你的專案")).toBe(false);
  });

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
  const merged: boolean[] = [];
  const auto = new AutoAnswerer({
    delayMs,
    cooldownMs,
    onTrigger: (q, m) => {
      triggered.push(q);
      merged.push(m);
    },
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
  return { auto, advance, say, triggered, merged };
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

  it("a manual request in between ends the joining: the next answer is only about the next question", () => {
    const h = harness(1000, 5000);
    h.say("them", "你為什麼離職？");
    h.advance(1000);
    h.auto.manual();
    h.say("them", "你的期望薪資是多少？");
    h.advance(1000);
    expect(h.merged).toEqual([false, false]);
    expect(h.triggered.at(-1)).toBe("你的期望薪資是多少？");
  });

  it.each(FOUND_IN_REVIEW)("from review: $text", ({ text, answer, ...opts }) => {
    expect(looksLikeQuestion(text, { oneOnOne: true, ...opts })).toBe(answer);
  });

  it.each([
    ["你們團隊有幾個人", true],
    ["我先說一下我們團隊的狀況", false],
    ["我們有十幾個人", false],
  ])("%s", (text, want) => expect(looksLikeQuestion(text)).toBe(want));

  it("a second question within the cooldown joins the first in one answer (#66)", () => {
    const h = harness(1000, 5000);
    h.say("them", "第一個問題是什麼？");
    h.advance(1000);
    h.say("them", "第二個問題是什麼？");
    h.advance(1000);
    expect(h.triggered).toEqual(["第一個問題是什麼？", "第一個問題是什麼？ 第二個問題是什麼？"]);
    expect(h.merged).toEqual([false, true]);
    h.advance(5000);
    h.say("them", "第三個問題是什麼？");
    h.advance(1000);
    expect(h.triggered.at(-1)).toBe("第三個問題是什麼？");
    expect(h.merged.at(-1)).toBe(false);
  });

  it("does not join a question the user has already spoken after", () => {
    const h = harness(1000, 5000);
    h.say("them", "你會 Rust 嗎？");
    h.advance(1000);
    h.say("me", "會。");
    h.say("them", "你用了多久？");
    h.advance(1000);
    expect(h.triggered.at(-1)).toBe("你用了多久？");
    expect(h.merged.at(-1)).toBe(false);
  });

  it("can be disabled", () => {
    const h = harness();
    h.auto.enabled = false;
    h.say("them", "第四個問題是什麼？");
    h.advance(10_000);
    expect(h.triggered).toEqual([]);
  });

  it("skips a question to someone else and forgets it", () => {
    const h = harness();
    h.auto.setJudging({ names: ["小安"] });
    h.say("them", "Kevin，你那邊進度怎麼樣？");
    h.advance(1000);
    expect(h.triggered).toEqual([]);
    h.say("them", "小安，你覺得呢？");
    h.advance(1000);
    expect(h.triggered).toEqual(["小安，你覺得呢？"]);
  });

  it("gives a speaker who says more is coming three pauses", () => {
    const h = harness(1000);
    h.say("them", "你會怎麼設計快取？我補充一下");
    h.advance(1000);
    expect(h.triggered).toEqual([]);
    h.say("them", "我們每秒大概一萬次讀取。你會選哪種快取策略？");
    h.advance(1000);
    expect(h.triggered).toHaveLength(1);
    expect(h.triggered[0]).toContain("每秒大概一萬次讀取");
  });

  it("answers the earlier question if the speaker never continues", () => {
    const h = harness(1000);
    h.say("them", "你會怎麼設計快取？我補充一下");
    h.advance(2999);
    expect(h.triggered).toEqual([]);
    h.advance(1);
    expect(h.triggered).toEqual(["你會怎麼設計快取？"]);
  });

  it("ignores small talk but keeps it as context", () => {
    const h = harness(1000);
    h.say("them", "聽得到嗎？");
    h.advance(5000);
    expect(h.triggered).toEqual([]);
    h.say("them", "好，那你為什麼想換工作？");
    h.advance(1000);
    expect(h.triggered).toHaveLength(1);
  });

  it("uses the new delay after setDelay", () => {
    const h = harness(1000);
    h.auto.setDelay(300);
    h.say("them", "What is a mutex?");
    h.advance(300);
    expect(h.triggered).toEqual(["What is a mutex?"]);
  });
});
