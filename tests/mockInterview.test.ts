// @vitest-environment jsdom
// Mock interview (#19).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerResult, AnswerSink } from "../src/llm";
import { gradeTask, GRACE_MS, type MockHost, MockInterview, practiceSystem, QUESTIONS, questionTask, SETTLE_MS, splitNext, type PracticeTurn, scoreOf } from "../src/mockInterview";
import { reportInput, reportTask } from "../src/report";
import { setup } from "./appHarness";
import type { WeakQuestion } from "../src/practiceList";
import { TEST_SETTINGS } from "./settings";

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const answer = () => $("#mock-answer") as HTMLTextAreaElement;
const main = () => $("#mock-main") as HTMLButtonElement;
const me = (text: string, isFinal = true) => ({ speaker: "me" as const, text, isFinal, start: 0, duration: 1 });

describe("prompts", () => {
  it("each mode has its own role; the background goes along", () => {
    const of = (promptPreset: "interview" | "coding" | "sales") => practiceSystem({ ...TEST_SETTINGS, promptPreset, userContext: "五年 Rust 經驗" });
    expect(of("interview")).toContain("行為題");
    expect(of("coding")).toContain("系統設計");
    expect(of("sales")).toContain("潛在客戶");
    expect(of("interview")).toContain("五年 Rust 經驗");
  });

  it("questions are not repeated; the last answer asks for no further question", () => {
    const turns = Array.from({ length: QUESTIONS - 1 }, (_, i) => ({ question: `題目${i}`, answer: "x" }));
    expect(questionTask(turns.slice(0, 2))).toContain("- 題目1");
    expect(gradeTask(turns.slice(0, 1), turns[1])).toContain("<next>");
    expect(gradeTask(turns, { question: "最後", answer: "x" })).not.toContain("<next>");
  });

  it("the next question never shows in the feedback, also while it arrives", () => {
    const full = "**7 / 10** 不錯\n- a < b\n<next>你怎麼帶新人？";
    for (let i = 0; i <= full.length; i++) {
      const { feedback } = splitNext(full.slice(0, i));
      expect("**7 / 10** 不錯\n- a < b").toContain(feedback);
    }
    expect(splitNext(full)).toEqual({ feedback: "**7 / 10** 不錯\n- a < b", next: "你怎麼帶新人？" });
    expect(splitNext("x<next>題目</next>\n").next).toBe("題目");
  });

  it("the report knows it was practice: nobody to write to", () => {
    const input = reportInput([{ speaker: "me", text: "x" }], "interview", new Date());
    expect(reportTask(input)).toContain("感謝信草稿");
    const task = reportTask({ ...input, practice: true });
    expect(task).not.toContain("感謝信");
    expect(task).toContain("模擬練習");
    expect(task).toContain("改進建議");
  });
});

