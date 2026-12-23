/**
 * Long-run test of the installed app (#75), run by .github/workflows/soak.yml
 * on Windows:
 *
 *   node scripts/soak.ts <app.exe> <folder with 16 kHz WAV files> <minutes>
 *
 * The app listens to the files (src-tauri/src/soak.rs) while this measures its
 * memory from outside, WebView2 processes included. Prints a summary for the
 * job and exits 1 when memory keeps rising or recognition stops.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface Sample {
  minute: number;
  /** Private memory of the app and all its child processes. */
  mb: number;
  lines: number;
}

/** What the app writes (soak.rs). */
export interface Progress {
  lines: number;
  secondsSinceLine: number;
  longestGap: number;
  secondsSincePageSaved: number | null;
  starts: number;
  errors: string[];
}

/** The app is still filling caches in this part of the run. */
export const WARM_UP = 0.25;
/** Memory may differ this much between the quarter after the warm-up and the last one. */
export const MAX_GROWTH_MB = 60;
/** Someone speaks every few seconds; a slow CI machine needs up to a minute for a line. */
export const MAX_GAP_SECONDS = 120;

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};

/**
 * Medians, so one garbage collection does not decide. Growth in the first
 * quarter is not counted.
 */
export function growth(samples: Sample[]): { early: number; late: number } {
  const at = (from: number, to: number) => samples.slice(Math.floor(samples.length * from), Math.ceil(samples.length * to)).map((s) => s.mb);
  return { early: median(at(WARM_UP, 0.5)), late: median(at(0.75, 1)) };
}

/** Everything that went wrong; empty = passed. */
export function problems(samples: Sample[], p: Progress, crashed: boolean): string[] {
  const found: string[] = [];
  if (crashed) found.push("程式中途結束");
  if (samples.length < 8) return [...found, `只量到 ${samples.length} 次記憶體，不夠判斷`];
  const { early, late } = growth(samples);
  if (late - early > MAX_GROWTH_MB) found.push(`記憶體持續上升：${early.toFixed(0)} → ${late.toFixed(0)} MB（上限 +${MAX_GROWTH_MB} MB）`);
  if (p.lines === 0) found.push("沒有任何逐字稿");
  if (p.longestGap > MAX_GAP_SECONDS) found.push(`辨識停過 ${p.longestGap.toFixed(0)} 秒（上限 ${MAX_GAP_SECONDS} 秒）`);
  if (p.starts !== 1) found.push(`聆聽啟動了 ${p.starts} 次（應該是 1 次，多的是自動重啟）`);
  if (p.secondsSincePageSaved === null || p.secondsSincePageSaved > MAX_GAP_SECONDS) found.push("畫面沒有在更新（會議暫存檔太舊）");
  return found;
}

export function summary(samples: Sample[], p: Progress, found: string[]): string {
  // The chart gets too narrow to read with more points.
  const step = Math.max(1, Math.ceil(samples.length / 24));
  const shown = samples.filter((_, i) => i % step === 0 || i === samples.length - 1);
  const list = (f: (s: Sample) => string) => shown.map(f).join(", ");
  const g = samples.length ? growth(samples) : { early: NaN, late: NaN };
  return [
    `## 長時間測試：${found.length ? "沒通過" : "通過"}`,
    "",
    ...found.map((f) => `- ${f}`),
    ...(found.length ? [""] : []),
    "| 項目 | 結果 |",
    "|---|---|",
    `| 時間 | ${samples.at(-1)?.minute.toFixed(0) ?? 0} 分鐘 |`,
    `| 記憶體（含 WebView2），前半 → 最後四分之一 | ${g.early.toFixed(0)} → ${g.late.toFixed(0)} MB |`,
    `| 記憶體最高 | ${Math.max(...samples.map((s) => s.mb)).toFixed(0)} MB |`,
    `| 逐字稿 | ${p.lines} 句 |`,
    `| 最久沒有新逐字稿 | ${p.longestGap.toFixed(0)} 秒 |`,
    `| 引擎的錯誤與警告 | ${p.errors.length} 次（最多記 50 次） |`,
    "",
    "```mermaid",
    "xychart-beta",
    '  title "記憶體（MB）"',
    `  x-axis "分鐘" [${list((s) => s.minute.toFixed(0))}]`,
    '  y-axis "MB" 0 --> ' + Math.ceil(Math.max(...samples.map((s) => s.mb), 1) * 1.1),
    `  line [${list((s) => s.mb.toFixed(0))}]`,
    "```",
    "",
    ...(p.errors.length ? ["引擎的錯誤與警告（前 5 個）：", "", ...p.errors.slice(0, 5).map((e) => `- \`${e}\``), ""] : []),
  ].join("\n");
}

