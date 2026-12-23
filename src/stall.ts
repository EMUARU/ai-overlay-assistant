import type { Speaker, SttEngine } from "./types";

/**
 * This much sound from one speaker without any transcript = recognition is
 * stuck (SPEC F1.9). Sound, not time: after a long silence the first word
 * must not count as a stall. Deepgram answers within about a second.
 */
export const STALL_SOUND_MS = 20_000;
/**
 * Local Whisper says nothing while it works on up to 15 s of speech, which
 * takes a slow computer longer than that: slow is not stuck (F4b.6).
 */
export const STALL_SOUND_LOCAL_MS = 60_000;
/** After this much silence the count starts again. */
export const QUIET_MS = 10_000;
/** Loud levels in a row that count as speech: a key press or a click is one or two. */
export const SPEECH_RUN = 3;
/** Levels come every 100 ms; a longer gap (window asleep) is not sound. */
const MAX_STEP_MS = 500;

/** Watches for stuck recognition, and allows one automatic restart for each time it gets stuck. */
export class StallWatch {
  private sound: Record<Speaker, number> = { them: 0, me: 0 };
  private loudAt: Record<Speaker, number> = { them: 0, me: 0 };
  private run: Record<Speaker, number> = { them: 0, me: 0 };
  private levelAt: Record<Speaker, number> = { them: 0, me: 0 };
  /** Restarted because of this speaker, who has not been transcribed since. */
  private restartedFor: Speaker | null = null;

  /** Listening (re)started, or the connection is known to be down. */
  reset(): void {
    this.sound = { them: 0, me: 0 };
    this.levelAt = { them: 0, me: 0 };
  }

  onTranscript(speaker: Speaker, isFinal: boolean): void {
    this.sound[speaker] = 0;
    // The user's words wait while the other side is being transcribed (F4b.10).
    this.sound.me = 0;
    // Only a final proves that the engine finishes what it starts.
    if (isFinal && this.restartedFor === speaker) this.restartedFor = null;
  }

  /** A sound level; returns whose recognition looks stuck. */
  onLevel(speaker: Speaker, loud: boolean, now: number, engine: SttEngine): Speaker | null {
    const step = this.levelAt[speaker] ? now - this.levelAt[speaker] : 0;
    this.levelAt[speaker] = now;
    this.run[speaker] = loud ? this.run[speaker] + 1 : 0;
    if (now - this.loudAt[speaker] > QUIET_MS) this.sound[speaker] = 0;
    if (this.run[speaker] >= SPEECH_RUN) {
      this.loudAt[speaker] = now;
      this.sound[speaker] += Math.min(step, MAX_STEP_MS);
    }
    const limit = engine === "whisper" ? STALL_SOUND_LOCAL_MS : STALL_SOUND_MS;
    return this.sound.them >= limit ? "them" : this.sound.me >= limit ? "me" : null;
  }

  /** May the app restart by itself? Not twice in a row: then it would not help. */
  takeRestart(speaker: Speaker): boolean {
    if (this.restartedFor) return false;
    this.restartedFor = speaker;
    return true;
  }
}
