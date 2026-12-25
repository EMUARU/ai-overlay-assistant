import { describe, expect, it } from "vitest";
import { BILINGUAL_RULE, bilingualRule, LENGTH_RULE, lengthRule, REWRITE_TASK, REWRITE_TASK_CODING, rewriteRequest, answerGist, ASKED_CHARS, buildSystemPrompt, buildUserContent, historyText, MEMORY_DIGEST_CHARS, memoryDigest, PRESETS } from "../src/prompt";

const base = { answerLanguage: "繁體中文", userContext: "", promptPreset: "interview" as const, customPrompt: "" };

describe("buildSystemPrompt", () => {
  it("uses the answer language and omits empty background", () => {
    const s = buildSystemPrompt({ ...base, userContext: "  " });
    expect(s).toContain("一律用繁體中文回答");
    expect(s).not.toContain("<user_background>");
  });

  it("includes the user's background", () => {
    const s = buildSystemPrompt({ ...base, answerLanguage: "English", userContext: "五年 Rust 後端經驗" });
    expect(s).toContain("<user_background>\n五年 Rust 後端經驗\n</user_background>");
  });

  it("adds the preset's instructions", () => {
    expect(buildSystemPrompt(base)).toContain("STAR");
    const coding = buildSystemPrompt({ ...base, promptPreset: "coding" });
    expect(coding).toContain("### 程式碼");
    expect(coding).toContain("### 測試");
    expect(coding).not.toContain("STAR");
  });

  it("custom preset uses only the user's instructions, which win over the format", () => {
    const s = buildSystemPrompt({ ...base, promptPreset: "custom", customPrompt: "回答一律用條列，最多五點" });
    for (const p of ["interview", "coding", "sales", "meeting"] as const) {
      expect(s).not.toContain(PRESETS[p].instructions);
    }
    expect(s).toContain("<user_instructions>\n回答一律用條列，最多五點\n</user_instructions>");
    expect(s).toContain("以使用者的指示為準");
    expect(s).toContain("第一行用**粗體**"); // general format still applies
  });

  it("custom instructions are added after a preset", () => {
    const s = buildSystemPrompt({ ...base, customPrompt: "附上一個專案例子" });
    expect(s.indexOf("STAR")).toBeLessThan(s.indexOf("附上一個專案例子"));
  });

  it("is deterministic (cacheable)", () => {
    const a = buildSystemPrompt({ ...base, userContext: "x" });
    const b = buildSystemPrompt({ ...base, userContext: "x" });
    expect(a).toBe(b);
  });
});

describe("buildUserContent", () => {
  const shot = { mediaType: "image/jpeg" as const, data: "QUJD", width: 10, height: 10 };

  it("puts the image first, then transcript and task", () => {
    const blocks = buildUserContent({ mode: "assist", transcript: "對方：自我介紹一下", screenshot: shot });
    expect(blocks[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } });
    expect(blocks[1].type).toBe("text");
    const text = (blocks[1] as { text: string }).text;
    expect(text).toContain("<transcript>\n對方：自我介紹一下\n</transcript>");
    expect(text).toContain("依照回答格式");
  });

  it("free questions use the question as the task", () => {
    const blocks = buildUserContent({ mode: "ask", question: "TCP 和 UDP 差在哪？", transcript: "" });
    expect(blocks).toHaveLength(1);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain("（目前沒有逐字稿）");
    expect(text).toContain("<task>\nTCP 和 UDP 差在哪？\n</task>");
  });

  it("modes can carry an extra note", () => {
    const text = (buildUserContent({ mode: "summary", question: "只列待辦", transcript: "x" })[0] as { text: string })
      .text;
    expect(text).toContain("待辦事項");
    expect(text).toContain("補充：只列待辦");
  });

  it("history text drops images and transcript", () => {
    expect(historyText({ mode: "assist", transcript: "very long", screenshot: shot })).toBe("［回答］（附截圖）");
    expect(historyText({ mode: "ask", question: "為什麼？", transcript: "x" })).toBe("［提問］為什麼？");
  });
});

describe("screenshots of the overlay itself (user report)", () => {
  it("tells the model to ignore the AI Overlay window and to finish unfinished code", () => {
    const sys = buildSystemPrompt({ answerLanguage: "繁體中文", userContext: "", promptPreset: "coding", customPrompt: "" });
    expect(sys).toContain("AI Overlay");
    expect(sys).toContain("不要沿用前面回答");
  });
});

