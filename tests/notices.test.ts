import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptedLicenses, isAccepted, licenseFile, main, npmComponents, renderNotices, standardText } from "../scripts/notices";

const repo = resolve(__dirname, "..");
const accepted = acceptedLicenses(readFileSync(join(repo, "src-tauri/about.toml"), "utf8"));

describe("accepted licenses", () => {
  it("come from about.toml, comments left out", () => {
    expect(accepted).toContain("MIT");
    expect(accepted).toContain("MPL-2.0");
    expect(accepted.some((l) => /GPL/.test(l))).toBe(false);
  });

  it("OR needs one part, AND needs all, unclear expressions are refused", () => {
    expect(isAccepted("MIT", accepted)).toBe(true);
    expect(isAccepted("(MPL-2.0 OR Apache-2.0)", accepted)).toBe(true);
    expect(isAccepted("GPL-3.0-only OR MIT", accepted)).toBe(true);
    expect(isAccepted("MIT AND GPL-3.0-only", accepted)).toBe(false);
    expect(isAccepted("AGPL-3.0-or-later", accepted)).toBe(false);
    expect(isAccepted("(MIT OR GPL-2.0) AND GPL-3.0", accepted)).toBe(false);
    expect(isAccepted("none", accepted)).toBe(false);
  });

  it("the packages in this repository's lock file pass", () => {
    expect(npmComponents(repo, accepted, "MIT text").length).toBeGreaterThan(3);
  });
});

it("prefers the license file named after the license", () => {
  expect(licenseFile(["README.md", "license-apache-2.0", "license-mit"], "MIT")).toBe("license-mit");
  expect(licenseFile(["LICENSE", "index.js"], "MIT")).toBe("LICENSE");
  expect(licenseFile(["index.js"], "MIT")).toBeUndefined();
});

it("fills the gap for the authors, without their e-mail addresses", () => {
  const text = "Copyright (c) <year> <copyright holders>";
  expect(standardText(text, "x", ["Ann <ann@example.com>", "Bo"])).toBe("Copyright (c) Ann, Bo");
  expect(standardText(text, "x")).toBe("Copyright (c) the x authors");
});

it("prints a shared license text once, under all its components", () => {
  const c = (name: string, text: string) => ({ name, version: "1.0.0", license: "MIT", url: `https://e.x/${name}`, text });
  const out = renderNotices([c("b", "Same\r\n text"), c("a", "Same\ntext"), c("c", "Other")]);
  expect(out.match(/Same/g)).toHaveLength(1);
  expect(out.indexOf("- a 1.0.0 (MIT) https://e.x/a")).toBeLessThan(out.indexOf("- b 1.0.0"));
  expect(out).toContain("Other");
});

describe("the whole file", () => {
  let root: string;
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const crate = (name: string) => ({
    crate: { name, version: "1.0.0", authors: [], repository: `https://e.x/${name}`, manifest_path: join(root, "crates", name, "Cargo.toml") },
  });
  const run = (license: string) => {
    put("package-lock.json", JSON.stringify({ packages: { "": {}, "node_modules/page": { version: "2.0.0", license }, "node_modules/tool": { version: "1.0.0", dev: true, license: "GPL-3.0" } } }));
    return main([join(root, "about.json")], root);
  };

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    root = mkdtempSync(join(tmpdir(), "notices-"));
    put("src-tauri/about.toml", 'accepted = [\n    "MIT",\n    "ISC",\n]\n');
    put("src-tauri/licenses/webview2-loader-LICENSE.txt", "WebView2 terms");
    put("src-tauri/licenses/vulkan-loader-LICENSE.txt", "Vulkan terms");
    put("crates/windows/license-mit", "Copyright Microsoft");
    put("crates/whisper/cpp/LICENSE", "Copyright ggml");
    const generic = "Copyright (c) <year> <copyright holders>";
    put("about.json", JSON.stringify({
      licenses: [
        { id: "Apache-2.0", text: "Apache terms", source_path: null, used_by: [crate("ferrous-opencc")] },
        { id: "MIT", text: generic, source_path: null, used_by: [crate("windows"), crate("whisper")] },
        { id: "PolyForm-Noncommercial-1.0.0", text: "ours", source_path: null, used_by: [crate("overlay-core")] },
      ],
    }));
  });
  afterEach(() => {
    rmSync(root, { recursive: true });
    vi.restoreAllMocks();
  });

  it("has crates, code inside crates, shipped DLLs and npm packages, but not the app itself", () => {
    expect(run("MIT")).toBe(0);
    const out = readFileSync(join(root, "src-tauri/licenses/THIRD-PARTY-NOTICES.txt"), "utf8");
    for (const part of ["Copyright Microsoft", "Copyright (c) the whisper authors", "whisper, cpp 1.0.0", "Copyright ggml", "WebView2 terms", "vulkan-1.dll", "OpenCC dictionaries", "page 2.0.0", "the page authors"]) {
      expect(out).toContain(part);
    }
    expect(out).not.toContain("ours");
    expect(out).not.toContain("tool 1.0.0");
  });

  it("fails on a license that is not accepted, or one without its text", () => {
    expect(() => run("GPL-3.0-only")).toThrow("node_modules/page (GPL-3.0-only)");
    expect(() => run("ISC")).toThrow("no license text");
  });

  it("fails when a component written down by hand left the build", () => {
    put("about.json", JSON.stringify({ licenses: [] }));
    expect(() => run("MIT")).toThrow("ferrous-opencc is not in the build");
  });
});
