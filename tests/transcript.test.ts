import { describe, expect, it } from "vitest";
import { joinText, TranscriptStore } from "../src/transcript";

const p = (speaker: "them" | "me", text: string, isFinal: boolean) => ({ speaker, text, isFinal, start: 0, duration: 0 });

describe("TranscriptStore", () => {
  it("replaces the interim line with the final text", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "你好", false));
    s.apply(p("them", "你好請問", false));
    expect(s.all()).toHaveLength(1);
    expect(s.all()[0]).toMatchObject({ text: "你好請問", isFinal: false });
    s.apply(p("them", "你好，請問你的經歷？", true));
    expect(s.all()).toEqual([expect.objectContaining({ text: "你好，請問你的經歷？", isFinal: true })]);
  });

  it("an empty final removes a stale interim", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "嗯", false));
    s.apply(p("them", "", true));
    expect(s.isEmpty()).toBe(true);
  });

  it("keeps speakers apart and interims last", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "第一題", true));
    s.apply(p("me", "我想", false));
    s.apply(p("them", "請說明", true));
    expect(s.all().map((l) => [l.speaker, l.text, l.isFinal])).toEqual([
      ["them", "第一題請說明", true],
      ["me", "我想", false],
    ]);
  });

  it("merges consecutive finals of one speaker", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "Tell me", true));
    s.apply(p("them", "about yourself", true));
    expect(s.all()).toHaveLength(1);
    expect(s.all()[0].text).toBe("Tell me about yourself");
  });

  it("recentText keeps the newest lines within the limit", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "a".repeat(30), true));
    s.apply(p("me", "b".repeat(30), true));
    s.apply(p("them", "c".repeat(30), true));
    const text = s.recentText(70);
    expect(text).toBe(`我：${"b".repeat(30)}\n對方：${"c".repeat(30)}`);
    expect(s.recentText(10_000).split("\n")).toHaveLength(3);
  });

  it("recentText truncates a single huge line from the front", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "x".repeat(500) + "END", true));
    const t = s.recentText(50);
    expect(t.length).toBe(50);
    expect(t.endsWith("END")).toBe(true);
  });

  it("marks interim text in the prompt", () => {
    const s = new TranscriptStore();
    s.apply(p("them", "還在說", false));
    expect(s.recentText(100)).toBe("對方：還在說…");
  });

  it("clear empties everything", () => {
    const s = new TranscriptStore();
    s.apply(p("me", "hi", true));
    s.clear();
    expect(s.isEmpty()).toBe(true);
    expect(s.recentText(100)).toBe("");
  });
});

describe("joinText", () => {
  it("joins CJK without spaces and Latin with one", () => {
    expect(joinText("你好", "世界")).toBe("你好世界");
    expect(joinText("hello", "world")).toBe("hello world");
    expect(joinText("用", "Rust")).toBe("用Rust");
  });
});
