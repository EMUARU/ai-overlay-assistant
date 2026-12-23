/**
 * Third-party license notices (#57), written into the installer by CI:
 *
 *   node scripts/notices.ts [cargo-about.json]
 *
 * Rust crates come from cargo-about (`src-tauri/about.toml` has the accepted
 * licenses; it fails on any other). npm packages come from the lock file and
 * are held to the same list. Without an argument it runs cargo-about itself.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** One shipped component and the license text it comes under. */
export interface Component {
  name: string;
  version: string;
  license: string;
  url: string;
  text: string;
}

interface Crate {
  name: string;
  version: string;
  authors: string[];
  repository: string | null;
  manifest_path: string;
}

export interface CargoAbout {
  licenses: { id: string; text: string; source_path: string | null; used_by: { crate: Crate }[] }[];
}

export function acceptedLicenses(aboutToml: string): string[] {
  const list = /^accepted\s*=\s*\[([\s\S]*?)^\]/m.exec(aboutToml)?.[1] ?? "";
  return [...list.replace(/#.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * Whether an SPDX expression can be met with the accepted licenses. Without
 * brackets around parts of it, AND binds tighter than OR; anything more
 * complicated is refused, to be looked at by a person.
 */
export function isAccepted(expression: string, accepted: string[]): boolean {
  const plain = expression.trim().replace(/^\(([^()]*)\)$/, "$1");
  return plain.split(/\s+OR\s+/).some((all) => all.split(/\s+AND\s+/).every((id) => accepted.includes(id)));
}

/** A package's own license file for `id`; the first one when none is named after it. */
export function licenseFile(names: string[], id: string): string | undefined {
  const files = names.filter((n) => /^(licen[cs]e|copying|unlicense)/i.test(n)).sort();
  const word = id.split("-")[0].toLowerCase();
  return files.find((n) => n.toLowerCase().includes(word)) ?? files[0];
}

function ownText(dir: string, id: string): string | undefined {
  const file = existsSync(dir) ? licenseFile(readdirSync(dir), id) : undefined;
  return file && readFileSync(join(dir, file), "utf8");
}

/** Standard text, with the authors named where it has a gap for them. */
export function standardText(text: string, name: string, authors: string[] = []): string {
  const holders = authors.map((a) => a.replace(/\s*<.*?>/, "")).join(", ") || `the ${name} authors`;
  return text.replace(/<year>\s*<(copyright holders|owner)>/gi, holders);
}

export function crateComponents(about: CargoAbout): Component[] {
  return about.licenses
    .filter((l) => !l.id.startsWith("PolyForm"))
    .flatMap((l) =>
      l.used_by.map(({ crate }) => ({
        name: crate.name,
        version: crate.version,
        license: l.id,
        url: crate.repository ?? `https://crates.io/crates/${crate.name}`,
        // cargo-about found no file (it misses `license-mit`): look again, so
        // that the copyright line is the real one.
        text: l.source_path ? l.text : (ownText(dirname(crate.manifest_path), l.id) ?? standardText(l.text, crate.name, crate.authors)),
      })),
    );
}

interface LockFile {
  packages: Record<string, { version: string; dev?: boolean; license?: string }>;
}

/** npm packages that end up in the page; throws when a license is not accepted. */
export function npmComponents(root: string, accepted: string[], mit: string): Component[] {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as LockFile;
  const shipped = Object.entries(lock.packages).filter(([path, p]) => path && !p.dev);
  const refused = shipped.filter(([, p]) => !isAccepted(p.license ?? "none", accepted));
  if (refused.length) {
    throw new Error(`license not accepted: ${refused.map(([path, p]) => `${path} (${p.license ?? "none"})`).join(", ")}`);
  }
  return shipped.map(([path, p]) => {
    const name = path.replace(/^.*node_modules\//, "");
    const license = p.license as string;
    const text = ownText(join(root, path), license.replace(/^\(/, ""));
    if (!text && license !== "MIT") throw new Error(`no license text in ${path} (${license})`);
    return {
      name,
      version: p.version,
      license,
      url: `https://www.npmjs.com/package/${name}`,
      text: text ?? standardText(mit, name),
    };
  });
}

/** Code by others copied into a crate, with its license file next to it (whisper.cpp...). */
export function nestedComponents(about: CargoAbout): Component[] {
  const crates = new Map(about.licenses.flatMap((l) => l.used_by.map(({ crate }) => [crate.manifest_path, crate] as const)));
  return [...crates.values()].flatMap((crate) => {
    const dir = dirname(crate.manifest_path);
    if (!existsSync(dir) || crate.repository === null) return [];
    return (readdirSync(dir, { recursive: true }) as string[])
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => /\/(licen[cs]e|copying)[^/]*$/i.test(f) && statSync(join(dir, f)).isFile())
      .map((f) => ({
        name: `${crate.name}, ${dirname(f)}`,
        version: crate.version,
        license: "text below",
        url: crate.repository as string,
        text: readFileSync(join(dir, f), "utf8"),
      }));
  });
}

/** Shipped code and data that no package manager lists with its license. */
export function bundledComponents(root: string, about: CargoAbout): Component[] {
  const licenses = (file: string) => readFileSync(join(root, "src-tauri/licenses", file), "utf8");
  const apache = about.licenses.find((l) => l.id === "Apache-2.0" && l.used_by.some((u) => u.crate.name === "ferrous-opencc"));
  if (!apache) throw new Error("ferrous-opencc is not in the build: update bundledComponents");
  return [
    {
      name: "Microsoft WebView2 Loader",
      version: "",
      license: "BSD-3-Clause",
      url: "https://www.nuget.org/packages/Microsoft.Web.WebView2",
      text: licenses("webview2-loader-LICENSE.txt"),
    },
    {
      name: "Vulkan Loader (vulkan-1.dll)",
      version: "",
      license: "Apache-2.0",
      url: "https://github.com/KhronosGroup/Vulkan-Loader",
      text: licenses("vulkan-loader-LICENSE.txt"),
    },
    {
      name: "OpenCC dictionaries (in ferrous-opencc)",
      version: "",
      license: "Apache-2.0",
      url: "https://github.com/BYVoid/OpenCC",
      text: apache.text,
    },
  ];
}

/** The file: every component, grouped under the license text they share. */
export function renderNotices(components: Component[]): string {
  const groups = new Map<string, { text: string; lines: Set<string> }>();
  const byName = [...components].sort((a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en"));
  for (const c of byName) {
    const text = c.text.replace(/\r\n?/g, "\n").trim();
    const key = text.replace(/\s+/g, " ");
    const group = groups.get(key) ?? { text, lines: new Set<string>() };
    group.lines.add(`- ${[c.name, c.version].filter(Boolean).join(" ")} (${c.license}) ${c.url}`);
    groups.set(key, group);
  }
  const rule = "=".repeat(78);
  return [
    "THIRD-PARTY NOTICES",
    "",
    "AI Overlay Assistant includes the components below. Each stays under its own",
    "license, printed after the components that use it. Their source code is at the",
    "addresses listed; they are used unmodified.",
    ...[...groups.values()].flatMap((g) => ["", rule, ...g.lines, "", g.text]),
    "",
  ].join("\n");
}

export function main(args: string[], root = join(import.meta.dirname, "..")): number {
  const tauri = join(root, "src-tauri");
  let json = args[0];
  if (!json) {
    // To a file: cargo-about refuses to write to a pipe under PowerShell.
    json = join(mkdtempSync(join(tmpdir(), "notices-")), "about.json");
    const about = ["about", "generate", "--features", "vulkan", "--format", "json", "-o", json];
    execFileSync("cargo", about, { cwd: tauri, stdio: "inherit" });
  }
  const about = JSON.parse(readFileSync(json, "utf8")) as CargoAbout;
  const mit = "MIT License\n\nCopyright (c) <year> <copyright holders>\n\n" + MIT_TERMS;
  const components = [
    ...bundledComponents(root, about),
    ...crateComponents(about),
    ...nestedComponents(about),
    ...npmComponents(root, acceptedLicenses(readFileSync(join(tauri, "about.toml"), "utf8")), mit),
  ];
  const out = join(tauri, "licenses/THIRD-PARTY-NOTICES.txt");
  writeFileSync(out, renderNotices(components));
  console.log(`${components.length} components -> ${out}`);
  return 0;
}

const MIT_TERMS = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
