import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkVersions, readVersions, releaseNotes } from "../scripts/release";

const v = (a: string, b = a, c = a) => ({
  "package.json": a,
  "src-tauri/Cargo.toml": b,
  "src-tauri/tauri.conf.json": c,
});

describe("checkVersions", () => {
  it("accepts matching versions and tag", () => {
    expect(checkVersions(v("0.2.0"), "v0.2.0")).toEqual([]);
    expect(checkVersions(v("0.2.0"))).toEqual([]);
  });

  it("reports mismatches", () => {
    expect(checkVersions(v("0.2.0", "0.1.0"))[0]).toContain("versions differ");
    expect(checkVersions(v("0.2.0"), "v0.3.0")[0]).toContain("does not match");
    expect(checkVersions(v("0.2"))).toHaveLength(3);
  });

  it("the repository's own versions agree", () => {
    expect(checkVersions(readVersions(resolve(__dirname, "..")))).toEqual([]);
  });
});

describe("releaseNotes", () => {
  const log = `# 版本紀錄

## [未發佈]

## [0.2.0] - 2026-12-06

### 新增
- A

## [0.1.0] - 2026-12-05

- B

[0.2.0]: https://example.com
`;

  it("extracts one version's section", () => {
    expect(releaseNotes(log, "0.2.0")).toBe("### 新增\n- A");
    expect(releaseNotes(log, "0.1.0")).toBe("- B");
  });

  it("fails on a missing or empty section", () => {
    expect(() => releaseNotes(log, "9.9.9")).toThrow("no section");
    expect(() => releaseNotes(log, "未發佈")).toThrow("empty");
  });
});
