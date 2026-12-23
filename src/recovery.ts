import type { MemoryTurn } from "./prompt";
import type { Snippet, Speaker } from "./types";

// Continue after a crash (#75, ADR 0017). The running meeting is written to
// one encrypted file on this computer a few seconds after each change; a
// normal exit deletes it. No sound and no screenshots.

export interface SavedLine {
  speaker: Speaker;
  text: string;
  translation?: string;
}

export interface SavedAnswer {
  /** ISO time. */
  time: string;
  label: string;
  answer: string;
  coding: boolean;
  knowledge: Snippet[];
  sources: Snippet[];
}

export interface SavedMeeting {
  lines: SavedLine[];
  answers: SavedAnswer[];
  /** What the AI remembers of the earlier answers (#15). */
  memory: MemoryTurn[];
}

/** From a change to its save: the most that a crash can lose. */
export const SAVE_DELAY_MS = 3000;

const NOTHING: SavedMeeting = { lines: [], answers: [], memory: [] };

/** The earlier meeting, then what came since. */
const join = (a: SavedMeeting, b: SavedMeeting): SavedMeeting => ({
  lines: [...a.lines, ...b.lines],
  answers: [...a.answers, ...b.answers],
  memory: [...a.memory, ...b.memory],
});

const isEmpty = (m: SavedMeeting): boolean => !m.lines.length && !m.answers.length;

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null;
const has = (v: unknown, type: "string" | "number" | "boolean", ...keys: string[]): v is Fields =>
  isObject(v) && keys.every((k) => typeof v[k] === type);
const listOf = (v: unknown, ok: (item: unknown) => boolean): boolean => Array.isArray(v) && v.every(ok);
const isLine = (v: unknown): boolean =>
  has(v, "string", "text") && (v.speaker === "them" || v.speaker === "me") && ["string", "undefined"].includes(typeof v.translation);
const isSnippet = (v: unknown): boolean => has(v, "string", "name", "heading", "text") && has(v, "number", "passage");
const isAnswer = (v: unknown): boolean =>
  has(v, "string", "time", "label", "answer") &&
  has(v, "boolean", "coding") &&
  !Number.isNaN(Date.parse(String(v.time))) &&
  listOf(v.knowledge, isSnippet) &&
  listOf(v.sources, isSnippet);

/** A saved file, or null when it isn't one this version understands. */
export function readMeeting(text: string): { meeting: SavedMeeting; savedAt: Date } | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!has(v, "string", "savedAt") || Number.isNaN(Date.parse(String(v.savedAt)))) return null;
  const m = v.meeting;
  if (!isObject(m) || !listOf(m.lines, isLine) || !listOf(m.answers, isAnswer)) return null;
  if (!listOf(m.memory, (t) => has(t, "string", "user", "answer"))) return null;
  return { meeting: m as unknown as SavedMeeting, savedAt: new Date(String(v.savedAt)) };
}

export interface RecoveryBackend {
  recoveryLoad(): Promise<{ meeting: string | null; damaged: boolean }>;
  /** Empty = nothing to keep: deletes the file. */
  recoverySave(content: string): Promise<void>;
  recoveryDecided(): Promise<void>;
}

export interface RecoveryOptions {
  backend: RecoveryBackend;
  /** The meeting as it is now. */
  current: () => SavedMeeting;
  /** Saving failed; called once. */
  failed: (message: string) => void;
}

export class Recovery {
  /** Left by the last run, while the user has not said what to do with it. */
  private earlier: SavedMeeting | null = null;
  /** Nothing is written before the file of the last run has been read. */
  private loaded = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The meeting in the file; null = unknown, so write it again. */
  private last: string | null = "";
  private warned = false;
  /** One write at a time, in order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly opts: RecoveryOptions) {}

  /** What the last run left, if it ended abnormally. */
  async load(): Promise<{ meeting: SavedMeeting; savedAt: Date } | "damaged" | null> {
    try {
      const { meeting: text, damaged } = await this.opts.backend.recoveryLoad();
      const found = text === null ? null : readMeeting(text);
      if (found && !isEmpty(found.meeting)) {
        this.earlier = found.meeting;
        // Saving it again would make it look new: the file is deleted after a week.
        this.last = JSON.stringify(join(found.meeting, NOTHING));
        return found;
      }
      if (text === null) return damaged ? "damaged" : null;
      // Written by another version, or empty: not worth asking about again.
      await this.opts.backend.recoveryDecided();
      await this.opts.backend.recoverySave("");
      return found ? null : "damaged";
    } catch (e) {
      this.fail(e);
      return null;
    } finally {
      this.loaded = true;
      this.touch();
    }
  }

  /** The user chose: returns the earlier meeting, to put back or to drop. */
  decide(): SavedMeeting | null {
    const earlier = this.earlier;
    this.earlier = null;
    this.last = null;
    this.queue = this.queue.then(() => this.opts.backend.recoveryDecided()).catch((e) => this.fail(e));
    return earlier;
  }

  /** Something changed: save it soon. */
  touch(): void {
    if (!this.loaded) return;
    this.timer ??= setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  /** Save now, e.g. after clearing: cleared words should not stay on the disk. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.loaded) return this.queue;
    // Undecided: both, so another crash loses neither.
    const meeting = join(this.earlier ?? NOTHING, this.opts.current());
    const text = isEmpty(meeting) ? "" : JSON.stringify(meeting);
    if (text === this.last) return this.queue;
    this.last = text;
    const content = text && `{"savedAt":${JSON.stringify(new Date().toISOString())},"meeting":${text}}`;
    this.queue = this.queue
      .then(() => this.opts.backend.recoverySave(content))
      .catch((err) => {
        this.last = null; // try again at the next change
        this.fail(err);
      });
    return this.queue;
  }

  private fail(e: unknown): void {
    if (this.warned) return;
    this.warned = true;
    this.opts.failed(String(e));
  }
}
