import { describe, expect, it } from "vitest";
import { diagnosticsJson, LatencyTracker, LINK_WINDOW_MS, percentile } from "../src/latency";

function clock() {
  let t = 1000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("latency measurement (#36)", () => {
  it("nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    const v = Array.from({ length: 20 }, (_, i) => i + 1); // 1..20
    expect(percentile(v, 50)).toBe(10);
    expect(percentile(v, 95)).toBe(19);
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });

  it("splits one answer into its segments, on the monotonic clock", () => {
    const c = clock();
    const t = new LatencyTracker(c.now);
    t.onFinal({ speaker: "them", text: "你為什麼想加入？", latencyMs: 400, duration: 2 });
    c.advance(1200); // auto-answer pause
    const id = t.start("auto");
    c.advance(900);
    t.firstToken(id);
    c.advance(30);
    t.firstToken(id); // later tokens don't move it
    c.advance(16);
    t.rendered(id);
    expect(t.all()).toEqual([{ trigger: "auto", stt: 400, wait: 1200, firstToken: 900, render: 46, total: 400 + 1200 + 900 + 46 }]);
  });

  it("an answer pressed long after the last speech has no speech segments", () => {
    const c = clock();
    const t = new LatencyTracker(c.now);
    t.onFinal({ speaker: "them", text: "好", latencyMs: 300, duration: 1 });
    c.advance(LINK_WINDOW_MS + 1);
    const id = t.start("manual");
    c.advance(800);
    t.firstToken(id);
    t.rendered(id);
    expect(t.all()[0]).toEqual({ trigger: "manual", firstToken: 800, render: 0 });
  });

  it("my own speech, empty finals and unknown stt don't count as the question", () => {
    const c = clock();
    const t = new LatencyTracker(c.now);
    t.onFinal({ speaker: "them", text: "問題？", duration: 1 }); // backend couldn't time it
    t.onFinal({ speaker: "me", text: "嗯", latencyMs: 100, duration: 1 });
    t.onFinal({ speaker: "them", text: " ", latencyMs: 100, duration: 1 });
    c.advance(500);
    const id = t.start("manual");
    t.firstToken(id);
    t.rendered(id);
    expect(t.all()[0].wait).toBe(500);
    expect(t.all()[0].stt).toBeUndefined();
    expect(t.all()[0].total).toBeUndefined();
  });

  it("replaced or cancelled answers leave no sample; the list keeps the newest", () => {
    const c = clock();
    const t = new LatencyTracker(c.now, 3);
    const a = t.start("auto");
    const b = t.start("manual"); // replaces a
    t.firstToken(a);
    t.rendered(a);
    expect(t.all()).toHaveLength(0);
    t.cancel(b);
    t.firstToken(b);
    t.rendered(b);
    expect(t.all()).toHaveLength(0);
    for (let i = 0; i < 5; i++) {
      const id = t.start("manual");
      c.advance(100 * (i + 1));
      t.firstToken(id);
      t.rendered(id);
    }
    expect(t.all().map((s) => s.firstToken)).toEqual([300, 400, 500]);
    expect(t.summary().firstToken).toEqual({ n: 3, p50: 400, p95: 500 });
  });

  it("Whisper's real-time factor from decode time and audio length", () => {
    const t = new LatencyTracker(() => 0);
    t.onFinal({ speaker: "them", text: "a", decodeMs: 500, duration: 2 });
    t.onFinal({ speaker: "me", text: "b", decodeMs: 300, duration: 1 });
    expect(t.summary().rtf).toEqual({ n: 2, p50: 0.25, p95: 0.3 });
  });

  it("the export has numbers and settings only, never transcript text", () => {
    const c = clock();
    const t = new LatencyTracker(c.now);
    t.onFinal({ speaker: "them", text: "我的秘密專案代號是 X", latencyMs: 412.6, duration: 2 });
    const id = t.start("auto");
    c.advance(1000.4);
    t.firstToken(id);
    t.rendered(id);
    const json = diagnosticsJson(t, { sttEngine: "deepgram", llmModel: "claude-opus-5-5" });
    expect(json).not.toContain("秘密");
    const parsed = JSON.parse(json);
    expect(parsed.kind).toBe("ai-overlay-diagnostics");
    expect(parsed.samples[0]).toEqual({ trigger: "auto", stt: 413, wait: 0, firstToken: 1000, render: 0, total: 1413 });
    expect(parsed.summary.total).toEqual({ n: 1, p50: 1413, p95: 1413 });
    expect(parsed.env.sttEngine).toBe("deepgram");
  });
});
