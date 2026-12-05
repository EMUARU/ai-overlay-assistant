import { describe, expect, it } from "vitest";
import { AutoAnswerer, continuesSpeaking, isSmallTalk, lastSentence, looksLikeQuestion } from "../src/autoAnswer";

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

  // Labelled examples from interviews and meetings: [speech, should answer].
  const CASES: Array<[string, boolean]> = [
    // Real questions (zh)
    ["你為什麼想離開現在的公司？", true],
    ["可以說說你在上一份工作負責什麼嗎", true],
    ["如果流量突然暴增十倍，你會怎麼處理", true],
    ["你覺得自己最大的缺點是什麼", true],
    ["請你說明一下你的專案架構", true],
    ["我們有一個訂單系統，每天大概一百萬筆。你會怎麼設計資料庫", true],
    ["這段程式碼有什麼問題", true],
    ["你有沒有帶過團隊", true],
    ["Redis 和 Memcached 差在哪", true],
    ["談談你對敏捷開發的看法", true],
    ["你期望的薪資是多少？嗯。", true],
    ["你怎麼看待加班？好。", true],
    ["舉個例子說明你怎麼解決衝突", true],
    // Real questions (en)
    ["What is the difference between a process and a thread?", true],
    ["How do you handle disagreements with your manager", true],
    ["Tell me about a time you failed.", true],
    ["We have a legacy monolith. How would you migrate it to microservices?", true],
    ["Why should we hire you? Um.", true],
    ["Could you explain how a hash map works", true],
    ["Give me an example of a project you led.", true],
    // Requests with a tag question, and questions about what is on screen
    ["請你簡單自我介紹一下，好嗎？", true],
    ["如果流量暴增十倍，你會怎麼處理，可以嗎？", true],
    ["Tell me about your last project, OK?", true],
    ["你看到我畫面上的這段程式碼，有什麼問題？", true],
    ["你有聽清楚我的問題嗎", true],
    ["我們開始吧。先說說你為什麼離職？", true],
    ["Can you see my screen? What does this function return?", true],
    // Small talk, checks, reactions (zh)
    ["你之前用過 Kubernetes，對吧？", false],
    ["現在看得到嗎？", false],
    ["請問你看得到我分享的畫面嗎？", false],
    ["請問聽得到嗎", false],
    ["你聽得到我嗎", false],
    ["你好嗎？", false],
    ["聽得到我的聲音嗎？", false],
    ["可以聽到嗎", false],
    ["看得到我的畫面嗎？", false],
    ["準備好了嗎？", false],
    ["那我們開始吧。", false],
    ["吃飯了嗎？", false],
    ["這樣做比較快，對吧？", false],
    ["我們先這樣，好嗎？", false],
    ["嗯？", false],
    ["蛤？", false],
    // Small talk (en)
    ["How are you?", false],
    ["Can you hear me?", false],
    ["Can you see my screen?", false],
    ["Are you ready?", false],
    ["That makes sense, right?", false],
    ["Shall we get started?", false],
    // Statements
    ["好，我們今天面試大概一個小時。", false],
    ["我先介紹一下我們團隊。", false],
    ["This role is mostly backend work.", false],
    ["我補充一下背景，這個系統是十年前寫的", false],
    ["你覺得呢？我再補充一下", false],
    ["Let me add one more thing", false],
  ];

  it("classifies the labelled examples", () => {
    const wrong = CASES.filter(([text, want]) => looksLikeQuestion(text) !== want);
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    expect(wrong).toEqual([]);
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
