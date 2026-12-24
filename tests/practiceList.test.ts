// @vitest-environment jsdom
// From a report to the next mock interview (#79).
import { describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/api";
import { MAX_WEAK, PracticeList, type WeakQuestion } from "../src/practiceList";
import { reportInput, reportTask } from "../src/report";
import { setup } from "./appHarness";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const q = (question: string, preset: WeakQuestion["preset"] = "interview", reason = "r"): WeakQuestion => ({ question, reason, preset });

function disk(initial: string | null = null) {
  const file = { text: initial };
  const backend = {
    practiceLoad: vi.fn(async () => file.text),
    practiceSave: vi.fn(async (content: string) => void (file.text = content || null)),
  };
  return { file, backend };
}

describe("practice list", () => {
  it("keeps the newest first, one per question and mode, up to the limit", async () => {
    const { file, backend } = disk();
    const list = new PracticeList(backend, () => {});
    await list.add([]);
    await list.clear();
    expect(backend.practiceSave).not.toHaveBeenCalled(); // nothing changed
    await list.add([q("Why us?", "interview", "old"), q("B", "sales")]);
    await list.add([q("why US", "interview", "new")]);
    expect(await list.of("interview")).toEqual([q("why US", "interview", "new")]);
    expect((await list.all()).map((w) => w.question)).toEqual(["why US", "B"]);
    // Another run of the app reads the same.
    expect(await new PracticeList(backend, () => {}).all()).toEqual(await list.all());
    await list.add(Array.from({ length: MAX_WEAK + 5 }, (_, i) => q(`q${i}`)));
    expect(await list.all()).toHaveLength(MAX_WEAK);
    await list.clear();
    expect(file.text).toBeNull();
  });

  it("changes that overlap do not lose each other", async () => {
    const { file, backend } = disk(JSON.stringify([q("a"), q("b")]));
    const list = new PracticeList(backend, () => {});
    await Promise.all([list.remove("a"), list.add([q("c")]), list.remove("b?")]);
    expect(JSON.parse(file.text!)).toEqual([q("c")]);
  });

  it.each([["not json"], ["{}"], ['[null, 1, {"question": "x"}, {"question": "x", "reason": "", "preset": "gone"}]']])(
    "ignores what it does not understand: %s",
    async (text) => {
      expect(await new PracticeList(disk(text).backend, () => {}).all()).toEqual([]);
    },
  );

  it("a disk that fails is told, and does not stop anything", async () => {
    const failed = vi.fn();
    const list = new PracticeList(
      { practiceLoad: async () => null, practiceSave: () => Promise.reject("沒有空間") },
      failed,
    );
    await list.add([q("a")]);
    expect(failed).toHaveBeenCalledWith("沒有空間");
    expect(await list.all()).toHaveLength(1);
  });
});

describe("a file that cannot be read right now", () => {
  it("is not overwritten, and is read the next time", async () => {
    const { file, backend } = disk(JSON.stringify([q("old")]));
    backend.practiceLoad.mockRejectedValueOnce("busy").mockRejectedValueOnce("busy");
    const failed = vi.fn();
    const list = new PracticeList(backend, failed);
    expect(await list.all()).toEqual([]);
    await list.add([q("lost")]);
    expect(failed).toHaveBeenCalledWith("busy");
    expect(backend.practiceSave).not.toHaveBeenCalled();
    await list.add([q("new")]);
    expect(JSON.parse(file.text!)).toEqual([q("new"), q("old")]);
  });
});

describe("from the report to the practice", () => {
  const REPORT = "# 會後報告\n## 問題與回答\n### 1. 為什麼離職？\n- **我的回答重點**：…\n- **下次先練**：沒有說原因。\n### 2. 介紹專案\n- **我的回答重點**：…\n";

  it("the report marks them, and the task asks for it only with the microphone on", () => {
    const lines = [{ speaker: "me" as const, text: "a" }];
    expect(reportTask(reportInput(lines, "interview", new Date()))).toContain("- **下次先練**：只有答得不好");
    expect(reportTask(reportInput([{ speaker: "them", text: "a" }], "interview", new Date()))).toContain("和「下次先練」。");
  });

  async function report(overrides: Partial<Backend>, text = REPORT) {
    const page = await setup(overrides, [text]);
    page.emit("transcript", { speaker: "me", text: "嗯", isFinal: true, start: 0, duration: 1 });
    $("#btn-report").click();
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    return page;
  }

  it("keeps them, asks them first, and Settings can forget them", async () => {
    const { file, backend } = disk();
    const { app } = await report(backend);
    await vi.waitFor(() => expect(JSON.parse(file.text!)).toEqual([q("為什麼離職？", "interview", "沒有說原因。")]));
    await app.openSettings();
    await vi.waitFor(() => expect($("#practice").hidden).toBe(false));
    expect($("#practice-count").textContent).toContain("1 題");
    $("#btn-mock").click();
    await vi.waitFor(() => expect($("#mock-question").textContent).toBe("為什麼離職？"));
    await app.mock.close();
    await app.openSettings();
    $("#practice-clear").click();
    await vi.waitFor(() => expect($("#practice").hidden).toBe(true));
    expect(file.text).toBeNull();
  });

  it("nothing is kept when every question went well", async () => {
    const { backend } = disk();
    await report(backend, REPORT.replace(/- \*\*下次先練.*\n/, ""));
    expect(backend.practiceSave).not.toHaveBeenCalled();
  });
});
