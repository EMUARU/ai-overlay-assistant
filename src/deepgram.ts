// Deepgram streaming models offered in the settings form, mirrored from
// DEEPGRAM_MODELS in overlay-core/src/settings.rs (keep the two in sync).

export interface DeepgramModel {
  id: string;
  label: string;
  languages: readonly string[];
}

export const DEEPGRAM_MODELS: readonly DeepgramModel[] = [
  { id: "nova-3", label: "nova-3（建議，最準）", languages: ["zh-TW", "zh-CN", "en", "multi", "ja", "ko"] },
  { id: "nova-2", label: "nova-2（舊版，不支援多語混合）", languages: ["zh-TW", "zh-CN", "en", "ja", "ko"] },
  { id: "nova-3-medical", label: "nova-3-medical（醫療用語，不支援中文）", languages: ["en", "multi"] },
];

/** Value of the model select that reveals the free-text field. */
export const CUSTOM_MODEL = "custom";

/** true/false for a known model, undefined for a custom name (not checked). */
export function deepgramSupports(model: string, language: string): boolean | undefined {
  return DEEPGRAM_MODELS.find((m) => m.id === model)?.languages.includes(language);
}

/** Split a stored model name into the select value and the custom text. */
export function modelChoice(model: string): { choice: string; custom: string } {
  return DEEPGRAM_MODELS.some((m) => m.id === model)
    ? { choice: model, custom: "" }
    : { choice: CUSTOM_MODEL, custom: model };
}

/** Warning shown under the select, or "" when the pair is fine or unknown. */
export function compatibilityWarning(model: string, language: string): string {
  return deepgramSupports(model, language) === false
    ? `${model} 不支援目前的語言，請改用 nova-3`
    : "";
}
