// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMeeting, Recovery, SAVE_DELAY_MS, type SavedMeeting } from "../src/recovery";
import { setup } from "./appHarness";

const snippet = { name: "筆記.md", heading: "", passage: 1, text: "十萬 QPS" };
const meeting: SavedMeeting = {
  lines: [
    { speaker: "them", text: "請介紹你的專案", translation: "Tell me about your project" },
    { speaker: "me", text: "我做過訂單系統" },
  ],
  answers: [{ time: "2026-12-23T07:40:00.000Z", label: "回答", answer: "先講規模", coding: false, knowledge: [snippet], sources: [snippet] }],
  memory: [{ user: "請介紹你的專案", answer: "先講規模" }],
};
const file = (m: unknown = meeting) => JSON.stringify({ savedAt: "2026-12-23T07:41:00.000Z", meeting: m });
const saved = (fn: unknown) => {
  const text = vi.mocked(fn as (c: string) => void).mock.calls.at(-1)![0];
  return text && readMeeting(text)!.meeting;
};
const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const say = (text: string, speaker = "them") => ({ speaker, text, isFinal: true, start: 0, duration: 1 });
const later = () => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("readMeeting", () => {
  it("reads what was saved", () => {
    expect(readMeeting(file())!.meeting).toEqual(meeting);
  });

  it("refuses anything else, so the page never works with half a meeting", () => {
    for (const bad of [
      "", "null", "[]", "{", "{}", `{"savedAt":"2026-12-23T07:41:00Z"}`,
      file(null),
      file({ ...meeting, lines: [{ speaker: "someone", text: "x" }] }),
      file({ ...meeting, lines: [{ speaker: "me" }] }),
      file({ ...meeting, answers: [{ ...meeting.answers[0], time: "yesterday" }] }),
      file({ ...meeting, answers: [{ ...meeting.answers[0], sources: undefined }] }),
      file({ ...meeting, memory: undefined }),
      file().replace("2026-12-23T07:41:00.000Z", "?"),
    ]) {
      expect(readMeeting(bad), bad).toBeNull();
    }
  });
});

describe("saving the running meeting", () => {
  it("writes a few seconds after a change, once, and not again without one", async () => {
    const { emit, backend } = await setup();
    await later();
    expect(backend.recoverySave).not.toHaveBeenCalled(); // nothing said yet
    emit("transcript", say("第一題"));
    emit("transcript", say("我的回答", "me"));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(backend.recoverySave).not.toHaveBeenCalled();
    await later();
    expect(backend.recoverySave).toHaveBeenCalledTimes(1);
    expect(saved(backend.recoverySave)).toMatchObject({ lines: [{ text: "第一題" }, { text: "我的回答" }] });
    emit("transcript", { ...say("還在說"), isFinal: false });
    await later();
    expect(backend.recoverySave).toHaveBeenCalledTimes(1);
  });

  it("keeps answers and memory, but no screenshot", async () => {
    const { app, emit, backend } = await setup();
    emit("transcript", say("請介紹你的專案"));
    await app.run("assist");
    await later();
    const m = saved(backend.recoverySave) as SavedMeeting;
    expect(m.answers[0].answer).toContain("先談專案經驗");
    expect(m.memory).toHaveLength(1);
    expect(vi.mocked(backend.recoverySave).mock.calls.at(-1)![0]).not.toContain("SU1H");
  });

  it("deletes the file at once when the meeting is cleared; undo saves it again", async () => {
    const { app, emit, backend } = await setup();
    emit("transcript", say("第一題"));
    await later();
    app.clearSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.recoverySave).toHaveBeenLastCalledWith("");
    q("#banner button").click();
    await later();
    expect(saved(backend.recoverySave)).toMatchObject({ lines: [{ text: "第一題" }] });
  });

  it("says once when saving fails, and tries again at the next change", async () => {
    const recoverySave = vi.fn(async () => Promise.reject("磁碟已滿"));
    const { emit } = await setup({ recoverySave });
    emit("transcript", say("一"));
    await later();
    expect(q("#banner").textContent).toContain("磁碟已滿");
    q("#banner").click();
    emit("transcript", say("一", "me"));
    await later();
    expect(recoverySave).toHaveBeenCalledTimes(2);
    expect(q("#banner").hidden).toBe(true);
  });
});

