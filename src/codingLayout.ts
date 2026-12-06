// Technical-interview answer layout (UX §9.2c): split an answer into the
// fixed sections the coding prompt asks for (approach, code, complexity,
// tests; or problem + fix when the user's own code is on screen). Anything
// else is shown as plain Markdown.

export type SectionKey = "approach" | "code" | "complexity" | "tests" | "problem" | "fix";

export interface Section {
  key: SectionKey;
  /** The heading as written, e.g. "改成（取代第 4–5 行）". */
  title: string;
  /** Markdown under the heading. */
  body: string;
}

/** Heading names, Chinese as the prompt asks and English in case the model translates. */
const NAMES: [RegExp, SectionKey][] = [
  [/^(思路|approach|idea)$/i, "approach"],
  [/^(程式碼|code|solution)$/i, "code"],
  [/^(複雜度|complexity)$/i, "complexity"],
  [/^(測試|tests?|test cases)$/i, "tests"],
  [/^(問題|problem|issue|bug)$/i, "problem"],
  [/^(改成|fix|change)$/i, "fix"],
];

/** Shown above each section (grey small text, UX §9.2c). */
export const SECTION_LABEL: Record<SectionKey, string> = {
  approach: "思路",
  code: "程式碼",
  complexity: "複雜度",
  tests: "測試",
  problem: "問題",
  fix: "改成",
};

/** Sections the user reads out (left column when wide); the rest is code to type. */
export const SPOKEN: readonly SectionKey[] = ["approach", "complexity", "tests", "problem"];

interface Heading {
  key: SectionKey;
  title: string;
  /** Text after "**思路**：" on the same line, if any. */
  rest: string;
}

/**
 * A heading line: "### 思路", "思路" in bold, optionally with a note in
 * brackets ("改成（取代第 4–5 行）") and a trailing colon.
 */
export function parseHeading(line: string): Heading | null {
  const t = line.trim();
  let m = /^#{1,6}\s*(?:\*\*)?(.+?)(?:\*\*)?\s*[:：]?\s*$/.exec(t);
  let rest = "";
  if (!m) {
    m = /^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/.exec(t);
    if (!m) return null;
    rest = m[2] ?? "";
  }
  const title = m[1].replace(/[:：]$/, "").trim();
  const name = title.replace(/\s*[（(].*[)）]\s*$/, "").trim();
  for (const [re, key] of NAMES) if (re.test(name)) return { key, title, rest };
  return null;
}

export type Layout = "sections" | "markdown";

/**
 * Decide the layout from the first line, once it is complete (UX §9.2c):
 * null while streaming and the first line is still arriving. A first line
 * that is not a heading means plain Markdown for the whole answer.
 */
export function decideLayout(text: string, complete: boolean): Layout | null {
  const start = text.replace(/^\s+/, "");
  if (!start) return complete ? "markdown" : null;
  const nl = start.indexOf("\n");
  if (nl < 0 && !complete) return null;
  const first = nl < 0 ? start : start.slice(0, nl);
  return parseHeading(first) ? "sections" : "markdown";
}

/** Split the answer at heading lines (outside code fences). Text before the first heading is dropped. */
export function splitSections(text: string): Section[] {
  const out: Section[] = [];
  let fence = false;
  let current: Section | null = null;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : parseHeading(line);
    if (h) {
      current = { key: h.key, title: h.title, body: h.rest ? `${h.rest}\n` : "" };
      out.push(current);
    } else if (current) {
      current.body += `${line}\n`;
    }
  }
  for (const s of out) s.body = s.body.replace(/\s+$/, "");
  return out;
}

/** Lines a diff adds, without the "+" marker: what "複製新的行" copies. */
export function addedLines(diff: string): string {
  const added = diff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1));
  // Not a +/- diff after all: copy the whole block rather than nothing.
  return added.length ? added.join("\n") : diff.replace(/\n$/, "");
}

/** Class of one diff line; "+++" / "---" file headers are context. */
export function diffLineKind(line: string): "add" | "del" | "ctx" {
  if (line.startsWith("+++") || line.startsWith("---")) return "ctx";
  return line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
}
