// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockContextMenu, installSelects, installTooltips } from "../src/inPagePopups";

const flush = () => vi.advanceTimersByTimeAsync(0);

/** A new document per test: the listeners live as long as it does. */
let frame: HTMLIFrameElement;
let doc: Document;
beforeEach(() => {
  vi.useFakeTimers();
  frame = document.createElement("iframe");
  document.body.append(frame);
  doc = frame.contentDocument!;
});
afterEach(() => {
  frame.remove();
  vi.useRealTimers();
});

const $ = <T extends HTMLElement = HTMLElement>(s: string) => doc.querySelector<T>(s)!;
const fire = (el: Element, type: string, init: object = {}) =>
  el.dispatchEvent(Object.assign(new (doc.defaultView as any).Event(type, { bubbles: true, cancelable: true }), init));

describe("installTooltips (#68)", () => {
  beforeEach(() => {
    doc.body.innerHTML = `
      <button id="text" title="說明">回答</button>
      <button id="empty" title="關閉"></button>
      <button id="named" aria-label="隱身" title="隱身：開"></button>`;
    installTooltips(doc);
  });

  it("leaves no title for the browser to show, and screen readers keep the text", async () => {
    expect(doc.querySelectorAll("[title]")).toHaveLength(0);
    expect($("#text").getAttribute("aria-description")).toBe("說明");
    expect($("#text").hasAttribute("aria-label")).toBe(false);
    expect($("#empty").getAttribute("aria-label")).toBe("關閉");
    expect($("#named").getAttribute("aria-label")).toBe("隱身");
    expect($("#named").getAttribute("aria-description")).toBe("隱身：開");
  });

  it("covers titles set or added later, such as links in an answer", async () => {
    $("#empty").title = "關閉（Esc）";
    $("#text").title = "";
    const box = doc.createElement("p");
    box.innerHTML = `<a href="#" title="連結提示">連結</a>`;
    doc.body.append(box);
    await flush();
    expect(doc.querySelectorAll("[title]")).toHaveLength(0);
    expect($("#empty").getAttribute("aria-label")).toBe("關閉（Esc）");
    expect($("#text").hasAttribute("data-tip")).toBe(false);
    expect($("#text").hasAttribute("aria-description")).toBe(false);
    expect($("a").dataset.tip).toBe("連結提示");
  });

  it("shows after a short hover, follows a changed text, hides on leaving or pressing", async () => {
    const tip = $("#tooltip");
    fire($("#text"), "pointerover");
    await vi.advanceTimersByTimeAsync(499);
    expect(tip.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("說明");
    $("#text").title = "新的說明";
    await flush();
    expect(tip.textContent).toBe("新的說明");
    fire(doc.body, "pointerover");
    expect(tip.hidden).toBe(true);
    fire($("#text"), "pointerover");
    fire($("#text"), "pointerdown");
    await vi.advanceTimersByTimeAsync(1000);
    expect(tip.hidden).toBe(true);
  });

  it("hides when its element disappears", async () => {
    fire($("#text"), "pointerover");
    await vi.advanceTimersByTimeAsync(500);
    $("#text").remove();
    await flush();
    expect($("#tooltip").hidden).toBe(true);
  });
});

describe("installSelects on a runtime without base-select (#68)", () => {
  const list = () => $<HTMLSelectElement>("select");
  beforeEach(() => {
    doc.body.innerHTML = `<select>${"<option>x</option>".repeat(12)}</select>`;
  });

  it("does nothing where the stylesheet can draw the list", () => {
    installSelects(doc, true);
    expect(fire(list(), "mousedown")).toBe(true); // not prevented
    expect(list().hasAttribute("size")).toBe(false);
  });

  it.each([
    ["mousedown", {}],
    ["keydown", { key: " " }],
    ["keydown", { key: "ArrowDown", altKey: true }],
  ])("%s %j unfolds in place instead of opening a window", async (type, init) => {
    installSelects(doc, false);
    expect(fire(list(), type, init)).toBe(false); // the native list is prevented
    expect(list().size).toBe(8);
    await flush();
    fire(list(), "keydown", { key: "ArrowDown" });
    expect(list().size).toBe(8);
    fire(list(), "keydown", { key: "Enter" });
    expect(list().hasAttribute("size")).toBe(false);
  });

  it("closes after a click on an option or when focus leaves", async () => {
    installSelects(doc, false);
    for (const type of ["click", "blur"]) {
      fire(list(), "mousedown");
      await flush();
      fire(list(), type);
      expect(list().hasAttribute("size")).toBe(false);
    }
  });
});

it("the right-click menu does not open (#68)", () => {
  blockContextMenu(doc);
  expect(fire(doc.body, "contextmenu")).toBe(false);
});
