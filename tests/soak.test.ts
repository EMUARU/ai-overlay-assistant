import { describe, expect, it, vi } from "vitest";
import { growth, listen, problems, summary, treeMb, type Progress, type Sample } from "../scripts/soak";

const run = (mb: (i: number) => number, n = 120): Sample[] => Array.from({ length: n }, (_, i) => ({ minute: i + 1, mb: mb(i), lines: i * 8 }));
const good: Progress = { lines: 900, secondsSinceLine: 4, longestGap: 20, secondsSincePageSaved: 3, starts: 1, errors: [] };

describe("long-run test", () => {
  it("passes when memory settles after the start, also with spikes", () => {
    const s = run((i) => 500 + Math.min(i, 20) * 10 + (i % 17 === 0 ? 300 : 0));
    expect(problems(s, good, false)).toEqual([]);
    expect(summary(s, good, [])).toContain("長時間測試：通過");
  });

  it("fails on a slow leak", () => {
    const s = run((i) => 600 + i); // 1 MB a minute
    expect(growth(s)).toEqual({ early: 644.5, late: 704.5 });
    expect(problems(run((i) => 600 + i * 1.2), good, false)[0]).toContain("記憶體持續上升");
  });

  it("fails when recognition or the page stops, the app restarts it, or the app ends", () => {
    const s = run(() => 600);
    expect(problems(s, { ...good, longestGap: 400 }, false)[0]).toContain("400 秒");
    expect(problems(s, { ...good, starts: 2 }, false)[0]).toContain("2 次");
    expect(problems(s, { ...good, secondsSincePageSaved: null }, false)[0]).toContain("畫面");
    expect(problems(s, { ...good, lines: 0 }, false)).toContain("沒有任何逐字稿");
    expect(problems(s, good, true)).toEqual(["程式中途結束"]);
    expect(problems([], good, true)).toHaveLength(2);
    expect(summary([], good, ["x"])).toContain("沒通過");
  });

  it("the chart has the last value and at most 25 points", () => {
    const line = /line \[(.*)\]/.exec(summary(run((i) => i), good, []))![1].split(", ");
    expect(line.length).toBeLessThanOrEqual(25);
    expect(line.at(-1)).toBe("119");
  });

  // A stand-in for the app: writes one report, then does `rest`.
  const app = (rest: string) => [
    process.execPath,
    "-e",
    `require("fs").writeFileSync(process.env.OVERLAY_SOAK_REPORT, JSON.stringify({ lines: 7, audio: process.env.OVERLAY_SOAK_AUDIO })); ${rest}`,
  ];

  it("measures the app until the time is up, then ends it", async () => {
    const pids: number[] = [];
    const memory = (pid: number) => pids.push(pid);
    const run = await listen(app("setInterval(() => {}, 1000)"), "clips", 2 / 60, memory);
    expect(run.crashed).toBe(false);
    expect(run.samples.length).toBeGreaterThan(8);
    expect(run.samples.at(-1)!.lines).toBe(7);
    expect(run.progress).toMatchObject({ audio: "clips" });
    await vi.waitFor(() => expect(() => process.kill(pids[0], 0)).toThrow()); // gone
  });

  it("notices when the app ends early or does not start", async () => {
    expect((await listen(app("process.exit(0)"), "clips", 1, () => 1)).crashed).toBe(true);
    expect((await listen(["/no/such/app"], "clips", 1, () => 1)).crashed).toBe(true);
  });

  it("adds up the app and what it started, not other programs", () => {
    const mb = 1024 * 1024;
    const p = (ProcessId: number, ParentProcessId: number, n: number, Started: number | null = 100) => ({ ProcessId, ParentProcessId, PrivatePageCount: n * mb, Started });
    expect(treeMb([p(12, 11, 4), p(11, 10, 2), p(10, 1, 1), p(1, 0, 100), p(99, 1, 100)], 10)).toBe(7);
    // 20 is older than 11: its parent ended and had the same number.
    expect(treeMb([p(10, 1, 1), p(11, 10, 2, 101), p(20, 11, 100, 50), p(21, 20, 100, 51), p(12, 11, 4, null)], 10)).toBe(7);
  });
});
