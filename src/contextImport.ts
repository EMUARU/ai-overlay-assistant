/** Puts an imported resume / job description into the background text (#16). */

export type ImportKind = "resume" | "job";

export const IMPORT_LABEL: Record<ImportKind, string> = { resume: "履歷", job: "職缺" };
/** Same limit as settings.rs validation of userContext. */
export const MAX_CONTEXT_CHARS = 50_000;
export const IMPORT_ACCEPT = ".pdf,.docx,.txt,.md";

const HEADER = /^【(履歷|職缺)：[^】\n]*】$/;

/**
 * Adds the file's text under a 【履歷：name】 / 【職缺：name】 line. Importing
 * the same kind again replaces the earlier block (up to the next such line),
 * so re-importing an updated resume doesn't leave two copies. Anything the
 * user typed outside those blocks is kept.
 */
export function mergeImported(context: string, kind: ImportKind, fileName: string, text: string): string {
  const label = IMPORT_LABEL[kind];
  const name = fileName.replace(/[】\n]/g, "").trim() || "檔案";
  const block = `【${label}：${name}】\n${text.trim()}`;
  const lines = context.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let skipping = false;
  let at = -1;
  for (const line of lines) {
    const m = HEADER.exec(line.trim());
    if (m) skipping = m[1] === label;
    if (m && skipping && at < 0) at = kept.length;
    if (!skipping) kept.push(line);
  }
  const trimEdges = (xs: string[]) => xs.join("\n").replace(/^\n+|\n+$/g, "");
  if (at < 0) {
    const rest = trimEdges(kept);
    return rest ? `${rest}\n\n${block}` : block;
  }
  const before = trimEdges(kept.slice(0, at));
  const after = trimEdges(kept.slice(at));
  return [before, block, after].filter(Boolean).join("\n\n");
}

/** File extension (with dot, lower case) sent to the backend, or null when not accepted. */
export function importExtension(fileName: string): string | null {
  const m = /\.[^.]+$/.exec(fileName.toLowerCase());
  return m && IMPORT_ACCEPT.split(",").includes(m[0]) ? m[0] : null;
}
