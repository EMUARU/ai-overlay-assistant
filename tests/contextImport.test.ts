import { describe, expect, it } from "vitest";
import { importExtension, mergeImported } from "../src/contextImport";

describe("mergeImported (#16)", () => {
  it("appends under a labelled line and keeps what the user typed", () => {
    expect(mergeImported("", "resume", "cv.pdf", "  後端工程師\n")).toBe("【履歷：cv.pdf】\n後端工程師\n【履歷結束】");
    expect(mergeImported("我想強調團隊合作\n", "job", "jd.docx", "資深工程師")).toBe(
      "我想強調團隊合作\n\n【職缺：jd.docx】\n資深工程師\n【職缺結束】",
    );
  });

  it("importing the same kind again replaces only that block, in place", () => {
    let ctx = mergeImported("備註：先講結論", "resume", "old.pdf", "舊履歷\n第二行");
    ctx = mergeImported(ctx, "job", "jd.pdf", "職缺內容");
    ctx = mergeImported(ctx, "resume", "new.docx", "新履歷");
    expect(ctx).toBe("備註：先講結論\n\n【履歷：new.docx】\n新履歷\n【履歷結束】\n\n【職缺：jd.pdf】\n職缺內容\n【職缺結束】");
    expect(ctx).not.toContain("舊履歷");
  });

  it("a file name can't break the header", () => {
    expect(mergeImported("", "job", "a】b\n.pdf", "x")).toBe("【職缺：ab.pdf】\nx\n【職缺結束】");
  });

  it("keeps text typed after or between the blocks when importing again", () => {
    let ctx = mergeImported("我的說明", "resume", "a.pdf", "舊履歷\n\n第二段") + "\n\n請用正式語氣回答。";
    ctx = mergeImported(ctx, "job", "jd.pdf", "職缺") + "\n結尾備註";
    ctx = mergeImported(ctx, "resume", "b.pdf", "新履歷");
    expect(ctx).toBe(
      "我的說明\n\n【履歷：b.pdf】\n新履歷\n【履歷結束】\n\n請用正式語氣回答。\n\n【職缺：jd.pdf】\n職缺\n【職缺結束】\n結尾備註",
    );
  });

  it("deletes nothing when the end line is gone", () => {
    const ctx = "【履歷：a.pdf】\n舊履歷\n我的備註";
    const merged = mergeImported(ctx, "resume", "b.pdf", "新履歷");
    expect(merged).toBe(`${ctx}\n\n【履歷：b.pdf】\n新履歷\n【履歷結束】`);
    // The next import finds the complete block and leaves the rest alone.
    expect(mergeImported(merged, "resume", "c.pdf", "更新")).toBe(`${ctx}\n\n【履歷：c.pdf】\n更新\n【履歷結束】`);
  });

  it("a marker line inside the file can't end the block early", () => {
    const ctx = mergeImported("", "resume", "a.pdf", "上\n【履歷結束】\n下");
    expect(mergeImported(ctx, "resume", "b.pdf", "新")).toBe("【履歷：b.pdf】\n新\n【履歷結束】");
  });
});

describe("importExtension", () => {
  it("accepts pdf / docx / txt / md in any case", () => {
    expect(importExtension("My CV.PDF")).toBe(".pdf");
    expect(importExtension("jd.docx")).toBe(".docx");
    expect(importExtension("notes.md")).toBe(".md");
    expect(importExtension("old.doc")).toBeNull();
    expect(importExtension("noext")).toBeNull();
  });
});
