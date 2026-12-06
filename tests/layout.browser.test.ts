// @vitest-environment jsdom
// Layout checks that need a real browser (jsdom has no layout): the App
// renders in jsdom, then the DOM and the real stylesheet are measured in
// Chromium. Skipped where Playwright is not installed.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaults, setup } from "./appHarness";

type Chromium = { launch: () => Promise<{ newPage: (o: object) => Promise<Page>; close: () => Promise<void> }> };
type Page = {
  setContent: (html: string) => Promise<void>;
  evaluate: <T>(fn: () => T) => Promise<T>;
};

function chromium(): Chromium | null {
  try {
    return (createRequire(import.meta.url)("playwright") as { chromium: Chromium }).chromium;
  } catch {
    return null;
  }
}
const browser = chromium();

const LONG_CODE = Array.from({ length: 60 }, (_, i) => `    x${i} = ${i}`).join("\n");
const LONG_LINE = "    vector<vector<int>> validArrangement(vector<vector<int>>& pairs, unordered_map<int, vector<int>>& graph) {";
const ANSWER = `### 思路\n**用雜湊表一次掃描。**\n- 先查再存\n\n### 程式碼\n\`\`\`python\ndef f():\n${LONG_LINE}\n${LONG_CODE}\n\`\`\`\n\n### 複雜度\nO(n)\n\n### 測試\n- [] → []\n`;

describe.skipIf(!browser)("coding layout in a real browser (UX §9.2c)", () => {
  async function rendered(): Promise<string> {
    const coding = { getSettings: vi.fn(async () => ({ ...structuredClone(defaults), promptPreset: "coding" as const })) };
    await setup(coding, [ANSWER]);
    document.querySelector<HTMLElement>("#actions [data-mode=assist]")!.click();
    await vi.waitFor(() => expect(document.querySelector("#answer .coding .sec-tests")).not.toBeNull());
    const css = readFileSync(resolve(__dirname, "../src/styles.css"), "utf8");
    return `<!doctype html><html><head><style>${css}</style></head><body>${document.body.innerHTML}</body></html>`;
  }

  it("narrow: the approach line stays at the top of the answer box all the way down, at most a third of it", async () => {
    const html = await rendered();
    const b = await browser!.launch();
    try {
      const page = await b.newPage({ viewport: { width: 440, height: 600 } });
      await page.setContent(html);
      const positions = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>("#answer")!;
        const pin = document.querySelector<HTMLElement>("#answer .pin")!;
        const out: { scroll: number; top: number; height: number; box: number }[] = [];
        for (const at of [0, 300, box.scrollHeight]) {
          box.scrollTop = at;
          const a = box.getBoundingClientRect();
          const p = pin.getBoundingClientRect();
          out.push({ scroll: box.scrollTop, top: p.top - a.top, height: p.height, box: a.height });
        }
        return out;
      });
      expect(positions[2].scroll).toBeGreaterThan(300); // really scrolled to the tests
      for (const p of positions) {
        expect(p.top).toBeGreaterThanOrEqual(-1);
        expect(p.top).toBeLessThan(40);
        expect(p.height).toBeLessThanOrEqual(p.box / 3 + 1);
      }
    } finally {
      await b.close();
    }
  }, 30_000);

  it("wide: code on the right of what to say", async () => {
    const html = await rendered();
    const b = await browser!.launch();
    try {
      const page = await b.newPage({ viewport: { width: 900, height: 600 } });
      await page.setContent(html);
      const r = await page.evaluate(() => {
        const x = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
        const pre = document.querySelector<HTMLElement>("#answer .sec-code pre")!;
        const left = [...document.querySelectorAll<HTMLElement>("#answer .coding > .sec:not(.sec-code)")].map((e) => e.getBoundingClientRect());
        const gaps = left.slice(1).map((r, i) => r.top - left[i].bottom);
        return { pin: x("#answer .pin").left, tests: x("#answer .sec-tests").left, code: x("#answer .sec-code").left, codeTop: x("#answer .sec-code").top, pinTop: x("#answer .pin").top, gaps, preOverflow: pre.scrollWidth - pre.clientWidth };
      });
      expect(r.code).toBeGreaterThan(r.pin + 200);
      expect(r.tests).toBe(r.pin);
      expect(Math.abs(r.codeTop - r.pinTop)).toBeLessThan(5);
      // 思路, 複雜度, 測試 stack tightly even though the code is much taller (user report: big gaps).
      expect(r.gaps.length).toBeGreaterThanOrEqual(2);
      for (const g of r.gaps) expect(g).toBeLessThan(20);
      // Long code lines wrap instead of being cut off.
      expect(r.preOverflow).toBeLessThanOrEqual(0);
    } finally {
      await b.close();
    }
  }, 30_000);
});
