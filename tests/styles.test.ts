// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom does not apply stylesheets, so DOM tests only see the hidden
// attribute. A rule like `.banner { display: flex }` would still show the
// element in the real app (the stuck "loading Whisper" banner). Guard it here.
describe("styles.css", () => {
  const css = readFileSync(resolve(__dirname, "../src/styles.css"), "utf8");

  it("lets the hidden attribute win over any display rule", () => {
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
  });

  it("the hidden attribute really hides a flex banner once the stylesheet applies", () => {
    document.head.innerHTML = `<style>${css}</style>`;
    document.body.innerHTML = `<div id="banner" class="banner info" hidden>x</div>`;
    expect(getComputedStyle(document.getElementById("banner")!).display).toBe("none");
  });
});
