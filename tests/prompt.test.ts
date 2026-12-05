import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildUserContent, historyText } from "../src/prompt";

describe("buildSystemPrompt", () => {
  it("uses the answer language and omits empty background", () => {
    const s = buildSystemPrompt({ answerLanguage: "繁體中文", userContext: "  " });
    expect(s).toContain("一律用繁體中文回答");
    expect(s).not.toContain("<user_background>");
  });

  it("includes the user's background", () => {
    const s = buildSystemPrompt({ answerLanguage: "English", userContext: "五年 Rust 後端經驗" });
    expect(s).toContain("<user_background>\n五年 Rust 後端經驗\n</user_background>");
  });

  it("is deterministic (cacheable)", () => {
    const a = buildSystemPrompt({ answerLanguage: "繁體中文", userContext: "x" });
    const b = buildSystemPrompt({ answerLanguage: "繁體中文", userContext: "x" });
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
    expect(text).toContain("現在可以直接說出口的回答");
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
    expect(historyText({ mode: "assist", transcript: "very long", screenshot: shot })).toBe("［建議回答］（附截圖）");
    expect(historyText({ mode: "ask", question: "為什麼？", transcript: "x" })).toBe("［提問］為什麼？");
  });
});
