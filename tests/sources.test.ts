// @vitest-environment jsdom
// Passages an answer used, listed below it (#53).
import { describe, expect, it, vi } from "vitest";
import { cited, reportSources, sourceLabel, splitSources } from "../src/sources";
import type { Snippet } from "../src/types";
import { defaults, setup } from "./appHarness";

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const passages: Snippet[] = [
  { name: "專案筆記.md", heading: "專案 › 結帳", passage: 2, text: "p95 從 800 降到 210 毫秒" },
  { name: "題庫.txt", heading: "", passage: 1, text: "<b>為什麼離職</b>" },
];

describe("splitSources", () => {
  it.each([
    ["答案\n[資料: 1, 2]", "答案", [1, 2]],
    ["答案\n\n［資料：2］\n", "答案", [2]],
    ["答案\n[資料: 1、2]  ", "答案", [1, 2]],
    ["答案\n[資料: ]", "答案", []],
    ["答案\n[資料: 1-3]", "答案", [1, 2, 3]],
    ["答案\n[資料：第 1 段、第 3 段]", "答案", [1, 3]],
    ["答案\n[資料：第 2 段至第 4 段]", "答案", [2, 3, 4]],
    ["答案\n[資料: 1-99999999]", "答案", [1, 99999999]],
    ["沒有用到", "沒有用到", []],
    ["答案\n[資料: 用在哪裡看不出來]", "答案\n[資料: 用在哪裡看不出來]", []],
    ["陣列 a[1] 在中間 [資料: 1] 不算", "陣列 a[1] 在中間 [資料: 1] 不算", []],
    ["```js\nconst a = [\n  1\n]\n```", "```js\nconst a = [\n  1\n]\n```", []],
  ])("%j", (raw, text, ids) => {
    expect(splitSources(raw)).toEqual({ text, ids });
  });

  it("never shows a part of the line while it arrives", () => {
    const full = "答案 210 毫秒\n[資料: 1, 2]";
    for (let i = "答案 210 毫秒".length; i <= full.length; i++) {
      expect(splitSources(full.slice(0, i)).text.trimEnd()).toBe("答案 210 毫秒");
    }
  });

  it("maps numbers to passages; made-up numbers are ignored", () => {
    expect(cited([2, 1, 2, 7, 0], passages)).toEqual([passages[1], passages[0]]);
    expect(sourceLabel(passages[0])).toBe("專案筆記.md › 專案 › 結帳（第 2 段）");
    expect(sourceLabel(passages[1])).toBe("題庫.txt（第 1 段）");
  });

  it("report section: each file once, names without Markdown", () => {
    expect(reportSources([])).toBe("");
    const s = reportSources([passages[0], { ...passages[0], passage: 1 }, passages[0], { ...passages[1], name: "a_[x](y).md" }]);
    expect(s).toContain("- 專案筆記.md：第 1、2 段");
    expect(s).toContain("- a\\_\\[x\\](y).md：第 1 段");
  });
});

describe("the list below an answer", () => {
  async function ask(showSources: boolean, chunks: string[]) {
    const t = await setup(
      { getSettings: vi.fn(async () => ({ ...structuredClone(defaults), showSources })), knowledgeSearch: vi.fn(async () => passages) },
      chunks,
    );
    ($("#prompt") as HTMLInputElement).value = "結帳怎麼優化";
    $("#ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    return t;
  }
  const request = (t: { requests: { body: any }[] }) => t.requests[0].body.messages.at(-1).content.at(-1).text as string;

  it("off by default: not asked for, nothing shown", async () => {
    const t = await ask(false, ["**210 毫秒**"]);
    expect(defaults.showSources).toBe(false);
    expect(request(t)).toContain("<knowledge>");
    expect(request(t)).not.toContain("[資料:");
    expect($("#sources").hidden).toBe(true);
  });

  it("on: shows only what was used; a click shows the passage as plain text", async () => {
    const t = await ask(true, ["**210 毫秒**\n[資", "料: 2]"]);
    expect(request(t)).toContain("[資料: 編號]");
    expect($("#answer").textContent!.trim()).toBe("210 毫秒");
    const buttons = [...document.querySelectorAll<HTMLElement>("#sources button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["題庫.txt（第 1 段）"]);
    expect($(".source-text").hidden).toBe(true);
    buttons[0].click();
    expect($(".source-text").hidden).toBe(false);
    expect($(".source-text").textContent).toBe("<b>為什麼離職</b>");
    buttons[0].click();
    expect($(".source-text").hidden).toBe(true);
    // The line is not copied, exported or remembered.
    expect(t.app.exportMarkdown()).not.toContain("[資料");
    expect(t.app.assistant.snapshot()[0].answer).toBe("**210 毫秒**");
    t.app.clearSession();
    expect($("#sources").hidden).toBe(true);
  });

  it("on, but nothing used: no list", async () => {
    await ask(true, ["**我會先量測**"]);
    expect($("#sources").hidden).toBe(true);
  });

  it("goes with its answer when browsing and when rewriting", async () => {
    const t = await ask(true, ["**210 毫秒**\n[資料: 1]"]);
    (t.backend.knowledgeSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await t.app.run("summary");
    expect($("#sources").hidden).toBe(true);
    t.app.showHistory(-1);
    expect($("#sources").textContent).toContain("專案筆記.md");
    await t.app.rewrite("shorter");
    expect($("#sources").textContent).toContain("專案筆記.md");
    // The passages go along, so a longer version can keep their numbers.
    expect(t.requests.at(-1)!.body.messages.at(-1).content.at(-1).text).toContain('<passage id="2"');
  });

  it("the report lists the files used in this meeting, with the list on or off", async () => {
    const t = await ask(false, ["答案"]);
    t.emit("transcript", { speaker: "me", text: "好的", isFinal: true, start: 0, duration: 1 });
    await t.app.createReport();
    expect($("#answer").textContent).toContain("這場給 AI 參考過的資料");
    expect($("#answer").textContent).toContain("題庫.txt：第 1 段");
  });
});
