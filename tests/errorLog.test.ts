// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { describeError, installErrorLog } from "../src/errorLog";

describe("describeError", () => {
  it("leaves out quoted text", () => {
    const e = new SyntaxError(`Unexpected token '你', "你好，我是王小明" is not valid JSON`);
    const text = describeError(e);
    expect(text).toContain("SyntaxError: Unexpected token");
    expect(text).toContain("is not valid JSON");
    expect(text).not.toContain("王小明");
    expect(text).not.toContain("你好");
  });

  it("says where it happened, not more than five places", () => {
    const e = new TypeError("x is undefined");
    e.stack = ["TypeError: x is undefined", ...Array.from({ length: 9 }, (_, i) => `    at f${i} (http://tauri.localhost/a.js:1:${i})`)].join("\n");
    const lines = describeError(e).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[1]).toBe("at f0 (http://tauri.localhost/a.js:1:0)");
  });

  it("keeps no line of a longer message", () => {
    const e = new Error("bad input\nwang@example.com\n at home with 王小明");
    e.stack = `Error: ${e.message}\n    at f (http://tauri.localhost/a.js:1:1)`;
    const lines = describeError(e).split("\n").slice(1);
    expect(lines).toEqual(["at f (http://tauri.localhost/a.js:1:1)"]);
  });

  it("does not print a thrown value: it could be anything", () => {
    expect(describeError("王小明的履歷")).toBe("not an Error: string");
    expect(describeError(undefined)).toBe("not an Error: undefined");
  });
});

describe("installErrorLog", () => {
  it("reports errors and rejections, and gives up after fifty", () => {
    const report = vi.fn(async (_: string) => {
      throw new Error("log is gone");
    });
    installErrorLog(window, report);
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("one") }));
    const rejected = Object.assign(new Event("unhandledrejection"), { reason: new Error("two") });
    window.dispatchEvent(rejected);
    expect(report.mock.calls.map(([t]) => t.split("\n")[0])).toEqual(["Error: one", "Error: two"]);
    for (let i = 0; i < 100; i++) window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }));
    expect(report).toHaveBeenCalledTimes(50);
  });
});
