// Token usage and estimated cost per meeting (#67, SPEC F9.19). Numbers come
// from the `usage` field of each API response. Shown only in settings → 診斷.

/** USD per million tokens. `cacheWrite` is the 5-minute cache, the only one the app uses. */
export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Source and date of the price table; update both together with the numbers. */
export const PRICE_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";
export const PRICE_DATE = "2026-12-22";

/** Models the app offers, plus those the server-side refusal fallback may use. */
export const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-opus-5": { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
  "claude-opus-4-8": { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
};

/** Haiku 5.5 charges five times as much for a prompt over 100,000 tokens. */
const LONG_PROMPT: Record<string, { over: number; factor: number }> = {
  "claude-haiku-5-5": { over: 100_000, factor: 5 },
};

/** The token counts of one model run, as the API names them. */
export interface TokenCounts {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export interface ResponseUsage extends TokenCounts {
  /** One entry per model that ran; a refusal fallback adds one naming its model. */
  iterations?: ReadonlyArray<TokenCounts & { type: string; model?: string | null }> | null;
}

/** Estimated cost in USD, or null for a model without a known price. */
export function costOf(model: string, u: TokenCounts): number | null {
  const p = PRICES[model];
  if (!p) return null;
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const long = LONG_PROMPT[model];
  const factor = long && u.input_tokens + write + read > long.over ? long.factor : 1;
  return (factor * (u.input_tokens * p.input + write * p.cacheWrite + read * p.cacheRead + u.output_tokens * p.output)) / 1e6;
}

export interface UsageTotals {
  requests: number;
  /** Requests that read at least part of the prompt from the cache. */
  cacheHits: number;
  /** Stopped or replaced before the end: their output count is too low. */
  incomplete: number;
  /** Model runs whose model has no known price: not in `costUsd`. */
  unpriced: number;
  /** Input tokens that were neither written to nor read from the cache. */
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  costUsd: number;
}

function empty(): UsageTotals {
  return { requests: 0, cacheHits: 0, incomplete: 0, unpriced: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, costUsd: 0 };
}

/** Listening again within this time continues the same meeting. */
export const MEETING_GAP_MS = 30 * 60_000;

export class UsageMeter {
  /** Since the current meeting started. */
  meeting = empty();
  /** Since the app started (or the measurements were cleared). */
  total = empty();
  private listening = false;
  private stoppedAt: number | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Listening started or stopped; a start after a long pause is a new meeting. */
  onListening(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    if (!on) this.stoppedAt = this.now();
    else if (this.stoppedAt === null || this.now() - this.stoppedAt > MEETING_GAP_MS) this.meeting = empty();
  }

  /** One request. `requested` is the model asked for, `served` the one that answered. */
  add(requested: string, served: string, usage: ResponseUsage, complete: boolean): void {
    // After a refusal fallback each run is billed at its own model's price.
    const iterations = usage.iterations ?? [];
    const fellBack = iterations.some((i) => i.type === "fallback_message");
    const runs: Array<{ model: string; counts: TokenCounts }> = fellBack
      ? iterations.map((i) => ({ model: i.model ?? requested, counts: i }))
      : [{ model: served, counts: usage }];
    for (const t of [this.meeting, this.total]) {
      t.requests++;
      if (!complete) t.incomplete++;
      if (runs.some((r) => (r.counts.cache_read_input_tokens ?? 0) > 0)) t.cacheHits++;
      for (const { model, counts } of runs) {
        t.input += counts.input_tokens;
        t.cacheWrite += counts.cache_creation_input_tokens ?? 0;
        t.cacheRead += counts.cache_read_input_tokens ?? 0;
        t.output += counts.output_tokens;
        const cost = costOf(model, counts);
        if (cost === null) t.unpriced++;
        else t.costUsd += cost;
      }
    }
  }

  clear(): void {
    this.meeting = empty();
    this.total = empty();
  }

  /** For the diagnostics export: numbers only. */
  export(): { priceSource: string; priceDate: string; meeting: UsageTotals; total: UsageTotals } {
    const round = (t: UsageTotals) => ({ ...t, costUsd: Number(t.costUsd.toFixed(6)) });
    return { priceSource: PRICE_SOURCE, priceDate: PRICE_DATE, meeting: round(this.meeting), total: round(this.total) };
  }
}
