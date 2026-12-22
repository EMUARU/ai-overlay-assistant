// Compact mode (#17, UX §3.4): one line with the point of the answer.

import { parseHeading } from "./codingLayout";

/**
 * The first line worth reading aloud: headings, code and Markdown marks are
 * skipped. Safe on a half-streamed answer.
 */
export function headline(markdown: string): string {
  let fenced = false;
  for (const raw of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = parseHeading(raw);
    // "**思路**：先排序" carries text; "### 思路" does not. A bold sentence is no heading.
    const line = heading ? heading.rest : /^\s*#{1,6}\s/.test(raw) ? "" : raw;
    const text = line
      .replace(/^\s*(?:>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|`/g, "")
      .replace(/^[#>*\-\s|:]+$/, "")
      .trim();
    if (text) return text;
  }
  return "";
}

export type Light = "idle" | "listening" | "busy" | "error";

export interface CompactInput {
  answer: string;
  /** An answer is being written. */
  running: boolean;
  listening: boolean;
  /** Loading, restarting or reconnecting: what to say about it. */
  waiting: string;
  /** Text of the error on screen; empty = none. */
  error: string;
  stealth: boolean;
  /** Clicks pass through, so ⤢ does nothing: say why. */
  clickThrough: boolean;
}

export interface CompactView {
  light: Light;
  /** Said in words next to the light, never by its color alone; empty when all is well. */
  state: string;
  /** For a screen reader: always says the state. */
  label: string;
  line: string;
}

export function compactView(i: CompactInput): CompactView {
  const light: Light = i.error ? "error" : i.waiting || i.running ? "busy" : i.listening ? "listening" : "idle";
  const words = i.error ? "有錯誤" : i.waiting || (i.running ? "回答中" : i.listening ? "聆聽中" : "未聆聽");
  const quiet = light === "listening" || (light === "busy" && !i.waiting);
  const exposed = i.stealth ? "" : "⚠ 未隱身";
  const through = i.clickThrough ? "滑鼠穿透中" : "";
  return {
    light,
    state: [exposed, through, quiet ? "" : words].filter(Boolean).join(" · "),
    label: [words, exposed, through].filter(Boolean).join("，"),
    // The banner is not shown in compact mode: its text goes here until it is closed.
    line: (!i.running && i.error) || headline(i.answer) || (i.running ? "思考中…" : "還沒有回答"),
  };
}
