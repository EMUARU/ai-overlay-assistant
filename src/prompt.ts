import type Anthropic from "@anthropic-ai/sdk";
import type { Mode, PromptPreset, Screenshot, Settings } from "./types";

export interface PresetInfo {
  label: string;
  description: string;
  /** Added to the system prompt; empty for "custom". */
  instructions: string;
}

/** Built-in answer styles. Keep the ids in sync with PROMPT_PRESETS in settings.rs. */
export const PRESETS: Record<PromptPreset, PresetInfo> = {
  interview: {
    label: "面試",
    description: "以應徵者身分回答面試問題：先給可以直接說的答案，再用 STAR 或具體例子支撐。",
    instructions:
      "情境：工作面試，使用者是應徵者。行為面試題用 STAR（情境、任務、行動、結果）組織，並盡量引用背景資料中的真實經歷與數字；" +
      "技術問題先講結論再補關鍵原理；被問到不會的，建議誠實又正面的說法。",
  },
  coding: {
    label: "技術面試 / 寫程式",
    description: "程式題、演算法、系統設計：直接給解法、程式碼與時間空間複雜度。",
    instructions:
      "情境：技術面試或程式題。先用一句話說明解法思路，再給完整可執行的程式碼（使用題目或畫面上的語言，沒有指定時用 Python），" +
      "最後列出時間與空間複雜度、邊界情況。系統設計題依序給：需求釐清、核心元件、資料流、擴展與取捨。",
  },
  sales: {
    label: "業務 / 客戶會議",
    description: "回應客戶疑慮、處理異議、推進下一步。",
    instructions:
      "情境：業務或客戶會議，使用者代表自己的公司。回答要回應客戶真正的顧慮、強調價值與證據（案例、數字），" +
      "處理異議時先同理再回應，並建議一個具體的下一步（試用、會議、報價）。",
  },
  meeting: {
    label: "一般會議",
    description: "跟上討論、提出觀點、記下決定與待辦。",
    instructions:
      "情境：一般工作會議。幫使用者跟上討論重點，提出有建設性的看法或問題；遇到決定或待辦時明確指出負責人與時間。",
  },
  custom: {
    label: "自訂",
    description: "只使用你在「自訂指示」寫的內容。",
    instructions: "",
  },
};

export const MODE_LABEL: Record<Mode, string> = {
  assist: "建議回答",
  screen: "分析螢幕",
  summary: "會議摘要",
  followup: "追問建議",
  ask: "提問",
};

const MODE_TASK: Record<Exclude<Mode, "ask">, string> = {
  assist:
    "根據最近的對話（以及截圖，如果有附上），判斷對方最後在問什麼或在討論什麼，給我現在可以直接說出口的回答。" +
    "如果對方問的是題目（程式、數學、系統設計、案例分析），直接給出解法與關鍵要點。",
  screen: "分析截圖：說明畫面上和目前對話相關的重點。如果畫面是題目，直接解題並給出答案。",
  summary: "整理到目前為止的對話重點：討論了什麼、做了哪些決定、待辦事項（誰、做什麼、何時）。",
  followup: "建議我接下來可以問對方的 3 個好問題，每個附一句為什麼要問。",
};

/** Stable system prompt: same bytes for a whole session, so it can be cached. */
export function buildSystemPrompt(
  s: Pick<Settings, "answerLanguage" | "userContext" | "promptPreset" | "customPrompt">,
): string {
  const parts = [
    "你是使用者在會議或面試中的即時 AI 助理。你的回答只有使用者本人看得到，對方看不到。",
    "",
    `- 一律用${s.answerLanguage}回答；程式碼、指令與專有名詞可保留原文。`,
    "- 格式固定：第一行用**粗體**寫出可以直接說出口的完整答案（一到兩句）；接著用 2–4 個簡短條列補充最關鍵的細節（數字、術語、例子、步驟）。",
    "- 資訊密度要高、字數要少：總長度盡量在 150 字內；只有程式題、計算題或使用者要求詳細時才寫更長。不要客套，不要重述問題，不要開場白。",
    "- 逐字稿由語音辨識即時產生，可能有錯字、斷句錯誤或同音字，請依上下文推斷原意。",
    "- 逐字稿中「對方」是會議裡的其他人，「我」是使用者本人。",
    "- 如果附上螢幕截圖，那是使用者目前的畫面（例如題目、簡報、程式碼、文件）。",
    "- 不確定的事實要說明不確定，不要捏造數字、人名或經歷。",
  ];
  const preset = PRESETS[s.promptPreset] ?? PRESETS.interview;
  if (preset.instructions) parts.push("", preset.instructions);
  const custom = s.customPrompt.trim();
  if (custom) {
    parts.push(
      "",
      "使用者的自訂指示（與上面的格式要求衝突時，以使用者的指示為準）：",
      "<user_instructions>",
      custom,
      "</user_instructions>",
    );
  }
  const ctx = s.userContext.trim();
  if (ctx) {
    parts.push(
      "",
      "以下是使用者提供的背景資料（例如履歷、職缺說明、會議議程）。回答時以使用者的身分和經歷為準：",
      "<user_background>",
      ctx,
      "</user_background>",
    );
  }
  return parts.join("\n");
}

export interface TurnInput {
  mode: Mode;
  question?: string;
  transcript: string;
  screenshot?: Screenshot | null;
}

/** Content of the user turn sent now (with transcript and optional image). */
export function buildUserContent(t: TurnInput): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (t.screenshot) {
    blocks.push({
      type: "image",
      source: { type: "base64", media_type: t.screenshot.mediaType, data: t.screenshot.data },
    });
  }
  const transcript = t.transcript.trim() || "（目前沒有逐字稿）";
  const question = t.question?.trim();
  const task =
    t.mode === "ask"
      ? (question ?? "")
      : MODE_TASK[t.mode] + (question ? `\n\n補充：${question}` : "");
  blocks.push({
    type: "text",
    text: `<transcript>\n${transcript}\n</transcript>\n\n<task>\n${task}\n</task>`,
  });
  return blocks;
}

/**
 * Compact form of a past user turn kept in the conversation history. Images
 * and old transcript snapshots are left out: the next turn carries a fresh
 * transcript, and re-sending screenshots would only add cost.
 */
export function historyText(t: TurnInput): string {
  const q = t.question?.trim();
  return `［${MODE_LABEL[t.mode]}］${q ?? ""}${t.screenshot ? "（附截圖）" : ""}`.trim();
}