describe("UX §9.4 / §9.2c prompts", () => {
  const text = (mode: "assist" | "summary" | "followup") =>
    (buildUserContent({ mode, transcript: "x" })[0] as { text: string }).text;

  it("回答 puts the question first and uses the screen only when it is relevant", () => {
    const t = text("assist");
    expect(t.indexOf("以對方剛問的問題為主")).toBeGreaterThan(-1);
    expect(t.indexOf("以對方剛問的問題為主")).toBeLessThan(t.indexOf("截圖只在"));
    expect(t).toContain("畫面和問題無關時，回答裡完全不要提到畫面");
    // The old 分析螢幕 task lives here now: unfinished code on screen gets solved.
    expect(t).toContain("沒有新的問題、只有畫面上的題目時");
    expect(t).toContain("完整可執行的程式碼");
  });

  it("the coding answer is approach → code → complexity → tests, headings verbatim", () => {
    const sys = buildSystemPrompt({ ...base, promptPreset: "coding" });
    const order = ["### 思路", "### 程式碼", "### 複雜度", "### 測試"].map((h) => sys.indexOf(h));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(sys).toContain("一字不改");
    expect(sys).toContain("2–3 個條列");
    expect(sys).toContain("### 改成（取代第 N–M 行）");
    expect(sys).toContain("```diff");
  });

  it("summary and follow-up keep their own jobs", () => {
    expect(text("summary")).toContain("待辦事項");
    expect(text("followup")).toContain("問對方");
  });
});

describe("whole-session memory (#15)", () => {
  it("history keeps what the other side asked when there is no typed question", () => {
    expect(historyText({ mode: "assist", transcript: "x", asked: "你為什麼離職？" })).toBe("［回答］對方：你為什麼離職？");
    expect(historyText({ mode: "ask", question: "再短一點", transcript: "x", asked: "你為什麼離職？" })).toBe("［提問］再短一點");
    // 摘要 / 反問 are not answers to the last sentence (review of PR 73).
    expect(historyText({ mode: "summary", transcript: "x", asked: "對，我們下週再看" })).toBe("［摘要］");
    expect(historyText({ mode: "followup", transcript: "x", asked: "對，我們下週再看" })).toBe("［反問］");
    const long = "前".repeat(500) + "最後的問題？";
    const h = historyText({ mode: "assist", transcript: "x", asked: long });
    expect(h.length).toBeLessThanOrEqual("［回答］對方：".length + ASKED_CHARS);
    expect(h.endsWith("最後的問題？")).toBe(true);
  });

  it("an answer's gist is its first line of prose, without Markdown or code", () => {
    expect(answerGist("**我在上一份工作把延遲從 2 秒降到 300 毫秒。**\n- 細節")).toBe("我在上一份工作把延遲從 2 秒降到 300 毫秒。");
    expect(answerGist("### 思路\n**用雜湊表一次掃描。**\n```python\nx=1\n```")).toBe("用雜湊表一次掃描。");
    expect(answerGist("```js\nconst a = 1;\n```")).toBe("（程式碼）");
    expect(answerGist("- 第一點 `code`")).toBe("第一點 code");
    expect(answerGist("字".repeat(300))).toHaveLength(160);
    // Review of PR 73: system-design answers open with a bold sub-heading; some answers open with a table.
    expect(answerGist("**需求與規模**（關鍵假設與數字）\n- 每秒 1 萬次寫入，保留 30 天")).toBe("每秒 1 萬次寫入，保留 30 天");
    expect(answerGist("**架構：**\n先用訊息佇列削峰。")).toBe("先用訊息佇列削峰。");
    expect(answerGist("| 欄 | 值 |\n|---|---|\n| a | 1 |\n結論：選 B。")).toBe("結論：選 B。");
    // A bold sentence is content, not a heading.
    expect(answerGist("**用雜湊表一次掃描。**")).toBe("用雜湊表一次掃描。");
    expect(answerGist("**是**")).toBe("是"); // a short bold answer with nothing after it is still the answer
  });

  it("the digest stays under its limit, keeps the newest turns and says how many were left out", () => {
    const turns = Array.from({ length: 80 }, (_, i) => ({ user: `［回答］對方：第 ${i} 題問什麼？`, answer: `**第 ${i} 題的答案${"很".repeat(100)}長。**` }));
    const d = memoryDigest(turns);
    expect(d.length).toBeLessThanOrEqual(MEMORY_DIGEST_CHARS + 40);
    expect(d).toContain("第 79 題問什麼");
    expect(d).not.toContain("第 0 題問什麼");
    expect(d.split("\n")[0]).toMatch(/^- （更早的 \d+ 題省略）$/);
    expect(memoryDigest([])).toBe("");
  });

  it("the turn carries the digest before the transcript, and the system prompt asks for consistency", () => {
    const blocks = buildUserContent({ mode: "assist", transcript: "對方：那你剛剛說的專案呢？" }, "- 問：［回答］對方：介紹專案\n  答：做了結帳系統");
    const text = (blocks.at(-1) as { text: string }).text;
    expect(text).toMatch(/^<earlier_answers>[\s\S]*做了結帳系統[\s\S]*<\/earlier_answers>\n\n<transcript>/);
    expect(buildSystemPrompt({ answerLanguage: "繁體中文", userContext: "", promptPreset: "interview", customPrompt: "" })).toContain("要和之前的回答一致");
  });
});

