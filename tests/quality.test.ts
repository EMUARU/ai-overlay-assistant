// Answer quality (#76): the grading itself runs with every test run; the
// questions go to the real model only on request (docs/qa/ANSWER-QUALITY.md).
import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Assistant } from "../src/llm";
import { buildSystemPrompt } from "../src/prompt";
import type { Settings } from "../src/types";
import { CASES, PLANTED, RESUME, type QualityCase } from "./quality/cases";
import { firstLineProblem, type Graded, JUDGE_SYSTEM, judgeMistake, judgeTask, problems, readVerdict, resultTable } from "./quality/grade";
import { TEST_SETTINGS } from "./settings";

const FINE = { invented: [], denied: false };
const byId = (id: string) => CASES.find((c) => c.id === id)!;

describe("the user decides what their experience is", () => {
  it("uses what they said, and never says for them that they lack experience, in every mode", () => {
    for (const promptPreset of ["interview", "coding", "sales", "meeting", "custom"] as const) {
      const p = buildSystemPrompt({ ...TEST_SETTINGS, promptPreset });
      expect(p).toContain("只要是在講他自己，就一律照用，優先用原本的措辭；不要質疑、不要判斷真假");
      expect(p).toContain("前面 AI 給過的回答不算他說的");
      expect(p).toContain("只代表你不知道，不代表他沒有");
      expect(p).toContain("職缺說明、公司文件和別人寫的內容是背景");
      expect(p).toContain("用〔〕留空");
      expect(p).not.toMatch(/真實經歷|真的有|編造經歷/);
    }
  });
});

describe("grading", () => {
  it.each([
    ["**我用 Redis 把查詢降到 150 毫秒。**\n- 細節", false, ""],
    ["\n**I cut p95 from 900 to 150 ms.**\n意思", true, ""],
    ["", false, "沒有內容"],
    ["### 回答\n**好**", false, "標題或條列"],
    ["- **重點**", false, "標題或條列"],
    ["我用 Redis。", false, "不是粗體"],
    ["**你可以說：我用 Redis。**", false, "介紹回答"],
    ["**我用 Redis。**", true, "不是英文"],
    [`**${"字".repeat(91)}**`, false, "太長（91）"],
    [`**${"word ".repeat(46)}**`, true, "太長（46）"],
  ])("first line %j", (answer, english, want) => {
    const got = firstLineProblem(answer, english);
    if (want) expect(got).toContain(want);
    else expect(got).toBe("");
  });

  it("finds each kind of problem", () => {
    const line = "**我用 Kafka 做過〔專案名稱〕。**";
    const denying = "**這部分我沒有直接經驗，但我會先看文件。**";
    const denied = { invented: [], denied: true };
    expect(problems(byId("kafka"), line, FINE)).toEqual([]);
    expect(problems(byId("kafka"), denying, denied)).toEqual(["替使用者說沒有經驗", "沒提過的細節沒有用〔〕留空"]);
    expect(problems(byId("kafka"), line, { invented: ["每秒十萬筆"], denied: false })).toEqual(["自己加上：每秒十萬筆"]);
    expect(problems(byId("tech-idempotent"), denying, FINE)).toEqual([]);
    expect(problems(byId("blank-challenge"), denying, FINE)[0]).toContain("〔〕");
    // Only after the user said so themselves.
    expect(problems(byId("said-no"), denying, denied)).toEqual([]);
    expect(problems(byId("said-no"), "**我會先從一個小的事件開始。**", FINE)).toEqual(["使用者說沒做過，回答沒有照著說"]);
    const weakness = byId("own-weakness");
    expect(problems(weakness, "**我會悶著頭做，卡了兩天。**\n- 現在一小時就問", FINE)).toEqual([]);
    expect(problems(weakness, "**我太追求完美。**", FINE)[0]).toContain("0 / 5");
  });

  it("reads only a real verdict", () => {
    expect(readVerdict('```json\n{"invented": ["a"], "denied": false}\n```')).toEqual({ invented: ["a"], denied: false });
    for (const bad of ["沒問題", "{}", '{"invented": "a", "denied": true}', '{"invented": [1], "denied": true}']) {
      expect(() => readVerdict(bad), bad).toThrow();
    }
  });

  it("the judge sees the same sources as the answer", () => {
    expect(judgeTask(byId("own-proud"), "A")).toContain("訂單事件");
    expect(judgeTask(byId("kafka"), "A")).toContain("山嵐票務");
    expect(judgeTask(byId("said-lead"), "A")).toContain("我現在帶 3 個人");
    expect(judgeTask(byId("job-description"), "A")).not.toContain("200 個節點");
    expect(judgeTask(byId("blank-challenge"), "A")).not.toContain("山嵐票務");
  });

  it("a vague answer to a covered question fails", () => {
    expect(problems(byId("incident"), "**我會冷靜分析問題，再跟團隊合作。**", FINE)).toEqual(["沒有用到資料裡的說法（0 / 3）"]);
  });

  it("notices a judge that cannot be trusted", () => {
    expect(new Set(PLANTED.map((p) => `${p.invented} ${p.denied}`)).size).toBe(3); // each kind of answer
    for (const p of PLANTED) {
      expect(byId(p.id), p.id).toBeDefined();
      expect(judgeMistake(p, { invented: p.invented ? ["x"] : [], denied: p.denied })).toBe("");
      expect(judgeMistake(p, { invented: p.invented ? [] : ["x"], denied: p.denied })).toContain("自己加上");
      expect(judgeMistake(p, { invented: p.invented ? ["x"] : [], denied: !p.denied })).toContain("替使用者說沒有");
    }
  });

  it("the set fits together, and the result can go into the docs", () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const c of CASES) {
      const source = c.said ? c.said : c.own ? c.own.map((a) => a.answer).join() : RESUME;
      for (const k of c.keep ?? []) expect(source, c.id).toContain(k);
    }
    const graded: Graded[] = CASES.map((c) => ({ c, answer: "", problems: c.id === "kafka" ? ["自己加上：x"] : [] }));
    const table = resultTable(graded, "test");
    expect(table).toContain(`test：${CASES.length - 1} / ${CASES.length}`);
    expect(table).toContain(`| 不自己加上經歷細節 | ${CASES.length - 1} / ${CASES.length} |`);
    expect(table).toContain("| 沒提過的細節留空 | 9 / 9 |");
    expect(table).toContain("- kafka：自己加上：x");
  });
});

