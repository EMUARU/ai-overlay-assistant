import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, PRESETS, nudgePair, parseLayout, parsePresetState, resizePair, topShare } from "../src/layout";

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

describe("presets", () => {
  it("parses the saved preset state and falls back safely", () => {
    expect(parsePresetState(null)).toEqual({ preset: "interview", adjusted: false, custom: null });
    expect(parsePresetState("{bad")).toEqual({ preset: "interview", adjusted: false, custom: null });
    // "My layout" without a saved layout is not selectable.
    expect(parsePresetState('{"preset":"custom"}').preset).toBe("interview");
    const p = parsePresetState(JSON.stringify({ preset: "custom", adjusted: false, custom: PRESETS.technical }));
    expect(p.preset).toBe("custom");
    expect(p.custom).toEqual(PRESETS.technical);
  });

  it("every preset keeps at least one pane visible", () => {
    for (const l of Object.values(PRESETS)) expect(Object.values(l).some((p) => p.visible)).toBe(true);
  });

  it("nudges the splitter by a share of the pair and reports the top share", () => {
    const w = nudgePair([1, 1], [100, 100], 0.05);
    expect(topShare(w)).toBe(55);
    expect(topShare(nudgePair(w, [110, 90], -0.01))).toBe(54);
    expect(topShare([1, 3])).toBe(25);
  });
});
