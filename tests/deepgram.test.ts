import { describe, expect, it } from "vitest";
import { CUSTOM_MODEL, DEEPGRAM_MODELS, compatibilityWarning, deepgramSupports, modelChoice } from "../src/deepgram";

describe("deepgram model catalog", () => {
  it("knows which languages each model supports", () => {
    expect(deepgramSupports("nova-3", "zh-TW")).toBe(true);
    expect(deepgramSupports("nova-3", "multi")).toBe(true);
    expect(deepgramSupports("nova-2", "multi")).toBe(false);
    expect(deepgramSupports("nova-3-medical", "zh-TW")).toBe(false);
    expect(deepgramSupports("nova-3-medical", "multi")).toBe(true);
    expect(deepgramSupports("something-new", "zh-TW")).toBeUndefined();
  });

  it("nova-3 (the default) supports every language the form offers", () => {
    const nova3 = DEEPGRAM_MODELS.find((m) => m.id === "nova-3")!;
    for (const lang of ["zh-TW", "zh-CN", "en", "multi", "ja", "ko"]) expect(nova3.languages).toContain(lang);
  });

  it("splits a stored name into select choice and custom text", () => {
    expect(modelChoice("nova-2")).toEqual({ choice: "nova-2", custom: "" });
    expect(modelChoice("nova-3-general")).toEqual({ choice: CUSTOM_MODEL, custom: "nova-3-general" });
  });

  it("warns only for a known incompatible pair", () => {
    expect(compatibilityWarning("nova-2", "multi")).toContain("不支援");
    expect(compatibilityWarning("nova-3", "zh-TW")).toBe("");
    expect(compatibilityWarning("my-model", "zh-TW")).toBe("");
  });
});

describe("catalog mirror", () => {
  it("matches DEEPGRAM_MODELS in overlay-core settings.rs", async () => {
    const { readFileSync } = await import("node:fs");
    const rs = readFileSync(new URL("../src-tauri/crates/overlay-core/src/settings.rs", import.meta.url), "utf8");
    const block = rs.slice(rs.indexOf("pub const DEEPGRAM_MODELS"), rs.indexOf("];", rs.indexOf("pub const DEEPGRAM_MODELS")));
    const rows = [...block.matchAll(/\("([^"]+)", &\[([^\]]*)\]\)/g)].map((m) => ({
      id: m[1],
      languages: [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]),
    }));
    expect(rows).toEqual(DEEPGRAM_MODELS.map(({ id, languages }) => ({ id, languages: [...languages] })));
  });
});
