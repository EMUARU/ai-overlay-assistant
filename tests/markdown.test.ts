// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/markdown";

describe("renderMarkdown", () => {
  it("renders common markdown", () => {
    const html = renderMarkdown("**重點**\n\n- 一\n- 二\n\n```js\nlet a = 1;\n```");
    expect(html).toContain("<strong>重點</strong>");
    expect(html).toContain("<li>一</li>");
    expect(html).toContain("<code");
  });

  it("strips scripts, handlers and images from model output", () => {
    const html = renderMarkdown(
      '<script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">x</a><p onclick="x()">hi</p>',
    );
    expect(html).not.toMatch(/<script|onerror|onclick|javascript:|<img/i);
    expect(html).toContain("hi");
  });
});
