import type { TranscriptPayload } from "./types";

const ZH_QUESTION =
  /(什麼|甚麼|什么|怎麼|怎么|怎樣|怎样|為什麼|为什么|為何|如何|哪|多少|幾|几|是否|能不能|可不可以|可以.{0,6}嗎|會不會|会不会|有沒有|有没有|是不是|要不要|請問|请问|請你|请你|請說|请说|說明一下|说明一下|介紹一下|介绍一下|談談|谈谈|說說|说说|分享一下|舉個例|举个例|解釋|解释|比較一下|比较一下)/;
const ZH_TAIL = /[嗎吗呢][\s，,。.]*$/;
const EN_START =
  /^(what|what's|how|why|when|where|who|whom|which|can|could|would|will|do|does|did|is|are|was|were|have|has|should|shall|may)\b/i;
const EN_PHRASE =
  /\b(tell me|walk me through|describe|explain|give me an example|talk about|share|how about|what about|thoughts on)\b/i;

/** The last sentence of a stretch of speech (a question usually ends it). */
export function lastSentence(text: string): string {
  const parts = text
    .trim()
    .split(/(?<=[。！？!?；;])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** Heuristic: does this utterance ask the listener something? */
export function looksLikeQuestion(text: string): boolean {
  const s = lastSentence(text);
  if (!s) return false;
  if (/[？?]\s*$/.test(s)) return true;
  if (ZH_TAIL.test(s) || ZH_QUESTION.test(s)) return true;
  if (EN_START.test(s) || EN_PHRASE.test(s)) return true;
  return false;
}

export interface AutoAnswerOptions {
  delayMs: number;
  /** Minimum time between two automatic answers. */
  cooldownMs?: number;
  onTrigger: (question: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Decides *when* to answer without being asked: after the other side finishes
 * a question and pauses for `delayMs`. Speech that continues cancels the wait;
 * the user starting to answer themselves also cancels it.
 */
export class AutoAnswerer {
  enabled = true;
  private pending = "";
  private timer: unknown = null;
  private lastTrigger = -Infinity;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private opts: AutoAnswerOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  setDelay(ms: number): void {
    this.opts = { ...this.opts, delayMs: ms };
  }

  cancel(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  reset(): void {
    this.cancel();
    this.pending = "";
  }

  onTranscript(p: TranscriptPayload): void {
    if (!this.enabled) return;
    const text = p.text.trim();
    if (p.speaker === "me") {
      // The user is already answering: the moment has passed.
      if (text) this.reset();
      return;
    }
    if (!p.isFinal) {
      if (text) this.cancel(); // still talking
      return;
    }
    if (!text) return;
    this.pending = (this.pending ? `${this.pending} ${text}` : text).slice(-400);
    this.cancel();
    this.timer = this.setTimer(() => this.fire(), this.opts.delayMs);
  }

  private fire(): void {
    this.timer = null;
    const question = this.pending;
    if (!looksLikeQuestion(question)) return;
    if (this.now() - this.lastTrigger < (this.opts.cooldownMs ?? 5000)) return;
    this.lastTrigger = this.now();
    this.pending = "";
    this.opts.onTrigger(question);
  }
}
