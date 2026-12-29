import { beforeEach, describe, expect, it } from "vitest";

import { documentToMarkdown, marksToMarkdown } from "./export-document";
import { addMark, __resetMarkStoreForTests } from "./mark-store";
import type { LoadedDocument } from "./types";

function doc(overrides: Partial<LoadedDocument> = {}): LoadedDocument {
  return {
    path: "/tmp/report.pdf",
    name: "report.pdf",
    kind: "pdf",
    totalPages: 2,
    pages: [
      { page: 1, text: "# 第三季度财务报告\n\n|营业收入|1,284|" },
      { page: 2, text: "## 附注" },
    ],
    ...overrides,
  };
}

describe("documentToMarkdown", () => {
  it("keeps page text as-is and marks page boundaries", () => {
    const md = documentToMarkdown(doc());

    expect(md).toContain("<!-- page 1 -->");
    expect(md).toContain("<!-- page 2 -->");
    // Table structure must survive the export — it is the reason the text is
    // Markdown in the first place.
    expect(md).toContain("|营业收入|1,284|");
    expect(md.endsWith("\n")).toBe(true);
  });

  it("titles the file from PDF metadata, falling back to the file name", () => {
    expect(documentToMarkdown(doc({ title: "Q3 Report" }))).toContain("# Q3 Report");
    expect(documentToMarkdown(doc({ title: "Q3 Report" }))).toContain(
      "**Source:** report.pdf",
    );
    expect(documentToMarkdown(doc())).toContain("# report.pdf");
  });

  it("skips pages with no text instead of emitting empty sections", () => {
    const md = documentToMarkdown(
      doc({ pages: [{ page: 1, text: "text" }, { page: 2, text: "   " }] }),
    );
    expect(md).toContain("<!-- page 1 -->");
    expect(md).not.toContain("<!-- page 2 -->");
  });

  it("orders pages even when the cache holds them out of order", () => {
    const md = documentToMarkdown(
      doc({ pages: [{ page: 2, text: "second" }, { page: 1, text: "first" }] }),
    );
    expect(md.indexOf("first")).toBeLessThan(md.indexOf("second"));
  });
});

describe("documentToMarkdown with marks", () => {
  beforeEach(() => {
    __resetMarkStoreForTests();
  });

  it("carries the reader's marks out with the document", () => {
    // Export is the only way marks leave PageWise — they are deliberately not
    // written back into the PDF.
    const d = doc();
    addMark(d.path, {
      page: 2,
      rects: [{ x: 1, y: 2, width: 3, height: 4 }],
      text: "营业收入 1,284",
      note: "对不上第 1 页",
      stamp: "s1",
    });
    const md = documentToMarkdown(d);
    expect(md).toContain("## Marks");
    expect(md).toContain("**p. 2** — 营业收入 1,284");
    expect(md).toContain("对不上第 1 页");
  });

  it("says which were not found in this version, which the assistant made, and the page as printed (57.0)", () => {
    const d = doc({ stamp: "s2", pageLabels: ["iii", "iv"] });
    const mark = (text: string, stamp: string, origin?: "assistant") =>
      addMark(d.path, { page: 2, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text, stamp, origin });
    mark("here", "s2");
    mark("gone", "s1");
    mark("theirs", "s2", "assistant");
    const en = marksToMarkdown(d);
    expect(en).toContain("- **p. iv (sheet 2)** — here\n");
    expect(en).toContain("- **p. iv (sheet 2)** — gone _(kept from an earlier version, not surely found in this one)_\n");
    expect(en).toContain("- **p. iv (sheet 2)** — theirs _(Assistant)_\n");
    const zh = marksToMarkdown(d, "zh-CN");
    expect(zh).toContain("- **第 iv（第 2 张） 页** — gone _（留存于较早版本，当前版本里没有确切找到）_");
    expect(zh).toContain("theirs _（助手）_");
  });

  it("omits the section entirely when nothing was marked", () => {
    expect(documentToMarkdown(doc())).not.toContain("## Marks");
  });
});
