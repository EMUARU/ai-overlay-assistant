import type { Speaker, TranscriptPayload } from "./types";

export interface Line {
  id: number;
  speaker: Speaker;
  text: string;
  isFinal: boolean;
  /** The line in the user's language (#20). Shown only, never sent with a question. */
  translation?: string;
}

export const SPEAKER_LABEL: Record<Speaker, string> = { them: "對方", me: "我" };

/** Size limits of a cached transcript block: too small drops often, too big stays uncached for long. */
const MIN_BLOCK_CHARS = 800;
const MAX_BLOCK_CHARS = 4000;

function promptRow(l: Line): string {
  return `${SPEAKER_LABEL[l.speaker]}：${l.text}${l.isFinal ? "" : "…"}`;
}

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

  get(id: number): Line | undefined {
    return this.lines.find((l) => l.id === id);
  }

  /** The newest final line of one speaker. */
  lastFinalLine(speaker: Speaker): Line | undefined {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i];
      if (l.isFinal && l.speaker === speaker) return l;
    }
    return undefined;
  }

  /** The final line before this one, for context. */
  finalBefore(id: number): Line | undefined {
    const i = this.lines.findIndex((l) => l.id === id);
    return this.lines.slice(0, Math.max(0, i)).filter((l) => l.isFinal).pop();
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

  /** Put lines saved by an earlier run back, before anything said since (#75). */
  restoreSaved(lines: readonly Omit<Line, "id" | "isFinal">[]): void {
    this.restore(lines.map((l) => ({ ...l, id: this.nextId++, isFinal: true })));
  }

  /** The newest final line of one speaker (empty if none). */
  lastFinal(speaker: Speaker): string {
    return this.lastFinalLine(speaker)?.text ?? "";
  }

  /**
   * `recentText` split for prompt caching (#67): `earlier` is whole blocks of
   * lines that can no longer change, cut at the same places every time, so the
   * same bytes are sent again and read from the cache; `recent` is the rest.
   * Together they stay within `maxChars` (plus joining newlines); when they
   * don't fit, whole blocks are dropped from the oldest end.
   */
  promptParts(maxChars: number): { earlier: string[]; recent: string } {
    const blockChars = Math.min(MAX_BLOCK_CHARS, Math.max(MIN_BLOCK_CHARS, Math.floor(maxChars / 4)));
    const finals = this.lines.filter((l) => l.isFinal);
    // The newest final can still grow: `apply` joins the next one onto it.
    const settled = finals.slice(0, -1);
    const blocks: string[] = [];
    let rows: string[] = [];
    let used = 0;
    let closed = 0; // settled lines that are in a finished block
    settled.forEach((l, i) => {
      const row = promptRow(l);
      rows.push(row);
      used += row.length + 1;
      if (used < blockChars) return;
      blocks.push(rows.join("\n"));
      rows = [];
      used = 0;
      closed = i + 1;
    });
    const recent = [...finals.slice(closed), ...this.lines.filter((l) => !l.isFinal)].map(promptRow).join("\n");
    let room = maxChars - recent.length;
    if (room < 0) return { earlier: [], recent: this.recentText(maxChars) };
    let from = blocks.length;
    while (from > 0 && blocks[from - 1].length <= room) room -= blocks[--from].length;
    return { earlier: blocks.slice(from), recent };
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
      const row = promptRow(l);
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
