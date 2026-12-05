/**
 * Release helpers, run by CI and the release workflow (Node 22 strips the types):
 *
 *   node scripts/release.ts check [vX.Y.Z]   versions agree (and match the tag)
 *   node scripts/release.ts notes X.Y.Z      print that version's CHANGELOG section
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface Versions {
  "package.json": string;
  "src-tauri/Cargo.toml": string;
  "src-tauri/tauri.conf.json": string;
}

export function readVersions(root: string): Versions {
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const cargo = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(read("src-tauri/Cargo.toml"))?.[1] ?? "";
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "src-tauri/Cargo.toml": cargo,
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  };
}

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Problems with the versions; empty when they agree (and match `tag`, if given). */
export function checkVersions(v: Versions, tag?: string): string[] {
  const errors: string[] = [];
  const values = Object.values(v);
  for (const [file, version] of Object.entries(v)) {
    if (!SEMVER.test(version)) errors.push(`${file}: "${version}" is not MAJOR.MINOR.PATCH`);
  }
  if (new Set(values).size > 1) {
    errors.push(`versions differ: ${Object.entries(v).map(([f, x]) => `${f}=${x}`).join(", ")}`);
  }
  if (tag !== undefined && tag !== `v${values[0]}`) {
    errors.push(`tag ${tag} does not match version ${values[0]} (expected v${values[0]})`);
  }
  return errors;
}

/** The body of `## [version] - date` in a Keep a Changelog file. */
export function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}`);
  let end = lines.findIndex((l, i) => i > start && (l.startsWith("## ") || /^\[[^\]]+\]:/.test(l)));
  if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end).join("\n").trim();
  if (!body) throw new Error(`CHANGELOG.md section ${version} is empty`);
  return body;
}

function main(args: string[]): number {
  const root = join(import.meta.dirname, "..");
  const [cmd, arg] = args;
  if (cmd === "check") {
    const errors = checkVersions(readVersions(root), arg);
    if (arg) {
      try {
        releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), arg.replace(/^v/, ""));
      } catch (e) {
        errors.push(String((e as Error).message));
      }
    }
    for (const e of errors) console.error(`error: ${e}`);
    if (!errors.length) console.log(`versions OK: ${Object.values(readVersions(root))[0]}`);
    return errors.length ? 1 : 0;
  }
  if (cmd === "notes" && arg) {
    console.log(releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), arg.replace(/^v/, "")));
    return 0;
  }
  console.error("usage: node scripts/release.ts check [vX.Y.Z] | notes X.Y.Z");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
