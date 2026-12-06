import type { Speaker, TranscriptPayload } from "./types";

export interface Line {
  id: number;
  speaker: Speaker;
  text: string;
  isFinal: boolean;
}

export const SPEAKER_LABEL: Record<Speaker, string> = { them: "對方", me: "我" };

/**
 * Live transcript. Each speaker has at most one interim (still changing) line,
 * which is replaced by the final text when the engine settles it.
 */
export class TranscriptStore {
  private lines: Line[] = [];
  private nextId = 1;

  apply(p: TranscriptPayload): void {
    const text = p.text.trim();
    const interimIdx = this.lines.findIndex((l) => l.speaker === p.speaker && !l.isFinal);
    if (!p.isFinal) {
      if (!text) return;
      if (interimIdx >= 0) {
        this.lines[interimIdx].text = text;
      } else {
        this.lines.push({ id: this.nextId++, speaker: p.speaker, text, isFinal: false });
      }
      return;
    }
    if (interimIdx >= 0) this.lines.splice(interimIdx, 1);
    if (!text) return;
    const last = this.lines.filter((l) => l.isFinal).pop();
    if (last && last.isFinal && last.speaker === p.speaker && last.text.length + text.length < 400) {
      // Join consecutive finals of one speaker into a readable paragraph.
      last.text = joinText(last.text, text);
    } else {
      // Keep any other speaker's interim line at the end.
      const firstInterim = this.lines.findIndex((l) => !l.isFinal);
      const line = { id: this.nextId++, speaker: p.speaker, text, isFinal: true };
      if (firstInterim >= 0) this.lines.splice(firstInterim, 0, line);
      else this.lines.push(line);
    }
  }

  all(): readonly Line[] {
    return this.lines;
  }

  isEmpty(): boolean {
    return this.lines.length === 0;
  }

  clear(): void {
    this.lines = [];
  }

  /** Final lines, for undoing a clear. */
  snapshot(): Line[] {
    return this.lines.filter((l) => l.isFinal).map((l) => ({ ...l }));
  }

  /** Put cleared lines back before anything said since. */
  restore(lines: readonly Line[]): void {
    this.lines = [...lines.map((l) => ({ ...l })), ...this.lines];
  }

  /** The newest final line of one speaker (empty if none). */
  lastFinal(speaker: Speaker): string {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i];
      if (l.isFinal && l.speaker === speaker) return l.text;
    }
    return "";
  }

  /**
   * Transcript text for the prompt: the most recent lines that fit in
   * `maxChars`, oldest first, cut at line boundaries.
   */
  recentText(maxChars: number): string {
    const out: string[] = [];
    let used = 0;
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i];
      const row = `${SPEAKER_LABEL[l.speaker]}：${l.text}${l.isFinal ? "" : "…"}`;
      if (used + row.length + 1 > maxChars) {
        if (out.length === 0) out.push(row.slice(row.length - maxChars));
        break;
      }
      out.push(row);
      used += row.length + 1;
    }
    return out.reverse().join("\n");
  }
}

const CJK = /[　-〿぀-ヿ㐀-䶿一-鿿가-힯＀-￯]/;

/** Join two pieces of speech: no space between CJK text, one space otherwise. */
export function joinText(a: string, b: string): string {
  const end = a.slice(-1);
  const start = b.slice(0, 1);
  return CJK.test(end) || CJK.test(start) ? a + b : `${a} ${b}`;
}
