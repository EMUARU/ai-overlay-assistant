// Which knowledge base passages an answer used (#53). The model names them in
// a last line of its own, which is taken out before anything is shown.

import type { Snippet } from "./types";

/** Added to the request only when the user wants the list. */
export const SOURCES_RULE =
  "有用到 <knowledge> 的段落時，全部寫完後另起最後一行，只寫 [資料: 編號]，例如 [資料: 1, 3]；沒有用到就不要寫這一行。其他地方不要標編號，也不要提到資料來源。";

/**
 * The last line, also while only part of it has arrived ("[資", "[資料: 1"),
 * and worded a little differently ("[資料：第 1 段、第 3 段]", "[資料: 1-3]").
 */
const LAST_LINE = /(?:^|\n)[ \t]*[[［](?:資(?:料(?:[ \t]*[:：][ \t\d,，、和第段~～–至-]*[\]］]?)?)?)?[ \t]*\s*$/;

/** The numbers of the line; "1-3" means 1, 2 and 3. */
function numbers(line: string): number[] {
  return [...line.matchAll(/(\d+)(?:[ \t段]*[~～–至-][ \t第]*(\d+))?/g)].flatMap((m) => {
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    // Only a handful of passages is ever sent: a longer range is a mistake.
    if (to < from || to - from > 20) return [from, to];
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
}

export function splitSources(text: string): { text: string; ids: number[] } {
  const m = LAST_LINE.exec(text);
  if (!m) return { text, ids: [] };
  return { text: text.slice(0, m.index).trimEnd(), ids: numbers(m[0]) };
}

/** The passages with these numbers (as in the prompt, from 1), each once; numbers never sent are ignored. */
export function cited(ids: readonly number[], sent: readonly Snippet[]): Snippet[] {
  return [...new Set(ids)].flatMap((id) => sent[id - 1] ?? []);
}

/** "專案筆記.md › 專案 › 結帳（第 2 段）" */
export function sourceLabel(s: Snippet): string {
  return `${s.name}${s.heading ? ` › ${s.heading}` : ""}（第 ${s.passage} 段）`;
}

/** Part of the report after the meeting: files whose passages went with the answers. */
export function reportSources(sent: readonly Snippet[]): string {
  const files = new Map<string, Set<number>>();
  for (const s of sent) files.set(s.name, (files.get(s.name) ?? new Set()).add(s.passage));
  if (!files.size) return "";
  // File names are data: no Markdown in them.
  const plain = (name: string) => name.replace(/[\\`*_[\]<>#|]/g, "\\$&");
  const rows = [...files].map(([name, passages]) => `- ${plain(name)}：第 ${[...passages].sort((a, b) => a - b).join("、")} 段`);
  return ["", "", "## 這場給 AI 參考過的資料", ...rows].join("\n");
}
