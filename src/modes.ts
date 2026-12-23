// Modes (UX §9.3): one dropdown decides the answer style and the per-mode
// switches (auto answer, screenshots, transcript size). Mirrors
// `mode_defaults` in overlay-core settings.rs.

import type { AnswerLength, ModeOverride, PromptPreset, Settings } from "./types";

export interface ModeState {
  answerLength: AnswerLength;
  /** English talk: an English line to say, its meaning in Chinese below (#77). */
  bilingual: boolean;
  autoAnswer: boolean;
  attachScreen: boolean;
  transcriptExpanded: boolean;
}

export function modeDefaults(preset: PromptPreset): ModeState {
  const bilingual = preset === "interview";
  return preset === "meeting"
    ? { answerLength: "standard", bilingual, autoAnswer: false, attachScreen: true, transcriptExpanded: true }
    : { answerLength: "standard", bilingual, autoAnswer: true, attachScreen: true, transcriptExpanded: false };
}

/** The current mode's switches: the user's overrides over the mode's defaults. */
export function modeState(s: Pick<Settings, "promptPreset" | "modeOverrides">, preset = s.promptPreset): ModeState {
  const d = modeDefaults(preset);
  const o: ModeOverride = s.modeOverrides?.[preset] ?? {};
  return {
    answerLength: o.answerLength ?? d.answerLength,
    bilingual: o.bilingual ?? d.bilingual,
    autoAnswer: o.autoAnswer ?? d.autoAnswer,
    attachScreen: o.attachScreen ?? d.attachScreen,
    transcriptExpanded: o.transcriptExpanded ?? d.transcriptExpanded,
  };
}

/** Settings patch that changes one of the current mode's switches (kept for that mode only). */
export function overridePatch(s: Settings, change: Partial<ModeState>): Partial<Settings> {
  const preset = s.promptPreset;
  const merged: ModeOverride = { ...(s.modeOverrides?.[preset] ?? {}), ...change };
  const patch: Partial<Settings> = { modeOverrides: { ...s.modeOverrides, [preset]: merged } };
  // `autoAnswer` stays the effective value of the current mode (tray, backend).
  if (change.autoAnswer !== undefined) patch.autoAnswer = change.autoAnswer;
  return patch;
}

/** Settings patch for switching to another mode: its remembered switches apply. */
export function switchModePatch(s: Settings, preset: PromptPreset): Partial<Settings> {
  return { promptPreset: preset, autoAnswer: modeState(s, preset).autoAnswer };
}
