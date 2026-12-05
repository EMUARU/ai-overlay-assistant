import { describe, expect, it } from "vitest";
import { levelToPct, sensitivityToMinRms, tuningPatch } from "../src/tuning";

describe("tuning", () => {
  // Same values as overlay-core/src/tuning.rs (sensitivity_maps_to_a_falling_threshold).
  it("maps sensitivity like the Rust side", () => {
    expect(sensitivityToMinRms(1)).toBeCloseTo(0.03, 6);
    expect(sensitivityToMinRms(5)).toBeCloseTo(0.0072, 4);
    expect(sensitivityToMinRms(0)).toBe(sensitivityToMinRms(1));
    expect(sensitivityToMinRms(99)).toBe(sensitivityToMinRms(10));
    for (let s = 1; s < 10; s++) expect(sensitivityToMinRms(s + 1)).toBeLessThan(sensitivityToMinRms(s));
  });

  it("puts levels on a -60..0 dBFS scale", () => {
    expect(levelToPct(1)).toBe(100);
    expect(levelToPct(0.001)).toBeCloseTo(0, 5);
    expect(levelToPct(0)).toBe(0);
    expect(levelToPct(0.0316)).toBeCloseTo(50, 0);
  });

  it("patches the right speaker", () => {
    expect(tuningPatch("me", 2, 7)).toEqual({ micGain: 2, micSensitivity: 7 });
    expect(tuningPatch("them", 0.5, 3)).toEqual({ systemGain: 0.5, systemSensitivity: 3 });
  });
});
