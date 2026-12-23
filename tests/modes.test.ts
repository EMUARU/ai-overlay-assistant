import { describe, expect, it } from "vitest";
import { modeDefaults, modeState, overridePatch, switchModePatch } from "../src/modes";
import { TEST_SETTINGS } from "./settings";

describe("modes (UX §9.3)", () => {
  it("defaults follow the mode table", () => {
    expect(modeDefaults("meeting")).toEqual({ answerLength: "standard", bilingual: false, autoAnswer: false, attachScreen: true, transcriptExpanded: true });
    for (const p of ["interview", "coding", "sales", "custom"] as const) {
      expect(modeDefaults(p)).toEqual({ answerLength: "standard", bilingual: p === "interview", autoAnswer: true, attachScreen: true, transcriptExpanded: false });
    }
  });

  it("a change is kept for its mode only, and switching applies the other mode's values", () => {
    let s = { ...TEST_SETTINGS };
    s = { ...s, ...overridePatch(s, { autoAnswer: false }) };
    expect(s.autoAnswer).toBe(false);
    expect(s.modeOverrides).toEqual({ interview: { autoAnswer: false } });
    s = { ...s, ...switchModePatch(s, "coding") };
    expect(s.autoAnswer).toBe(true);
    expect(modeState(s).attachScreen).toBe(true);
    s = { ...s, ...overridePatch(s, { attachScreen: false }) };
    s = { ...s, ...switchModePatch(s, "interview") };
    expect(s.autoAnswer).toBe(false);
    expect(modeState(s).attachScreen).toBe(true);
    expect(modeState(s, "coding").attachScreen).toBe(false);
  });
});
