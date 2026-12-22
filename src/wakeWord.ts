// A word the user says to ask for an answer without the keyboard (#26).
import type { TranscriptPayload } from "./types";

/** The same call can end up in two finals; it asks once. */
const REPEAT_MS = 3000;

/** Matches the word however the engine spaces or punctuates it ("Hey, Nova" / "小 幫手"). */
export function wakePattern(word: string): RegExp | null {
  const chars = [...word.toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
  if (!chars.length) return null;
  const body = chars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\p{P}\\p{S}]*");
  // Not inside a longer Latin word: "nova" is not in "innovation".
  const latin = (c: string) => /[a-z0-9]/.test(c);
  const before = latin(chars[0]) ? "(?<![a-z0-9])" : "";
  const after = latin(chars[chars.length - 1]) ? "(?![a-z0-9])" : "";
  return new RegExp(before + body + after, "giu");
}

export class WakeWord {
  private pattern: RegExp | null = null;
  private lastCall = -Infinity;

  constructor(private readonly now: () => number = () => Date.now()) {}

  setWord(word: string): void {
    this.pattern = wakePattern(word);
  }

  /**
   * Takes the word out of what the user said, so that it reaches neither the
   * transcript nor a prompt. `called`: a finished piece of the user's own
   * speech contained it. The other side cannot call.
   */
  hear(p: TranscriptPayload): { payload: TranscriptPayload; called: boolean } {
    if (!this.pattern || p.speaker !== "me") return { payload: p, called: false };
    const text = p.text.replace(this.pattern, "\0");
    if (!text.includes("\0")) return { payload: p, called: false };
    const rest = text
      .replace(/[\s，、,]*\0[\s，、。！？,.!?]*/g, " ")
      .replace(/^[\s，、。！？,.!?]+/, "")
      .trimEnd();
    let called = false;
    if (p.isFinal) {
      called = this.now() - this.lastCall >= REPEAT_MS;
      if (called) this.lastCall = this.now();
    }
    return { payload: { ...p, text: rest }, called };
  }
}
