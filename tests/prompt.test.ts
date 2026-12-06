import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildUserContent, historyText, PRESETS } from "../src/prompt";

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
    expect(coding).toContain("**參考程式碼**");
    expect(coding).toContain("**測試**");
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
    expect(historyText({ mode: "assist", transcript: "very long", screenshot: shot })).toBe("［建議回答］（附截圖）");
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
