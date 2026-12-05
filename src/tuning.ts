// Input gain / speech-detection sensitivity helpers. Mirrors
// overlay-core/src/tuning.rs (keep the formulas in step; tests check values).

import type { Settings, Speaker } from "./types";

export const MIN_GAIN = 0.5;
export const MAX_GAIN: Record<Speaker, number> = { me: 8, them: 4 };
export const MIN_SENSITIVITY = 1;
export const MAX_SENSITIVITY = 10;
export const DEFAULT_SENSITIVITY = 5;

/** Sensitivity 1 (loud only) .. 10 (whispers) -> RMS silence floor. */
export function sensitivityToMinRms(sensitivity: number): number {
  const s = Math.max(MIN_SENSITIVITY, Math.min(MAX_SENSITIVITY, Math.round(sensitivity)));
  return 0.03 * Math.pow(0.7, s - 1);
}

/** RMS level -> meter position: -60 dBFS = 0 %, 0 dBFS = 100 %. */
export function levelToPct(level: number): number {
  const db = 20 * Math.log10(Math.max(level, 1e-6));
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export function gainOf(s: Settings, speaker: Speaker): number {
  return speaker === "me" ? s.micGain : s.systemGain;
}

export function sensitivityOf(s: Settings, speaker: Speaker): number {
  return speaker === "me" ? s.micSensitivity : s.systemSensitivity;
}

export function tuningPatch(speaker: Speaker, gain: number, sensitivity: number): Partial<Settings> {
  return speaker === "me"
    ? { micGain: gain, micSensitivity: sensitivity }
    : { systemGain: gain, systemSensitivity: sensitivity };
}