describe("after a crash", () => {
  const crashed = (overrides = {}) => setup({ recoveryLoad: vi.fn(async () => ({ meeting: file(), damaged: false })), ...overrides });

  it("asks nothing after a normal exit", async () => {
    await setup();
    expect(q("#resume").hidden).toBe(true);
  });

  it("puts transcript, answers and memory back on 接續上一場", async () => {
    const { app, assistant, emit, backend } = await crashed();
    expect(q("#resume").hidden).toBe(false);
    expect(q("#resume-text").textContent).toContain("2 段逐字稿、1 則回答");
    expect(app.store.isEmpty()).toBe(true);
    emit("transcript", say("我們繼續"));
    q("#btn-resume").click();
    expect(q("#resume").hidden).toBe(true);
    expect(app.store.all().map((l) => l.text)).toEqual(["請介紹你的專案", "我做過訂單系統", "我們繼續"]);
    expect(new Set(app.store.all().map((l) => l.id)).size).toBe(3);
    expect(q("#answer").textContent).toContain("先講規模");
    expect(assistant.turns).toBe(1);
    expect(app.exportMarkdown()).toContain("Tell me about your project");
    await later();
    expect(backend.recoveryDecided).toHaveBeenCalledTimes(1);
    expect((saved(backend.recoverySave) as SavedMeeting).lines).toHaveLength(3);
  });

  it("deletes it on 刪除, with undo", async () => {
    const { app, backend } = await crashed();
    q("#btn-resume-drop").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.recoveryDecided).toHaveBeenCalledTimes(1);
    expect(backend.recoverySave).toHaveBeenLastCalledWith("");
    expect(app.store.isEmpty()).toBe(true);
    q("#banner button").click();
    await later();
    expect(saved(backend.recoverySave)).toEqual(meeting);
  });

  it("without an answer: leaves the file alone, and a new meeting is saved together with the old one", async () => {
    const { app, emit, backend } = await crashed();
    await later();
    expect(backend.recoverySave).not.toHaveBeenCalled();
    emit("transcript", say("新的會議"));
    await later();
    expect((saved(backend.recoverySave) as SavedMeeting).lines.map((l) => l.text)).toEqual(["請介紹你的專案", "我做過訂單系統", "新的會議"]);
    app.clearSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved(backend.recoverySave)).toEqual(meeting); // clearing is about the new one
    expect(backend.recoveryDecided).not.toHaveBeenCalled();
  });

  it("does not replace an answer that is being written", async () => {
    const { app } = await crashed();
    const run = app.run("assist");
    q("#btn-resume").click();
    await vi.advanceTimersByTimeAsync(0);
    await run;
    expect(q("#answer").textContent).toContain("先談專案經驗");
    expect(q("#history-pos").textContent).toBe("2/2");
  });

  it("is offered in compact mode too", async () => {
    const { defaults } = await import("./appHarness");
    await crashed({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), compactMode: true })) });
    expect(document.body.classList.contains("compact")).toBe(true);
    expect(q("#main-view").contains(q("#resume"))).toBe(false);
    expect(q("#resume").hidden).toBe(false);
  });

  it("says so when the file can't be read", async () => {
    await setup({ recoveryLoad: vi.fn(async () => ({ meeting: null, damaged: true })) });
    expect(q("#banner").textContent).toContain("讀不出來");
    const { backend } = await setup({ recoveryLoad: vi.fn(async () => ({ meeting: "{}", damaged: false })) });
    expect(q("#banner").textContent).toContain("讀不出來");
    expect(backend.recoverySave).toHaveBeenCalledWith("");
  });
});

it("never writes before the last run's file has been read", async () => {
  const save = vi.fn(async () => {});
  let answer!: (v: { meeting: null; damaged: false }) => void;
  const r = new Recovery({
    backend: { recoveryLoad: () => new Promise((resolve) => (answer = resolve)), recoverySave: save, recoveryDecided: async () => {} },
    current: () => meeting,
    failed: () => {},
  });
  const loading = r.load();
  r.touch();
  await r.flush();
  await later();
  expect(save).not.toHaveBeenCalled();
  answer({ meeting: null, damaged: false });
  await loading;
  await later();
  expect(save).toHaveBeenCalledTimes(1);
});
