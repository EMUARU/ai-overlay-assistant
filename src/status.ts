// One-line summary of what the app is running right now (#42): speech
// engine and model, where it runs, the Claude model, and the state.

import type { Settings, SttStatusPayload } from "./types";

const WHISPER_LABEL: Record<Settings["whisperModel"], string> = {
  base: "base",
  small: "small",
  "large-v3-turbo-q5": "large-v3-turbo",
};

const LLM_LABEL: Record<string, string> = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
};

const EFFORT_LABEL: Record<Settings["llmEffort"], string> = { low: "思考低", medium: "思考中", high: "思考高" };

const LANGUAGE_LABEL: Record<string, string> = {
  "zh-TW": "繁中",
  "zh-CN": "简中",
  en: "英文",
  multi: "多語",
  ja: "日文",
  ko: "韓文",
};

export type EngineState = "idle" | "loading" | "ready" | "reconnecting" | "error";

export interface StatusSummary {
  /** Short text shown in the status line. */
  text: string;
  /** Full details for the tooltip. */
  title: string;
  state: EngineState;
}

export function sttModelLabel(s: Settings): string {
  return s.sttEngine === "whisper" ? `Whisper ${WHISPER_LABEL[s.whisperModel] ?? s.whisperModel}` : `Deepgram ${s.deepgramModel}`;
}

export function llmLabel(s: Settings): string {
  return `${LLM_LABEL[s.llmModel] ?? s.llmModel} · ${EFFORT_LABEL[s.llmEffort]}`;
}

/**
 * @param stt latest status per speaker ("them" drives the summary)
 * @param loadingSecs seconds since listening started without a connection
 */
export function summarize(
  s: Settings,
  listening: boolean,
  stt: Partial<Record<string, SttStatusPayload>>,
  loadingSecs: number,
): StatusSummary {
  const model = sttModelLabel(s);
  const local = s.sttEngine === "whisper";
  const them = stt.them;
  let state: EngineState;
  let where = "";
  if (!listening) state = "idle";
  else if (!them) state = "loading";
  else if (them.state === "connected") state = "ready";
  else if (them.state === "reconnecting") state = "reconnecting";
  else state = "error";
  if (state === "ready") {
    // Whisper reports where it runs: "GPU：NVIDIA …" or "CPU（8 執行緒）".
    where = local ? (them!.message.startsWith("GPU") ? "GPU" : "CPU") : "雲端";
  }
  const stage: Record<EngineState, string> = {
    idle: "未聆聽",
    loading: local ? `載入模型中… ${loadingSecs} 秒` : `連線中… ${loadingSecs} 秒`,
    ready: where,
    reconnecting: "重新連線中",
    error: "語音辨識有問題",
  };
  const speech = `${model} · ${stage[state]}`;
  const text = `🎙 ${speech}　🤖 ${llmLabel(s)}　${LANGUAGE_LABEL[s.sttLanguage] ?? s.sttLanguage}`;
  const details = [
    `語音辨識：${model}${local ? (s.whisperGpu ? "（允許 GPU）" : "（只用 CPU）") : ""}`,
    them?.message ? `執行位置 / 狀態：${them.message}` : "",
    `AI 回答：${llmLabel(s)}`,
    `語言：${LANGUAGE_LABEL[s.sttLanguage] ?? s.sttLanguage}`,
    "點一下打開設定",
  ].filter(Boolean);
  return { text, title: details.join("\n"), state };
}
