import { describe, expect, it } from "vitest";
import { addedLines, decideLayout, parseHeading, splitSections } from "../src/codingLayout";

describe("parseHeading", () => {
  it("accepts the prompt's headings, bold variants and English", () => {
    expect(parseHeading("### 思路")?.key).toBe("approach");
    expect(parseHeading("## **程式碼**")?.key).toBe("code");
    expect(parseHeading("**複雜度**：")?.key).toBe("complexity");
    expect(parseHeading("**思路**：用雜湊表")).toEqual({ key: "approach", title: "思路", rest: "用雜湊表" });
    expect(parseHeading("### Tests")?.key).toBe("tests");
    expect(parseHeading("### 改成（取代第 4–5 行）")).toEqual({ key: "fix", title: "改成（取代第 4–5 行）", rest: "" });
  });

  it("rejects other lines", () => {
    expect(parseHeading("**用雜湊表一次掃描。**")).toBeNull();
    expect(parseHeading("### 需求與規模")).toBeNull();
    expect(parseHeading("思路")).toBeNull();
    expect(parseHeading("- 測試")).toBeNull();
  });
});

describe("decideLayout", () => {
  it("waits for a complete first line while streaming", () => {
    expect(decideLayout("", false)).toBeNull();
    expect(decideLayout("### 思", false)).toBeNull();
    expect(decideLayout("### 思路\n", false)).toBe("sections");
    expect(decideLayout("**結論**\n### 思路\n", false)).toBe("markdown");
    expect(decideLayout("### 思路", true)).toBe("sections");
    expect(decideLayout("短答", true)).toBe("markdown");
  });
});

describe("splitSections", () => {
  it("splits at headings outside code fences", () => {
    const s = splitSections("### 思路\n**一句**\n- a\n\n### 程式碼\n```py\n### 思路\nx = 1\n```\n### 複雜度\nO(n)\n");
    expect(s.map((x) => x.key)).toEqual(["approach", "code", "complexity"]);
    expect(s[0].body).toBe("**一句**\n- a");
    expect(s[1].body).toContain("### 思路\nx = 1");
  });
});

describe("addedLines", () => {
  it("keeps only + lines, without the marker", () => {
    expect(addedLines("--- a\n+++ b\n-old\n+new 1\n same\n+new 2")).toBe("new 1\nnew 2");
  });
});
