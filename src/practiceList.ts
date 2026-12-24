// Questions that went badly in a meeting or a mock interview (#79, SPEC
// F9.27): the next mock interview asks them first, until they go well. Kept in
// one encrypted file on this computer.

import type { Backend } from "./api";
import { PROMPT_PRESETS, type PromptPreset } from "./types";

export interface WeakQuestion {
  question: string;
  /** What was wrong, one sentence from the report. */
  reason: string;
  /** Asked in this mode. */
  preset: PromptPreset;
}

/** Newest first; more than this is not going to be practised. */
export const MAX_WEAK = 20;

/** The same for other spaces, case and punctuation, like `question_id` in answer_bank.rs. */
const key = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function read(text: string | null): WeakQuestion[] {
  try {
    const list: unknown = JSON.parse(text ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(
      (q) => typeof q?.question === "string" && typeof q.reason === "string" && PROMPT_PRESETS.includes(q.preset),
    ) as WeakQuestion[];
  } catch {
    return [];
  }
}

export class PracticeList {
  private list: Promise<WeakQuestion[]> | null = null;

  constructor(
    private readonly backend: Pick<Backend, "practiceLoad" | "practiceSave">,
    private readonly failed: (message: string) => void,
  ) {}

  /** Read once; a file that cannot be read now must not stop a practice. */
  all(): Promise<WeakQuestion[]> {
    return this.load().catch(() => []);
  }

  private load(): Promise<WeakQuestion[]> {
    if (!this.list) {
      const list = this.backend.practiceLoad().then(read);
      this.list = list;
      list.catch(() => (this.list = null)); // try again next time
    }
    return this.list;
  }

  async of(preset: PromptPreset): Promise<WeakQuestion[]> {
    return (await this.all()).filter((q) => q.preset === preset);
  }

  async add(weak: readonly WeakQuestion[]): Promise<void> {
    if (!weak.length) return;
    const keys = new Set(weak.map((q) => key(q.question)));
    await this.change((list) => [...weak, ...list.filter((q) => !keys.has(key(q.question)))].slice(0, MAX_WEAK));
  }

  async remove(question: string): Promise<void> {
    await this.change((list) => list.filter((q) => key(q.question) !== key(question)));
  }

  async clear(): Promise<void> {
    await this.change(() => []);
  }

  private async change(edit: (list: WeakQuestion[]) => WeakQuestion[]): Promise<void> {
    // Set before anything is awaited, so changes follow one another.
    // Without the old list nothing is written: the file may still be good.
    const before = this.load();
    const after = before.then(edit);
    this.list = after;
    after.catch(() => (this.list = null));
    try {
      const [old, list] = await Promise.all([before, after]);
      if (!old.length && !list.length) return;
      await this.backend.practiceSave(list.length ? JSON.stringify(list) : "");
    } catch (e) {
      this.failed(e instanceof Error ? e.message : String(e));
    }
  }
}