export interface Process {
  ProcessId: number;
  ParentProcessId: number;
  PrivatePageCount: number;
  /** Windows file time; null when Windows does not say. */
  Started: number | null;
}

/**
 * Private bytes of a process and everything it started, from a list of all
 * processes. Windows gives the number of an ended parent to new processes, so
 * one that is older than its "parent" is not a child (as in smoke_popups.rs).
 */
export function treeMb(all: Process[], root: number): number {
  const tree = new Set(all.filter((p) => p.ProcessId === root));
  // A Set also visits what is added on the way.
  for (const parent of tree) {
    for (const p of all) {
      const older = p.Started !== null && parent.Started !== null && p.Started < parent.Started;
      if (p.ParentProcessId === parent.ProcessId && !older) tree.add(p);
    }
  }
  return [...tree].reduce((sum, p) => sum + p.PrivatePageCount, 0) / 1024 / 1024;
}

function measure(pid: number): number {
  const started = "@{n='Started';e={if ($_.CreationDate) {$_.CreationDate.ToFileTimeUtc()}}}";
  const command = `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PrivatePageCount,${started} | ConvertTo-Json -Compress`;
  const out = execFileSync("powershell", ["-NoProfile", "-Command", command], { encoding: "utf8", maxBuffer: 1 << 24 });
  return treeMb(JSON.parse(out), pid);
}

export interface Run {
  samples: Sample[];
  progress: Progress;
  /** The app ended by itself before the time was up. */
  crashed: boolean;
}

/** Starts the app, measures it until the time is up, then ends it. */
export async function listen(command: string[], audio: string, minutes: number, memory = measure): Promise<Run> {
  const report = join(mkdtempSync(join(tmpdir(), "soak-")), "progress.json");
  let progress: Progress = { lines: 0, secondsSinceLine: 0, longestGap: 0, secondsSincePageSaved: null, starts: 0, errors: [] };
  const samples: Sample[] = [];
  const app = spawn(command[0], command.slice(1), { env: { ...process.env, OVERLAY_SOAK_AUDIO: audio, OVERLAY_SOAK_REPORT: report }, stdio: "ignore" });
  let ended = false;
  app.on("exit", () => (ended = true));
  app.on("error", () => (ended = true));
  const start = Date.now();
  const every = Math.min(60_000, (minutes * 60_000) / 40);
  while (!ended && Date.now() - start < minutes * 60_000) {
    await new Promise((r) => setTimeout(r, every));
    if (existsSync(report)) progress = JSON.parse(readFileSync(report, "utf8"));
    if (ended) break;
    samples.push({ minute: (Date.now() - start) / 60_000, mb: memory(app.pid!), lines: progress.lines });
    console.error(JSON.stringify(samples.at(-1)));
  }
  const crashed = ended;
  if (!crashed) app.kill();
  return { samples, progress, crashed };
}

async function main(exe: string, audio: string, minutes: number): Promise<void> {
  const { samples, progress, crashed } = await listen([exe], audio, minutes);
  const found = problems(samples, progress, crashed);
  writeFileSync("soak.csv", ["minute,mb,lines", ...samples.map((s) => `${s.minute.toFixed(2)},${s.mb.toFixed(1)},${s.lines}`)].join("\n") + "\n");
  console.log(summary(samples, progress, found));
  process.exitCode = found.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [exe, audio, minutes] = process.argv.slice(2);
  await main(exe, audio, Number(minutes));
}
