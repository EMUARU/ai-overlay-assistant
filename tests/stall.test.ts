import { describe, expect, it } from "vitest";
import { QUIET_MS, STALL_SOUND_LOCAL_MS, STALL_SOUND_MS, StallWatch } from "../src/stall";
import type { Speaker, SttEngine } from "../src/types";

function watch(engine: SttEngine = "deepgram") {
  const w = new StallWatch();
  let now = 1_000_000;
  /** Sound for `ms`, one level every `step` ms; the last result. */
  const hear = (speaker: Speaker, ms: number, step = 100, loud = true) => {
    let stuck: Speaker | null = null;
    for (let t = 0; t < ms; t += step) stuck = w.onLevel(speaker, loud, (now += step), engine);
    return stuck;
  };
  return { w, hear };
}

describe("StallWatch", () => {
  it("counts sound, with pauses in between, until a transcript comes", () => {
    const { w, hear } = watch();
    expect(hear("them", STALL_SOUND_MS / 2)).toBeNull();
    expect(hear("them", QUIET_MS - 1000, 100, false)).toBeNull();
    expect(hear("them", STALL_SOUND_MS / 2 + 500)).toBe("them");
    w.onTranscript("them", false);
    expect(hear("them", 1000)).toBeNull();
  });

  it("starts again after a long silence: single noises do not add up", () => {
    const { hear } = watch();
    for (let i = 0; i < 100; i++) {
      expect(hear("me", 1000)).toBeNull();
      hear("me", QUIET_MS + 1000, 100, false);
    }
  });

  it("typing is not speech: single loud levels never add up", () => {
    const { hear } = watch();
    // 3 minutes, a third of the levels loud, at most two in a row.
    for (let i = 0; i < 300; i++) {
      expect(hear("me", 200)).toBeNull();
      expect(hear("me", 400, 100, false)).toBeNull();
    }
  });

  it("gives local Whisper more time", () => {
    const { hear } = watch("whisper");
    expect(hear("them", STALL_SOUND_LOCAL_MS - 1000)).toBeNull();
    expect(hear("them", 2000)).toBe("them");
  });

  it("a gap between levels is not sound", () => {
    const { hear } = watch();
    expect(hear("them", 600_000, 60_000)).toBeNull();
  });

  it("the other side's stuck line shows although the user is transcribed, not the other way round", () => {
    const { w, hear } = watch();
    for (let i = 0; i < 25; i++) {
      hear("them", 1000);
      w.onTranscript("me", true);
    }
    expect(hear("them", 100)).toBe("them");
    w.reset();
    for (let i = 0; i < 25; i++) {
      expect(hear("me", 1000)).toBeNull();
      w.onTranscript("them", true);
    }
  });

  it("allows a second restart only after a final from the speaker it was for", () => {
    const { w } = watch();
    expect(w.takeRestart("them")).toBe(true);
    w.reset(); // the restart itself
    w.onTranscript("me", true);
    w.onTranscript("them", false); // "transcribing…", then stuck again
    expect(w.takeRestart("them")).toBe(false);
    w.onTranscript("them", true);
    expect(w.takeRestart("them")).toBe(true);
  });
});