describe("answer length (#65)", () => {
  const base = { answerLanguage: "繁體中文", userContext: "", customPrompt: "" };
  const text = (t: Parameters<typeof buildUserContent>[0]) =>
    (buildUserContent(t).at(-1) as { text: string }).text;

  it("each mode remembers its own length; standard adds nothing; never in the system prompt", () => {
    for (const preset of ["interview", "sales", "meeting", "custom"] as const) {
      const s = (answerLength: "short" | "standard" | "long") => ({ promptPreset: preset, modeOverrides: { [preset]: { answerLength } } });
      expect(lengthRule(s("standard"), "assist")).toBe("");
      expect(lengthRule(s("short"), "assist")).toBe(LENGTH_RULE.short);
      expect(LENGTH_RULE.short).toContain("3–6 個口語關鍵詞");
      expect(LENGTH_RULE.short).toContain("每句 25 字內");
      expect(lengthRule(s("long"), "ask")).toContain("400 字內");
      // Another mode's choice doesn't leak in.
      const other = { promptPreset: preset, modeOverrides: { [preset === "sales" ? "meeting" : "sales"]: { answerLength: "long" as const } } };
      expect(lengthRule(other, "assist")).toBe("");
      // The system prompt is the same for every length (cacheable, #67).
      expect(buildSystemPrompt({ ...base, ...s("short") })).toBe(buildSystemPrompt({ ...base, ...s("standard") }));
    }
    // The technical-interview mode keeps its sections: no cue card, but 長 applies.
    expect(lengthRule({ promptPreset: "coding", modeOverrides: { coding: { answerLength: "short" } } }, "assist")).toBe("");
    expect(lengthRule({ promptPreset: "coding", modeOverrides: { coding: { answerLength: "long" } } }, "assist")).toContain("回答長度：長");
  });

  it("the length applies to answers only: 摘要 and 反問 keep their own formats", () => {
    const short = { promptPreset: "meeting" as const, modeOverrides: { meeting: { answerLength: "short" as const } } };
    expect(lengthRule(short, "summary")).toBe("");
    expect(lengthRule(short, "followup")).toBe("");
    const answer = text({ mode: "assist", transcript: "x", lengthRule: lengthRule(short, "assist") });
    expect(answer).toMatch(/<task>[\s\S]*提詞卡[\s\S]*<\/task>/);
  });

  it("a rewrite carries the answer it rewrites and its question; no length rule", () => {
    const t = text({
      mode: "ask",
      transcript: "對方：那你怎麼做監控？",
      lengthRule: LENGTH_RULE.long,
      rewrite: { direction: "shorter", answer: "**用 Redis 做快取**\n- 讀多寫少", label: "回答｜介紹快取設計", coding: false },
    });
    expect(t).toContain(REWRITE_TASK.shorter);
    expect(t).toContain("<answer>\n**用 Redis 做快取**\n- 讀多寫少\n</answer>");
    expect(t).toContain("原本的題目：回答｜介紹快取設計");
    expect(t).toContain("不要改答逐字稿裡更新的問題");
    expect(t).not.toContain("回答長度：");
    const coding = text({ mode: "ask", transcript: "", rewrite: { direction: "shorter", answer: "### 思路", label: "回答", coding: true } });
    expect(coding).toContain(REWRITE_TASK_CODING.shorter);
    expect(coding).toContain("小標題一字不改");
  });

  it("typed 短一點 / 詳細一點 are rewrite requests; real questions are not", () => {
    for (const t of ["短一點", "再短一點", "簡短一點", "精簡點", "Shorter", "說短一點", "短一點好嗎", "短一點？"]) expect(rewriteRequest(t), t).toBe("shorter");
    for (const t of ["詳細一點", "再詳細一點", "展開", "長一點", "more detail", "講詳細一點", "詳細一點？"]) expect(rewriteRequest(t), t).toBe("longer");
    for (const t of ["短期目標是什麼？", "詳細說明 CAP 定理", "怎麼展開這個專案", "簡單一點的方法是什麼", "長一點的版本"]) expect(rewriteRequest(t), t).toBeNull();
    expect(REWRITE_TASK.shorter).toContain("同一題");
    expect(REWRITE_TASK.longer).toContain("第一行不變");
  });

  it("摘要 starts with the last few minutes and ends with to-dos", () => {
    const text = (buildUserContent({ mode: "summary", transcript: "x" }).at(-1) as { text: string }).text;
    const recent = text.indexOf("最近幾分鐘");
    const whole = text.indexOf("整場重點");
    const todo = text.indexOf("待辦事項");
    expect(recent).toBeGreaterThan(0);
    expect(recent).toBeLessThan(whole);
    expect(whole).toBeLessThan(todo);
    expect(text).toContain("- [ ] 負責人：事項（期限）"); // copyable Markdown checklist (#23)
  });
});

