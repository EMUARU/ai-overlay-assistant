/** Puts an imported resume / job description into the background text (#16). */

export type ImportKind = "resume" | "job";

export const IMPORT_LABEL: Record<ImportKind, string> = { resume: "履歷", job: "職缺" };
/** Same limit as settings.rs validation of userContext. */
export const MAX_CONTEXT_CHARS = 50_000;
export const IMPORT_ACCEPT = ".pdf,.docx,.txt,.md";

/** Bigger files are refused before they are read; same limit as document.rs. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

const HEADER = /^【(履歷|職缺)：[^】\n]*】$/;
const END = /^【(履歷|職缺)結束】$/;

/**
 * Adds the file's text between a 【履歷：name】 and a 【履歷結束】 line (職缺
 * for a job description). Importing the same kind again replaces what is
 * between those lines, so an updated resume doesn't leave two copies, and
 * nothing else: text typed before, after or between the blocks is kept. If
 * the user deleted the end line, the old text can't be told from their own,
 * so it stays and the new block is added.
 */
export function mergeImported(context: string, kind: ImportKind, fileName: string, text: string): string {
  const label = IMPORT_LABEL[kind];
  const name = fileName.replace(/[】\n]/g, "").trim() || "檔案";
  // A marker inside the file would end the block early.
  const body = text
    .split("\n")
    .filter((l) => !HEADER.test(l.trim()) && !END.test(l.trim()))
    .join("\n")
    .trim();
  const block = `【${label}：${name}】\n${body}\n【${label}結束】`;
  const lines = context.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (HEADER.exec(lines[i].trim())?.[1] === label) {
      const next = lines.findIndex((l, k) => k > i && (HEADER.test(l.trim()) || END.test(l.trim())));
      if (next >= 0 && END.exec(lines[next].trim())?.[1] === label) {
        if (at < 0) at = kept.length;
        i = next;
        continue;
      }
    }
    kept.push(lines[i]);
  }
  const trimEdges = (xs: string[]) => xs.join("\n").replace(/^\n+|\n+$/g, "");
  const before = trimEdges(at < 0 ? kept : kept.slice(0, at));
  const after = at < 0 ? "" : trimEdges(kept.slice(at));
  return [before, block, after].filter(Boolean).join("\n\n");
}

/** File extension (with dot, lower case) sent to the backend, or null when not accepted. */
export function importExtension(fileName: string): string | null {
  const m = /\.[^.]+$/.exec(fileName.toLowerCase());
  return m && IMPORT_ACCEPT.split(",").includes(m[0]) ? m[0] : null;
}
