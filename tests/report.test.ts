// @vitest-environment jsdom
// Report after the meeting (#18).
import { describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/api";
import { effortFor } from "../src/llm";
import { PRESETS } from "../src/prompt";
import { REPORT_TRANSCRIPT_CHARS, reportInput, reportTask } from "../src/report";
import { TranscriptStore } from "../src/transcript";
import type { PromptPreset } from "../src/types";
import { setup } from "./appHarness";
import { TEST_SETTINGS } from "./settings";

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
const day = new Date(2026, 11, 2, 14, 0);
const both = [
  { speaker: "them" as const, text: "請自我介紹" },
  { speaker: "me" as const, text: "我做了五年後端" },
];

describe("reportTask", () => {
  it.each(Object.keys(PRESETS) as PromptPreset[])("%s: questions, my answers, improvements and a score", (preset) => {
    const task = reportTask(reportInput(both, preset, day));
    expect(task).toContain("# 會後報告 2026-12-02");
    for (const part of ["對方的問題", "我的回答重點", "改進建議", "整體評分：N / 10"]) expect(task).toContain(part);
    expect(task).toContain("AI 回答只是當時給我的建議");
    expect(task).not.toContain("沒有收到我的聲音");
    expect(task).not.toContain("逐字稿少了最前面");
  });

  it("each mode has its own sections", () => {
    const of = (p: PromptPreset) => reportTask(reportInput(both, p, day));
    expect(of("interview")).toContain("感謝信草稿");
    expect(of("coding")).toBe(of("interview"));
    expect(of("sales")).toContain("客戶的需求與顧慮");
    expect(of("sales")).toContain("追蹤信草稿");
    expect(of("meeting")).toContain("待辦事項");
    expect(of("meeting")).not.toContain("感謝信");
  });

  it("without my voice there is nothing to score", () => {
    const task = reportTask(reportInput(both.slice(0, 1), "interview", day));
    expect(task).toContain("沒有收到我的聲音");
    expect(task).toContain("不要評分");
  });

  it("says so exactly when the transcript is cut", () => {
    // Long rows of alternating speakers, so they are not joined.
    const fill = (n: number) => {
      const store = new TranscriptStore();
      for (let i = 0; i < n; i++) {
        store.apply({ speaker: i % 2 ? "me" : "them", text: `${i}`.padEnd(996, "字"), isFinal: true, start: 0, duration: 1 });
      }
      return store;
    };
    for (const n of [150, 199, 200, 201, 260]) {
      const store = fill(n);
      const cut = !store.recentText(REPORT_TRANSCRIPT_CHARS).includes("對方：0字");
      expect(reportInput(store.snapshot(), "meeting", day).truncated, String(n)).toBe(cut);
    }
  });

  it("thinks a bit more than a live answer, never less than the setting", () => {
    expect(effortFor({ llmEffort: "low" }, "assist")).toBe("low");
    expect(effortFor({ llmEffort: "low" }, "report")).toBe("medium");
    expect(effortFor({ llmEffort: "high" }, "report")).toBe("high");
  });
});

describe("報告 button", () => {
  const say = (emit: (e: string, p: unknown) => void, speaker: "them" | "me", text: string) =>
    emit("transcript", { speaker, text, isFinal: true, start: 0, duration: 1 });

  it("is out of the way during the meeting", async () => {
    const { emit } = await setup();
    expect($("#btn-report").hidden).toBe(false);
    emit("listening-starting", null);
    expect($("#btn-report").hidden).toBe(true);
    emit("listening", true);
    expect($("#btn-report").hidden).toBe(true);
    emit("listening", false);
    expect($("#btn-report").hidden).toBe(false);
  });

  it("without a transcript it says why and sends nothing", async () => {
    const { requests } = await setup();
    $("#btn-report").click();
    expect($("#banner").textContent).toContain("還沒有逐字稿，無法產生報告。");
    expect(requests).toHaveLength(0);
  });

  it("sends the whole transcript, no screenshot, and the result can be copied and exported", async () => {
    const overrides: Partial<Backend> = {
      getSettings: vi.fn(async () => ({ ...structuredClone(TEST_SETTINGS), setupCompleted: true, autoAnswer: false, modeOverrides: { interview: { autoAnswer: false } }, transcriptContextChars: 1000 })),
    };
    const md = "# 會後報告 2026-12-02\n**整體評分：7 / 10** 技術題好";
    const { app, backend, emit, requests, copied } = await setup(overrides, [md]);
    say(emit, "them", `第一題${"問".repeat(900)}`);
    say(emit, "me", "我的回答".repeat(150));
    say(emit, "them", "最後一題");
    $("#btn-report").click();
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect(requests).toHaveLength(1);
    const { body } = requests[0];
    const content = body.messages.at(-1).content;
    expect(content).toHaveLength(1); // text only
    expect(content[0].text).toContain("對方：第一題"); // beyond the live limit
    expect(content[0].text).toContain("最後一題");
    expect(content[0].text).toContain("# 會後報告");
    expect(content[0].text).not.toContain("回答長度：");
    expect(body.output_config.effort).toBe("medium");
    expect(backend.captureScreen).not.toHaveBeenCalled();
    expect($("#answer h1").textContent).toBe("會後報告 2026-12-02");
    // Not an answer someone waited for.
    expect(app.latency.summary().total.n).toBe(0);
    $("#btn-copy").click();
    await vi.waitFor(() => expect(copied).toEqual([md]));
    expect(app.exportMarkdown()).toContain("會後報告\n\n# 會後報告 2026-12-02");
  });

  it("can be followed up, but is not sent along with the next meeting's answers", async () => {
    const { emit, requests } = await setup({}, ["# 會後報告\n感謝信草稿"]);
    const idle = () => vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    say(emit, "me", "謝謝");
    $("#btn-report").click();
    await idle();
    const ask = async () => {
      document.querySelector<HTMLInputElement>("#ask input")!.value = "感謝信短一點";
      document.querySelector<HTMLFormElement>("#ask")!.requestSubmit();
      await idle();
    };
    await ask();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1].body.messages.slice(0, -1))).toContain("［會後報告］");
    emit("listening", true);
    await ask();
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2].body.messages)).not.toContain("［會後報告］");
  });

  it("model output in the report cannot run scripts", async () => {
    const { emit } = await setup({}, ['# 會後報告\n<img src=x onerror="alert(1)"><script>alert(1)</script>']);
    say(emit, "me", "謝謝");
    $("#btn-report").click();
    await vi.waitFor(() => expect($("#btn-stop").hidden).toBe(true));
    expect($("#answer").innerHTML).not.toMatch(/onerror|<script/);
  });
});
