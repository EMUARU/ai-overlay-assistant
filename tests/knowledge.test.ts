// @vitest-environment jsdom
// Knowledge base files in Settings (#51).
import { describe, expect, it, vi } from "vitest";
import type { Backend } from "../src/api";
import { fileSize } from "../src/knowledge";
import type { KnowledgeDoc } from "../src/types";
import { setup } from "./appHarness";

const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;

function memoryLibrary(initial: KnowledgeDoc[] = []) {
  let docs = [...initial];
  const lib: Partial<Backend> = {
    knowledgeList: vi.fn(async () => [...docs]),
    knowledgeAdd: vi.fn(async (name: string, bytes: Uint8Array) => {
      if (name.startsWith("scan")) throw "這個 PDF 看起來是掃描的圖片"; // Tauri rejects with a string
      const doc = { id: name, name, size: bytes.length, passages: 1, truncated: name.startsWith("long") };
      docs = [...docs.filter((d) => d.name !== name), doc];
      return doc;
    }),
    knowledgeRemove: vi.fn(async (id: string) => {
      docs = docs.filter((d) => d.id !== id);
    }),
  };
  return lib;
}

const rows = () => [...document.querySelectorAll("#kb-list li")].map((li) => li.textContent);
function pick(files: File[]) {
  Object.defineProperty($("#kb-file"), "files", { configurable: true, value: files });
  $("#kb-file").dispatchEvent(new Event("change"));
}

describe("knowledge base in Settings", () => {
  it("adds several files, lists name and size, and sends nothing to Claude", async () => {
    const lib = memoryLibrary();
    const { app, requests, backend } = await setup(lib);
    await app.openSettings();
    await vi.waitFor(() => expect(rows()[0]).toContain("還沒有檔案"));
    pick([new File(["# 專案\n結帳系統"], "專案筆記.md"), new File(["x".repeat(3000)], "long.txt")]);
    await vi.waitFor(() => expect($("#kb-status").textContent).toContain("已加入「專案筆記.md」、「long.txt」（太長"));
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).toContain("long.txt3 KB");
    expect(requests).toHaveLength(0);
    // Not a setting: works at once, without 儲存.
    expect(backend.saveSettings).not.toHaveBeenCalled();
  });

  it("says when a file took the place of one with the same name", async () => {
    const { app } = await setup(memoryLibrary([{ id: "a.txt", name: "a.txt", size: 1, passages: 1, truncated: false }]));
    await app.openSettings();
    await vi.waitFor(() => expect(rows()[0]).toContain("a.txt"));
    pick([new File(["new"], "a.txt"), new File(["b"], "b.txt"), new File(["b2"], "b.txt")]);
    await vi.waitFor(() => expect($("#kb-status").textContent).toBe("已加入「b.txt」。已取代同名的「a.txt」、「b.txt」"));
    expect(rows()).toHaveLength(2);
  });

  it("a file that cannot be read does not stop the others", async () => {
    const { app } = await setup(memoryLibrary());
    await app.openSettings();
    pick([new File(["%PDF"], "scan.pdf"), new File(["x"], "photo.png"), new File(["ok"], "a.txt")]);
    await vi.waitFor(() => expect($("#kb-status").textContent).toContain("已加入「a.txt」"));
    const status = $("#kb-status").textContent!;
    expect(status).toContain("「scan.pdf」：這個 PDF 看起來是掃描的圖片");
    expect(status).toContain("「photo.png」：只支援");
    expect($("#kb-status").classList.contains("error")).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(($("#kb-add") as HTMLButtonElement).disabled).toBe(false);
  });

  it("refuses huge files without reading them", async () => {
    const lib = memoryLibrary();
    const { app } = await setup(lib);
    const file = new File(["x"], "big.txt");
    Object.defineProperty(file, "size", { value: 21 * 1024 * 1024 });
    await app.knowledge.add([file]);
    expect($("#kb-status").textContent).toContain("檔案超過 20 MB");
    expect(lib.knowledgeAdd).not.toHaveBeenCalled();
  });

  it("removes a file; its name is shown as text, never as HTML", async () => {
    const name = "<img src=x onerror=alert(1)>.md";
    const lib = memoryLibrary([{ id: "abc", name, size: 10, passages: 1, truncated: false }]);
    const { app } = await setup(lib);
    await app.openSettings();
    await vi.waitFor(() => expect($(".kb-name")?.textContent).toBe(name));
    expect($("#kb-list img")).toBeNull();
    $("#kb-list button").click();
    await vi.waitFor(() => expect(rows()[0]).toContain("還沒有檔案"));
    expect(lib.knowledgeRemove).toHaveBeenCalledWith("abc");
  });

  it("sizes", () => {
    expect([12, 2048, 1572864].map(fileSize)).toEqual(["12 B", "2 KB", "1.5 MB"]);
  });
});
