import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BADGE, badge, readMinimum, table, tooLow, totals } from "../scripts/coverage";

const minimum = { lines: 95, functions: 90 };

describe("coverage minimum", () => {
  it("reads both report formats", () => {
    const m = { total: 200, covered: 190, skipped: 0, pct: 95 };
    const web = totals("frontend", { total: { lines: m, statements: m, branches: m, functions: m } });
    expect(web.lines).toEqual({ percent: 95, covered: 190, total: 200 });
    const r = { count: 200, covered: 150, percent: 75 };
    expect(totals("rust", { data: [{ totals: { lines: r, regions: r, functions: r } }] }).regions.percent).toBe(75);
  });

  it("names what is too low, and only that", () => {
    const found = { lines: { percent: 94.99, covered: 9499, total: 10000 }, functions: { percent: 90, covered: 9, total: 10 } };
    expect(tooLow(found, minimum)).toEqual(["lines: 94.99% is below 95%"]);
    expect(tooLow({}, minimum)).toHaveLength(2);
    // Nothing measured is not a pass.
    expect(tooLow({ ...found, lines: { percent: NaN, covered: 0, total: 0 } }, minimum)).toHaveLength(1);
    expect(table("T", found, minimum)).toContain("| functions | 90.0% | 90% | 9 / 10 |");
  });

  it("the README badge shows the minimum that CI enforces", () => {
    // Out of date? Run: node scripts/coverage.ts badge
    expect(readFileSync(BADGE, "utf8").replace(/\r\n/g, "\n")).toBe(badge(readMinimum()));
  });
});
