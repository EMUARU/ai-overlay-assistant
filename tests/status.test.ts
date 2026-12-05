import { describe, expect, it } from "vitest";
import { sttModelLabel, summarize } from "../src/status";
import { TEST_SETTINGS as defaults } from "./settings";

describe("status line", () => {
  it("says what is idle", () => {
    const s = summarize({ ...defaults, sttEngine: "whisper", whisperModel: "small" }, false, {}, 0);
    expect(s.state).toBe("idle");
    expect(s.text).toContain("Whisper small · 未聆聽");
    expect(s.text).toContain("Claude Opus 5.5 · 思考低");
    expect(s.text).toContain("繁中");
  });

  it("counts seconds while a Whisper model loads", () => {
    const s = summarize({ ...defaults, sttEngine: "whisper" }, true, {}, 7);
    expect(s.state).toBe("loading");
    expect(s.text).toContain("載入模型中… 7 秒");
  });

  it("shows GPU / CPU and the device once ready", () => {
    const gpu = summarize({ ...defaults, sttEngine: "whisper", whisperModel: "large-v3-turbo-q5" }, true, {
      them: { speaker: "them", state: "connected", message: "GPU：NVIDIA GeForce RTX 3060" },
    }, 3);
    expect(gpu.state).toBe("ready");
    expect(gpu.text).toContain("Whisper large-v3-turbo · GPU");
    expect(gpu.title).toContain("RTX 3060");
    const cpu = summarize({ ...defaults, sttEngine: "whisper", whisperGpu: false }, true, {
      them: { speaker: "them", state: "connected", message: "CPU（8 執行緒）" },
    }, 3);
    expect(cpu.text).toContain("· CPU");
    expect(cpu.title).toContain("只用 CPU");
  });

  it("covers Deepgram and trouble", () => {
    const ok = summarize({ ...defaults, deepgramModel: "nova-3" }, true, {
      them: { speaker: "them", state: "connected", message: "" },
    }, 1);
    expect(ok.text).toContain("Deepgram nova-3 · 雲端");
    const bad = summarize(defaults, true, { them: { speaker: "them", state: "reconnecting", message: "網路中斷" } }, 1);
    expect(bad.state).toBe("reconnecting");
    expect(bad.title).toContain("網路中斷");
  });
});

describe("sttModelLabel", () => {
  it("falls back to the raw id for a Whisper model it does not know yet", () => {
    expect(sttModelLabel({ ...defaults, sttEngine: "whisper", whisperModel: "medium" as never })).toBe("Whisper medium");
  });
});
