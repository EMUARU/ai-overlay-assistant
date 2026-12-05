import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, parseLayout, resizePair } from "../src/layout";

describe("parseLayout", () => {
  it("falls back to the defaults for missing or broken data", () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout("{oops")).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout('{"answer":{"weight":-3,"visible":"no"}}')).toEqual(DEFAULT_LAYOUT);
  });

  it("keeps valid saved values and clamps weights", () => {
    const l = parseLayout('{"transcript":{"visible":false,"weight":1000},"code":{"collapsed":true}}');
    expect(l.transcript.visible).toBe(false);
    expect(l.transcript.weight).toBe(20);
    expect(l.code.collapsed).toBe(true);
    expect(l.answer).toEqual(DEFAULT_LAYOUT.answer);
  });

  it("never hides every pane", () => {
    const l = parseLayout('{"transcript":{"visible":false},"answer":{"visible":false},"code":{"visible":false}}');
    expect(l.answer.visible).toBe(true);
  });
});

describe("resizePair", () => {
  it("moves height between two panes, keeping their total weight", () => {
    const [a, b] = resizePair([100, 200], [1, 2], 50);
    expect(a + b).toBeCloseTo(3);
    expect(a / (a + b)).toBeCloseTo(150 / 300);
  });

  it("stops at the minimum height", () => {
    const [a] = resizePair([100, 200], [1, 2], -500, 48);
    expect(a / 3).toBeCloseTo(48 / 300);
    const [, b] = resizePair([100, 200], [1, 2], 500, 48);
    expect(b / 3).toBeCloseTo(48 / 300);
  });
});