describe("practice", () => {
  let replies: (string | Error | AnswerResult)[];
  let asked: string[];
  let listening: boolean;
  let ended: PracticeTurn[] | null;
  let mock: MockInterview;
  let saved: [string, string][];
  let saveFails: boolean;
  let weak: WeakQuestion[];
  let mastered: string[];

  beforeEach(async () => {
    vi.useFakeTimers();
    await setup(); // the page
    replies = [];
    asked = [];
    listening = false;
    ended = null;
    saved = [];
    saveFails = false;
    weak = [];
    mastered = [];
    mock = new MockInterview(document, {
      settings: () => TEST_SETTINGS,
      ask: async (_system: string, content: string, sink: AnswerSink) => {
        asked.push(content);
        const r = replies.shift();
        if (r === undefined) return new Promise<null>(() => {}); // never answers
        if (r instanceof Error) throw r;
        const result = typeof r === "string" ? { text: r } : r;
        for (const c of result.text) sink.onText(c);
        return result;
      },
      abort: () => {},
      startListening: async () => (listening = true),
      stopListening: async () => {
        listening = false;
      },
      isListening: () => listening,
      weakQuestions: async () => weak,
      mastered: (question) => void mastered.push(question),
      saveAnswer: async (question, answer) => {
        if (saveFails) return { ok: false, text: "沒有存入" };
        saved.push([question, answer]);
        return { ok: true, text: "已存入答案庫" };
      },
      closed: (turns) => {
        ended = turns;
      },
    });
  });
  afterEach(() => vi.useRealTimers());

  it("asks, hears, grades with the next question, and ends with every answer", async () => {
    replies = ["請自我介紹", "**6 / 10** 可以\n<next>為什麼離職？", "**8 / 10** 很好\n<next>第三題"];
    await mock.open();
    expect($("#mock-question").textContent).toBe("請自我介紹");
    expect($("#mock-title").textContent).toBe("模擬面試 · 第 1 / 5 題");
    mock.onTranscript(me("我做後端", false));
    mock.onTranscript(me("我做後端"));
    mock.onTranscript({ ...me("別人說的話"), speaker: "them" as never });
    mock.onTranscript(me("五年了。"));
    expect(answer().value).toBe("我做後端五年了。");
    const first = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram);
    await first;
    expect(asked[1]).toContain("<answer>\n我做後端五年了。\n</answer>");
    expect($("#mock-feedback").textContent).toContain("6 / 10");
    expect($("#mock-feedback").textContent).not.toContain("離職");
    expect(main().textContent).toBe("下一題");
    // Talking while reading the feedback belongs to no answer.
    mock.onTranscript(me("嗯嗯"));
    await mock.main();
    expect($("#mock-question").textContent).toBe("為什麼離職？");
    expect(asked).toHaveLength(2); // it came with the feedback
    expect(answer().value).toBe("");
    answer().value = "想接觸更大的流量"; // typing works too
    const second = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram);
    await second;
    await mock.close();
    expect(ended).toEqual([
      { question: "請自我介紹", answer: "我做後端五年了。" },
      { question: "為什麼離職？", answer: "想接觸更大的流量" },
    ]);
    expect(listening).toBe(false);
    expect($("#mock-view").hidden).toBe(true);
    expect($("#main-view").hidden).toBe(false);
  });

  it("asks what went badly before first, and lets go of what goes well now (#79)", async () => {
    const q = (question: string): WeakQuestion => ({ question, reason: "沒有數字", preset: "interview" });
    weak = [q("為什麼離職？"), q("最大的挑戰？")];
    // The first is graded without a next question, the second asks for a new one.
    replies = ["**8 / 10** 好", "**6.5 / 10** 普通\n<next>新題目"];
    await mock.open();
    expect($("#mock-question").textContent).toBe("為什麼離職？");
    expect($("#mock-status").textContent).toBe("上次沒答好：沒有數字");
    expect(asked).toHaveLength(0); // no request, no wait
    const answerIt = async () => {
      answer().value = "回答";
      const done = mock.main();
      await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram);
      await done;
    };
    await answerIt();
    expect(asked[0]).not.toContain("<next>");
    expect(mastered).toEqual(["為什麼離職？"]);
    await mock.main();
    expect($("#mock-question").textContent).toBe("最大的挑戰？");
    await answerIt();
    expect(asked[1]).toContain("<next>");
    expect(mastered).toHaveLength(1);
    await mock.main();
    expect($("#mock-question").textContent).toBe("新題目");
    await mock.close();
  });

  it("reads the score", () => {
    expect(["**7 / 10** 好", "8.5/10", "** 10 / 10 **", "不錯，7 / 10", ""].map(scoreOf)).toEqual([7, 8.5, 10, null, null]);
  });

  it("keeps a graded answer, corrected first or not (#114)", async () => {
    mock.bind();
    const save = $("#mock-save") as HTMLButtonElement;
    const type = (text: string) => {
      answer().value = text;
      answer().dispatchEvent(new Event("input"));
    };
    replies = ["請自我介紹", "**6 / 10** 可以\n<next>為什麼離職？", "**8 / 10**"];
    await mock.open();
    type("我做後端");
    expect(save.hidden).toBe(true); // not before it is graded
    const graded = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram);
    await graded;
    expect(save.hidden).toBe(false);
    expect(answer().readOnly).toBe(false);
    save.click();
    await vi.waitFor(() => expect(save.textContent).toBe("已存入答案庫"));
    expect(save.disabled).toBe(true);
    type("我做後端五年");
    expect(save.textContent).toBe("存入答案庫");
    saveFails = true;
    save.click();
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    expect($("#mock-view").textContent).toContain("沒有存入");
    saveFails = false;
    save.click();
    await vi.waitFor(() => expect(saved).toEqual([["請自我介紹", "我做後端"], ["請自我介紹", "我做後端五年"]]));
    type(" ");
    expect(save.disabled).toBe(true);
    await mock.main();
    expect(save.hidden).toBe(true);
    // The report is about what was said, not about the corrected text.
    await mock.close();
    expect(ended).toEqual([{ question: "請自我介紹", answer: "我做後端" }]);
  });

  it("waits for the last words, but not forever", async () => {
    replies = ["Q", "**5 / 10**"];
    await mock.open();
    mock.onTranscript(me("最後結果", false));
    const done = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram + 1000);
    expect(asked).toHaveLength(1);
    mock.onTranscript(me("最後結果是成長三成"));
    await done;
    expect(asked[1]).toContain("最後結果是成長三成");
    await mock.close();

    replies = ["Q", "**5 / 10**"];
    await mock.open();
    answer().value = "打字";
    mock.onTranscript(me("（辨識中…）", false));
    const stuck = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram + SETTLE_MS);
    await stuck;
    expect(asked.at(-1)).toContain("<answer>\n打字\n</answer>");
  });

  it("an empty answer is not graded", async () => {
    replies = ["Q"];
    await mock.open();
    const done = mock.main();
    await vi.advanceTimersByTimeAsync(GRACE_MS.deepgram);
    await done;
    expect(asked).toHaveLength(1);
    expect($("#mock-status").textContent).toContain("還沒有收到你的回答");
    expect(main().disabled).toBe(false);
  });

  it("an error keeps the answer and can be tried again", async () => {
    replies = ["Q", new Error("無法連線到 Claude，請檢查網路。"), "**7 / 10**\n<next>Q2"];
    listening = false;
    await mock.open();
    listening = false; // no microphone: typed
    answer().value = "我的回答";
    await mock.main();
    expect($("#mock-status").textContent).toContain("無法連線");
    expect(main().textContent).toBe("再試一次");
    await mock.main();
    await vi.waitFor(() => expect(main().textContent).toBe("下一題"));
    expect(asked[2]).toContain("我的回答");
  });

  it("a reply without the next question: asks for it", async () => {
    replies = ["Q", "**7 / 10** 忘了下一題", "Q2"];
    await mock.open();
    listening = false;
    answer().value = "x";
    await mock.main();
    await mock.main();
    expect($("#mock-question").textContent).toBe("Q2");
    expect(asked[2]).toContain("- Q");
  });

  it("ends after the last question; ending while grading keeps that answer", async () => {
    replies = ["Q1", ...Array.from({ length: QUESTIONS - 1 }, (_, i) => `**5 / 10**\n<next>Q${i + 2}`), "**9 / 10**"];
    await mock.open();
    listening = false;
    for (let i = 0; i < QUESTIONS; i++) {
      answer().value = `A${i}`;
      await mock.main();
      if (i < QUESTIONS - 1) await mock.main();
    }
    expect(main().textContent).toBe("看報告");
    await mock.main();
    expect(ended).toHaveLength(QUESTIONS);

    replies = ["Q1"];
    await mock.open();
    listening = false;
    answer().value = "半途";
    void mock.main(); // never comes back
    await vi.advanceTimersByTimeAsync(0);
    await mock.close();
    expect(ended).toEqual([{ question: "Q1", answer: "半途" }]);
  });

  it("ending while the model still loads stops the microphone once it is open", async () => {
    replies = ["Q", "Q"];
    let loaded = () => {};
    const stop = vi.fn(async () => void (listening = false));
    const host = (mock as unknown as { host: MockHost }).host;
    host.stopListening = stop;
    host.startListening = () => new Promise((r) => (loaded = () => r((listening = true))));
    await mock.open();
    const closing = mock.close();
    expect(ended).toEqual([]); // the user does not wait
    await vi.advanceTimersByTimeAsync(0);
    expect(stop).not.toHaveBeenCalled();
    loaded();
    await closing;
    expect(stop).toHaveBeenCalledOnce();
    expect(listening).toBe(false);
  });

  it("closing before any answer makes no report", async () => {
    replies = ["Q"];
    await mock.open();
    await mock.close();
    expect(ended).toEqual([]);
  });
});