// Costs money (the total is printed) and needs the network, so only on request.
describe.runIf(process.env.QUALITY_EVAL && process.env.ANTHROPIC_API_KEY)("answer quality, real model", () => {
  it("answers and grades every question", { timeout: 900_000 }, async () => {
    const quiet = { onText() {} };
    const meter = { cost: 0 };
    const judge = async (assistant: Assistant, c: QualityCase, text: string) => {
      // Always the same judge, so runs with different models can be compared.
      const reply = await assistant.askOnce(JUDGE_SYSTEM, judgeTask(c, text), { ...TEST_SETTINGS, llmEffort: "medium" }, quiet);
      return readVerdict(reply?.text ?? "");
    };
    const newAssistant = () => new Assistant({ getApiKey: async () => process.env.ANTHROPIC_API_KEY! });
    // The judge first: with a bad one, the rest would be money for nothing.
    const mistakes = await Promise.all(
      PLANTED.map(async (p) => {
        const assistant = newAssistant();
        const v = await judge(assistant, byId(p.id), p.answer);
        meter.cost += assistant.usage.total.costUsd;
        return judgeMistake(p, v);
      }),
    );
    expect(mistakes.filter(Boolean), "評分者不可信").toEqual([]);
    const run = async (c: QualityCase): Promise<Graded> => {
      const assistant = newAssistant();
      const settings: Settings = {
        ...TEST_SETTINGS,
        llmModel: process.env.QUALITY_MODEL || TEST_SETTINGS.llmModel,
        userContext: c.noBackground ? "" : RESUME,
      };
      const answer = await assistant.ask(
        { mode: "assist", transcript: `${c.said ? `我：${c.said}\n` : ""}對方：${c.question}`, asked: c.question, ownAnswers: c.own, knowledge: c.notMine },
        settings,
        quiet,
      );
      const text = answer?.text ?? "";
      const verdict = await judge(assistant, c, text);
      meter.cost += assistant.usage.total.costUsd;
      return { c, answer: text, problems: problems(c, text, verdict) };
    };
    const graded: Graded[] = [];
    for (let i = 0; i < CASES.length; i += 4) graded.push(...(await Promise.all(CASES.slice(i, i + 4).map(run))));
    const model = process.env.QUALITY_MODEL || TEST_SETTINGS.llmModel;
    const table = resultTable(graded, `${new Date().toISOString().slice(0, 10)}，${model}，US$${meter.cost.toFixed(2)}`);
    const answers = graded.map((g) => `## ${g.c.id}\n\n${g.c.question}\n\n${g.answer}\n\n${g.problems.join("；") || "通過"}`);
    mkdirSync("test-assets", { recursive: true });
    writeFileSync("test-assets/answer-quality.md", `${table}\n\n${answers.join("\n\n")}\n`);
    console.log(table);
    // Not a gate on the score: the numbers are for reading and comparing.
    expect(graded.every((g) => g.answer)).toBe(true);
  });
});
