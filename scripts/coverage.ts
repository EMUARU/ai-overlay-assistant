/**
 * Test coverage helpers, run by CI (Node 22 strips the types):
 *
 *   node scripts/coverage.ts frontend <coverage-summary.json>   table for the job summary
 *   node scripts/coverage.ts rust <cargo-llvm-cov.json>         same
 *   node scripts/coverage.ts badge                              write the README badge
 *
 * The first two exit 1 when a number is below `coverage-minimum.json`. The
 * badge shows those minimums, not the last run: CI keeps it true without an
 * external service or a job that may push to the repository.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type Part = "frontend" | "rust";
export type Minimum = Record<string, number>;
export interface Metric {
  percent: number;
  covered: number;
  total: number;
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const BADGE = join(HERE, "..", "docs", "media", "coverage.svg");

export function readMinimum(): Record<Part, Minimum> {
  return JSON.parse(readFileSync(join(HERE, "coverage-minimum.json"), "utf8"));
}

/** The totals of a vitest (istanbul) or a cargo-llvm-cov report. */
export function totals(part: Part, report: any): Record<string, Metric> {
  const all: Record<string, any> = part === "frontend" ? report.total : report.data[0].totals;
  const metric = (m: any): Metric => ({
    percent: (100 * m.covered) / (m.total ?? m.count),
    covered: m.covered,
    total: m.total ?? m.count,
  });
  return Object.fromEntries(Object.keys(readMinimum()[part]).map((k) => [k, metric(all[k])]));
}

/** What is below the minimum; empty when all is well. */
export function tooLow(found: Record<string, Metric>, minimum: Minimum): string[] {
  return Object.entries(minimum)
    .filter(([k, min]) => !(found[k]?.percent >= min))
    .map(([k, min]) => `${k}: ${found[k]?.percent.toFixed(2) ?? "no number"}% is below ${min}%`);
}

export function table(title: string, found: Record<string, Metric>, minimum: Minimum): string {
  const rows = Object.entries(minimum).map(([k, min]) => {
    const m = found[k];
    return `| ${k} | ${m.percent.toFixed(1)}% | ${min}% | ${m.covered} / ${m.total} |`;
  });
  return [`### ${title}`, "", "| | Coverage | Minimum | Covered |", "|---|---|---|---|", ...rows, ""].join("\n");
}

export function badge(minimum: Record<Part, Minimum>): string {
  const label = "coverage";
  const value = `frontend ≥ ${minimum.frontend.lines}% · Rust ≥ ${minimum.rust.lines}%`;
  // Verdana 11 px is about 6.6 px a character; textLength makes it fit exactly.
  const width = (s: string) => Math.round(s.length * 6.4);
  const [l, v] = [width(label) + 12, width(value) + 12];
  const text = (s: string, x: number, w: number) =>
    `<text x="${x}" y="14" textLength="${w}">${s}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${l + v}" height="20" role="img" aria-label="${label}: ${value}">
  <title>${label}: ${value}</title>
  <clipPath id="r"><rect width="${l + v}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)"><rect width="${l}" height="20" fill="#555"/><rect x="${l}" width="${v}" height="20" fill="#2f7d32"/></g>
  <g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    ${text(label, 6, l - 12)}
    ${text(value, l + 6, v - 12)}
  </g>
</svg>
`;
}

function main([command, file]: string[]): number {
  if (command === "badge") {
    writeFileSync(BADGE, badge(readMinimum()));
    return 0;
  }
  if ((command !== "frontend" && command !== "rust") || !file) {
    console.error("usage: coverage.ts frontend|rust <report.json>  |  coverage.ts badge");
    return 2;
  }
  const minimum = readMinimum()[command];
  const found = totals(command, JSON.parse(readFileSync(file, "utf8")));
  console.log(table(command === "rust" ? "Rust overlay-core (cargo llvm-cov)" : "Frontend (vitest)", found, minimum));
  const low = tooLow(found, minimum);
  for (const line of low) console.error(`::error::${command} coverage, ${line}`);
  return low.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
