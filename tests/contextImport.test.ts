import { describe, expect, it } from "vitest";
import { importExtension, mergeImported } from "../src/contextImport";

describe("mergeImported (#16)", () => {
  it("appends under a labelled line and keeps what the user typed", () => {
    expect(mergeImported("", "resume", "cv.pdf", "  後端工程師\n")).toBe("【履歷：cv.pdf】\n後端工程師");
    expect(mergeImported("我想強調團隊合作\n", "job", "jd.docx", "資深工程師")).toBe(
      "我想強調團隊合作\n\n【職缺：jd.docx】\n資深工程師",
    );
  });

  it("importing the same kind again replaces only that block, in place", () => {
    let ctx = mergeImported("備註：先講結論", "resume", "old.pdf", "舊履歷\n第二行");
    ctx = mergeImported(ctx, "job", "jd.pdf", "職缺內容");
    ctx = mergeImported(ctx, "resume", "new.docx", "新履歷");
    expect(ctx).toBe("備註：先講結論\n\n【履歷：new.docx】\n新履歷\n\n【職缺：jd.pdf】\n職缺內容");
    expect(ctx).not.toContain("舊履歷");
  });

  it("a file name can't break the header", () => {
    expect(mergeImported("", "job", "a】b\n.pdf", "x")).toBe("【職缺：ab.pdf】\nx");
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
