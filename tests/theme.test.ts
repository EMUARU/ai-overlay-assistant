// @vitest-environment jsdom
// Themes (#25): every text colour is readable on what is behind it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaults, setup } from "./appHarness";

const css = readFileSync(resolve(__dirname, "../src/styles.css"), "utf8");
type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start, selector).toBeGreaterThan(-1);
  const vars: Record<string, string> = {};
  for (const m of css.slice(start, css.indexOf("}", start)).matchAll(/--([\w-]+):\s*([^;]+);/g)) vars[m[1]] = m[2];
  return vars;
}
const dark = block(':root, :root[data-theme="dark"]');
const themes = {
  dark,
  light: { ...dark, ...block(':root[data-theme="light"]') },
  contrast: { ...dark, ...block(':root[data-theme="contrast"]') },
};

const triplet = (v: string) => v.split(" ").map(Number) as Rgb;
const over = (c: Rgb, alpha: number, back: Rgb) => c.map((x, i) => x * alpha + back[i] * (1 - alpha)) as Rgb;

/** A text colour as painted on `back`. */
function painted(t: Record<string, string>, name: string, back: Rgb): Rgb {
  const v = name === "accent" ? t["accent-rgb"] : t[name];
  if (/^\d/.test(v)) return triplet(v);
  if (v.startsWith("#")) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as Rgb;
  const [r, g, b, a] = v.match(/[\d.]+/g)!.map(Number);
  return over([r, g, b], a, back);
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(Object.entries(themes))("theme %s", (name, t) => {
  // The worst thing behind the window is the opposite of the theme.
  const behind = name === "light" ? BLACK : WHITE;
  const alpha = name === "contrast" ? 1 : defaults.opacity;
  const surfaces: [string, Rgb][] = [
    ["texts (transcript, answer)", over(triplet(t.pane), 0.98, behind)],
    ["window at the default opacity", over(triplet(t.panel), alpha, behind)],
    ["popup", triplet(t.popup)],
  ];
  it.each(surfaces)("%s: every text colour has at least 4.5:1", (_, back) => {
    for (const c of ["fg", "strong", "muted", "accent", "them", "me", "danger", "warn"]) {
      expect(contrast(painted(t, c, back), back), c).toBeGreaterThanOrEqual(name === "contrast" ? 7 : 4.5);
    }
  });

  // Fixed tints in the rules themselves: text on them needs 4.5:1, icons 3:1.
  it.each([
    [".banner.error", 4.5],
    [".markdown pre .diff-del", 4.5],
    [".markdown pre .diff-add", 4.5],
    ["button.icon.active", 3],
    ["button.icon.on", 3],
    ["button.win.close:hover", 3],
  ])("readable on the tint of %s", (rule, least) => {
    const at = css.lastIndexOf(`${rule} {`); // the last one wins
    const tint = /background: (rgba\([^)]*\))/.exec(css.slice(at, css.indexOf("}", at)))![1];
    const base = rule.includes(" pre ") ? over(triplet(t.pane), 0.98, behind) : over(triplet(t.panel), alpha, behind);
    const back = painted({ tint }, "tint", rule.includes(" pre ") ? painted({ code: t["code-bg"] }, "code", base) : base);
    expect(contrast(painted(t, "fg", back), back)).toBeGreaterThanOrEqual(least);
  });

  it("the status light has at least 3:1", () => {
    for (const c of ["ok", "busy", "danger", "muted"]) {
      const back = over(triplet(t.panel), 0.98, behind);
      expect(contrast(painted(t, c, back), back), c).toBeGreaterThanOrEqual(3);
    }
  });
});

it("no colour outside the theme blocks except tints that work on all of them", () => {
  const rest = css.slice(css.indexOf("html, body {"));
  expect(rest.match(/#[0-9a-f]{3,8}\b(?=[;,\s])/gi)?.filter((c) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) ?? []).toEqual([]);
  expect(rest).not.toMatch(/rgba\(255, 255, 255/);
});

it("switching applies and saves at once", async () => {
  const t = await setup({ getSettings: vi.fn(async () => structuredClone(defaults)) });
  expect(document.documentElement.dataset.theme).toBe("dark");
  await t.app.openSettings();
  const select = document.querySelector<HTMLSelectElement>('[name="theme"]')!;
  select.value = "light";
  select.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
  expect(t.backend.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
});
