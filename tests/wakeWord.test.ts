// @vitest-environment jsdom
// Asking for an answer by voice (#26).
import { describe, expect, it, vi } from "vitest";
import type { TranscriptPayload } from "../src/types";
import { WakeWord } from "../src/wakeWord";
import { defaults, setup } from "./appHarness";

const say = (text: string, speaker: "me" | "them" = "me", isFinal = true): TranscriptPayload => ({ speaker, text, isFinal, start: 0, duration: 0 });

describe("WakeWord", () => {
  it.each([
    ["小幫手", "小幫手", "", true],
    ["小幫手", "小幫手，這題怎麼答？", "這題怎麼答？", true],
    ["小幫手", "我想一下，小 幫手。", "我想一下", true],
    ["小幫手", "我的小幫忙", "我的小幫忙", false],
    ["小幫手", "小幫手 這題怎麼答", "這題怎麼答", true],
    // Part of what the user says: no call, and nothing is taken out.
    ["小幫手", "小幫手機的價格", "小幫手機的價格", false],
    ["小幫手", "我當過小幫手", "我當過小幫手", false],
    ["小幫手", "我 當 過 小 幫 手", "我 當 過 小 幫 手", false],
    ["產品助理", "我之前是產品助理。", "我之前是產品助理。", false],
    ["Nova", "I worked on the Nova project", "I worked on the Nova project", false],
    ["小幫手", "我當過小幫手。小幫手，這題怎麼答？", "我當過小幫手。 這題怎麼答？", true],
    ["Hey Nova", "Hey Nova what now", "what now", true],
    ["Hey Nova", "hey, nova! What now?", "What now?", true],
    ["nova", "innovation matters", "innovation matters", false],
    ["c++ 助手", "C++助手", "", true],
    ["", "小幫手", "小幫手", false],
  ])("word %j in %j leaves %j", (word, text, rest, called) => {
    const w = new WakeWord();
    w.setWord(word);
    expect(w.hear(say(text))).toEqual({ payload: say(rest), called });
  });

  it("only the user's own finished speech calls, once within three seconds", () => {
    let now = 0;
    const w = new WakeWord(() => now);
    w.setWord("小幫手");
    expect(w.hear(say("小幫手", "them"))).toEqual({ payload: say("小幫手", "them"), called: false });
    // Hidden while it is still changing, but not a call yet.
    expect(w.hear(say("小幫手", "me", false))).toEqual({ payload: say("", "me", false), called: false });
    expect(w.hear(say("小幫手")).called).toBe(true);
    now = 2999;
    expect(w.hear(say("小幫手")).called).toBe(false);
    now = 3000;
    expect(w.hear(say("小幫手")).called).toBe(true);
  });
});

describe("in the app", () => {
  async function open(patch = {}) {
    const t = await setup({ getSettings: vi.fn(async () => ({ ...structuredClone(defaults), autoAnswer: false, wakeWord: "小幫手", ...patch })) });
    t.emit("listening", true);
    return t;
  }

  it("answers, and the word is neither in the transcript nor in the request", async () => {
    const t = await open();
    t.emit("transcript", say("介紹一下你的專案", "them"));
    t.emit("transcript", say("好的，小幫手"));
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    const body = JSON.stringify(t.requests[0].body);
    expect(body).toContain("介紹一下你的專案");
    expect(body).not.toContain("小幫手");
    expect(document.querySelector("#transcript")!.textContent).not.toContain("小幫手");
  });

  it("off by default", async () => {
    expect(defaults.wakeWord).toBe("");
    const t = await open({ wakeWord: "" });
    t.emit("transcript", say("小幫手"));
    await new Promise((r) => setTimeout(r, 10));
    expect(t.requests).toHaveLength(0);
  });

  it("saved from Settings and used right away", async () => {
    const t = await open({ wakeWord: "" });
    await t.app.openSettings();
    const form = document.querySelector<HTMLFormElement>("#settings-form")!;
    (form.elements.namedItem("wakeWord") as HTMLInputElement).value = " 嘿助理 ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(t.app.settings.wakeWord).toBe("嘿助理"));
    t.emit("transcript", say("嘿，助理"));
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
  });
});
