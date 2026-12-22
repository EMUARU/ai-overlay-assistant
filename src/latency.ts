// End-to-end latency measurement (#36, SPEC F9.18).
//
// For each answer: speech end → final text (measured by the backend, which
// knows when the audio ended) → request sent (auto-answer pause or the
// user's press) → first token → first text on screen. Times come from the
// monotonic clock (`performance.now()`); no transcript text is kept.

export type Segment = "stt" | "wait" | "firstToken" | "render" | "total";
export const SEGMENTS: readonly Segment[] = ["stt", "wait", "firstToken", "render", "total"];
export const SEGMENT_LABEL: Record<Segment, string> = {
  stt: "說完 → 文字定稿",
  wait: "定稿 → 送出請求",
  firstToken: "送出 → 第一個字",
  render: "第一個字 → 畫面",
  total: "說完 → 畫面（合計）",
};

export interface Sample {
  trigger: "auto" | "manual";
  /** Missing when the backend could not tell when the speech ended. */
  stt?: number;
  wait?: number;
  firstToken: number;
  render: number;
  /** Only when the answer followed the other side's speech (stt known). */
  total?: number;
}

export interface Stat {
  n: number;
  p50: number | null;
  p95: number | null;
}

/** Nearest-rank percentile of `values` (unsorted); null when empty. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function stat(values: readonly number[]): Stat {
  return { n: values.length, p50: percentile(values, 50), p95: percentile(values, 95) };
}

interface Final {
  at: number;
  stt?: number;
}

interface Pending {
  id: number;
  trigger: "auto" | "manual";
  sent: number;
  /** The other side's last final before this request, if recent. */
  final: Final | null;
  firstToken?: number;
}

/** An answer pressed long after the last speech is not "answering what was just said". */
export const LINK_WINDOW_MS = 30_000;

export class LatencyTracker {
  private samples: Sample[] = [];
  private rtf: number[] = [];
  private lastFinal: Final | null = null;
  private pending: Pending | null = null;
  private nextId = 1;

  constructor(
    private readonly now: () => number = () => performance.now(),
    readonly max = 50,
  ) {}

  /** A final transcript line from the other side. */
  onFinal(p: { speaker: string; text: string; latencyMs?: number; decodeMs?: number; duration: number }): void {
    if (p.decodeMs !== undefined && p.duration > 0) this.push(this.rtf, p.decodeMs / 1000 / p.duration);
    if (p.speaker !== "them" || !p.text.trim()) return;
    this.lastFinal = { at: this.now(), stt: p.latencyMs };
  }

  /** A request is about to be sent; returns its id. A newer one replaces it. */
  start(trigger: "auto" | "manual"): number {
    const sent = this.now();
    const f = this.lastFinal;
    const final = f && sent - f.at <= LINK_WINDOW_MS ? f : null;
    this.pending = { id: this.nextId++, trigger, sent, final };
    return this.pending.id;
  }

  firstToken(id: number): void {
    const p = this.pending;
    if (p?.id === id && p.firstToken === undefined) p.firstToken = this.now();
  }

  /** The first text of answer `id` is on screen: the sample is complete. */
  rendered(id: number): void {
    const p = this.pending;
    if (p?.id !== id || p.firstToken === undefined) return;
    this.pending = null;
    const now = this.now();
    const s: Sample = { trigger: p.trigger, firstToken: p.firstToken - p.sent, render: now - p.firstToken };
    if (p.final) {
      s.wait = p.sent - p.final.at;
      if (p.final.stt !== undefined) {
        s.stt = p.final.stt;
        s.total = p.final.stt + (now - p.final.at);
      }
    }
    this.push(this.samples, s);
  }

  /** The answer was stopped or replaced before its first text showed. */
  cancel(id: number): void {
    if (this.pending?.id === id) this.pending = null;
  }

  all(): readonly Sample[] {
    return this.samples;
  }

  summary(): Record<Segment, Stat> & { rtf: Stat } {
    const pick = (k: Segment) => this.samples.map((s) => s[k]).filter((v): v is number => v !== undefined);
    return {
      stt: stat(pick("stt")),
      wait: stat(pick("wait")),
      firstToken: stat(pick("firstToken")),
      render: stat(pick("render")),
      total: stat(pick("total")),
      rtf: stat(this.rtf),
    };
  }

  clear(): void {
    this.samples = [];
    this.rtf = [];
    this.lastFinal = null;
    this.pending = null;
  }

  private push<T>(list: T[], v: T): void {
    list.push(v);
    if (list.length > this.max) list.shift();
  }
}

/** Diagnostics export: numbers and settings only, never transcript text or keys. */
export function diagnosticsJson(
  tracker: LatencyTracker,
  env: Record<string, string | number | boolean | null>,
  usage: object | null = null,
): string {
  const round = (v: number | undefined | null) => (v === undefined || v === null ? v : Math.round(v));
  const summary = Object.fromEntries(
    Object.entries(tracker.summary()).map(([k, s]) => [
      k,
      k === "rtf" ? { n: s.n, p50: s.p50, p95: s.p95 } : { n: s.n, p50: round(s.p50), p95: round(s.p95) },
    ]),
  );
  const samples = tracker.all().map((s) =>
    Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v])),
  );
  return JSON.stringify({ kind: "ai-overlay-diagnostics", version: 1, unit: "ms", env, summary, samples, usage }, null, 2);
}

/** Local date and time for a file name, e.g. 20261222-150430. */
export function fileStamp(d: Date): string {
  const n = (v: number, digits = 2): string => String(v).padStart(digits, "0");
  return `${n(d.getFullYear(), 4)}${n(d.getMonth() + 1)}${n(d.getDate())}-${n(d.getHours())}${n(d.getMinutes())}${n(d.getSeconds())}`;
}
