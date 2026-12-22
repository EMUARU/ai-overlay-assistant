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

const PAUSE = /[，、。！？；：,.!?;:…—]/;
const latinLetter = (c: string) => /[a-z0-9]/i.test(c);

/**
 * Said on its own, not as part of a sentence: "小幫手，這題怎麼答" calls,
 * "我當過小幫手" and "小幫手機" are the user's own words and stay as said.
 */
function standsApart(text: string, start: number, end: number): boolean {
  // A space is a pause in Chinese, unless the engine puts one after every character.
  const spaced = /\s/.test(text.slice(start, end));
  const pause = (rest: string, at: number, latin: boolean) => {
    const near = rest.trim() === "" ? "" : rest.trim().at(at)!;
    return near === "" || PAUSE.test(near) || (!latin && !spaced && /\s/.test(rest.at(at)!));
  };
  const after = text.slice(end);
  // Engines write "Hey Nova what now" without a comma.
  return pause(text.slice(0, start), -1, latinLetter(text[start])) && (latinLetter(text[end - 1]) || pause(after, 0, false));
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
   * speech contained it, on its own. The other side cannot call.
   */
  hear(p: TranscriptPayload): { payload: TranscriptPayload; called: boolean } {
    if (!this.pattern || p.speaker !== "me") return { payload: p, called: false };
    const text = p.text.replace(this.pattern, (m: string, at: number) => (standsApart(p.text, at, at + m.length) ? "\0" : m));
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