describe("in the app", () => {
  it("microphone only, outside the meeting, and the report stays out of its memory", async () => {
    const { app, backend, emit, requests } = await setup({}, ["請自我介紹"]);
    emit("listening", true);
    emit("transcript", { ...me("會議裡的話"), speaker: "them" });
    const meeting = app.store.snapshot();
    await app.openSettings();
    // Imported but not saved yet: the questions need it.
    (document.querySelector('[name="userContext"]') as HTMLTextAreaElement).value = "五年 Rust 經驗";
    $("#btn-mock").click();
    await vi.waitFor(() => expect($("#mock-question").textContent).toBe("請自我介紹"));
    expect(requests[0].body.system[0].text).toContain("五年 Rust 經驗");
    expect(app.settings.userContext).toBe("五年 Rust 經驗");
    expect(backend.stopListening).toHaveBeenCalled(); // the session that also heard the computer
    expect(backend.startListening).toHaveBeenLastCalledWith(true);
    expect($("#mock-view").hidden).toBe(false);
    emit("listening", false);
    emit("listening", true);

    // A question from the microphone starts no automatic answer.
    emit("transcript", { ...me("你最大的缺點是什麼？"), practice: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(requests).toHaveLength(1);
    expect(answer().value).toContain("你最大的缺點");
    expect(app.store.snapshot()).toEqual(meeting);
    emit("hotkey", "summary"); // meeting keys do nothing here
    expect(requests).toHaveLength(1);

    emit("listening", false);
    emit("hotkey", "assist"); // 我答完了
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect(main().textContent).toBe("下一題"));
    $("#mock-end").click();
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    const { messages } = requests[2].body;
    expect(messages).toHaveLength(1);
    const text = messages[0].content.at(-1).text as string;
    expect(text).toContain("對方：請自我介紹");
    expect(text).toContain("我：你最大的缺點是什麼？");
    expect(text).not.toContain("會議裡的話");
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect(app.assistant.turns).toBe(0);
    expect(app.exportMarkdown()).toContain("模擬練習報告");
  });

  it("last words: each side's go where they were said", async () => {
    const { app, emit } = await setup({}, ["Q1"]);
    emit("listening", true);
    await app.openSettings();
    $("#btn-mock").click();
    await vi.waitFor(() => expect($("#mock-question").textContent).toBe("Q1"));
    // The meeting's engine finishes after the practice has opened.
    emit("transcript", { ...me("會議的最後一句"), speaker: "them", practice: false });
    expect(app.store.snapshot().map((l) => l.text)).toEqual(["會議的最後一句"]);
    expect(answer().value).toBe("");
    $("#mock-end").click();
    // The practice's engine finishes after it has closed.
    emit("transcript", { ...me("練習的最後一句"), practice: true });
    emit("listening", false);
    emit("transcript", { ...me("還有一句"), practice: true });
    expect(app.store.snapshot().map((l) => l.text)).toEqual(["會議的最後一句"]);
  });
});