it("a table-only answer is remembered as （表格）, a code-only one as （程式碼）", () => {
  expect(answerGist("| 方案 | 延遲 |\n|---|---|\n| A | 1ms |")).toBe("（表格）");
  expect(answerGist("```ts\nconst a = 1;\n```")).toBe("（程式碼）");
});


describe("bilingual answers (#77)", () => {
  const s = (promptPreset: "interview" | "coding" | "sales", bilingual?: boolean, answerLength?: "short") => ({
    promptPreset,
    modeOverrides: { [promptPreset]: { bilingual, answerLength } },
  });
  const text = (t: Parameters<typeof buildUserContent>[0]) => (buildUserContent(t).at(-1) as { text: string }).text;

  it("asks for an English line, then one line of Chinese, only when the question is in English", () => {
    const lines = BILINGUAL_RULE.split("\n");
    expect(lines[0]).toContain("用英文問");
    expect(lines[1]).toMatch(/第一行.*直接照著唸的英文/);
    expect(lines[2]).toMatch(/第二行.*只有一行.*中文意思/);
    // They replace the format's own first line, or it would be said three times.
    expect(lines[3]).toMatch(/取代原本格式的第一行.*不要再把同一句寫一次/);
    expect(lines[4]).toMatch(/中文問時.*不要用這個格式/);
  });

  it("the second line is in the answer language; an English answer needs none", () => {
    const on = { promptPreset: "interview" as const };
    expect(bilingualRule({ ...on, answerLanguage: "日本語" }, "assist")).toContain("這句英文的日本語意思");
    expect(bilingualRule({ ...on, answerLanguage: "日本語" }, "assist")).not.toContain("繁體中文");
    for (const answerLanguage of ["English", "en-US", "英文", "英語（美式）"]) expect(bilingualRule({ ...on, answerLanguage }, "assist")).toBe("");
  });

  it("is on in 面試, off elsewhere, and each mode remembers its own choice", () => {
    expect(bilingualRule({ promptPreset: "interview" }, "assist")).toBe(BILINGUAL_RULE);
    expect(bilingualRule(s("interview", false), "assist")).toBe("");
    expect(bilingualRule({ promptPreset: "sales" }, "assist")).toBe("");
    expect(bilingualRule(s("sales", true), "ask")).toBe(BILINGUAL_RULE);
  });

  it("leaves 摘要, 反問 and the technical-interview sections alone", () => {
    expect(bilingualRule(s("interview", true), "summary")).toBe("");
    expect(bilingualRule(s("interview", true), "followup")).toBe("");
    expect(bilingualRule(s("coding", true), "assist")).toBe("");
  });

  it("goes together with the cue card, and is not in the system prompt", () => {
    const both = s("interview", true, "short");
    const t = text({ mode: "assist", transcript: "x", lengthRule: lengthRule(both, "assist"), bilingualRule: bilingualRule(both, "assist") });
    expect(t.indexOf("提詞卡")).toBeGreaterThan(0);
    expect(t.indexOf("英文關鍵詞")).toBeGreaterThan(t.indexOf("提詞卡"));
    const base = { answerLanguage: "繁體中文", userContext: "", customPrompt: "" };
    expect(buildSystemPrompt({ ...base, ...both })).toBe(buildSystemPrompt({ ...base, ...s("interview", false) }));
  });

  it("a rewrite keeps the two lines instead of getting the rule again", () => {
    const rewrite = { direction: "shorter" as const, answer: "**I led it.**\n我帶過", label: "回答", coding: false };
    const t = text({ mode: "ask", transcript: "", bilingualRule: BILINGUAL_RULE, rewrite });
    expect(t).not.toContain("雙語回答：");
    expect(t).toContain("兩行都保留");
  });
});
