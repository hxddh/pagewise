import { describe, expect, it } from "vitest";
import { micromark } from "micromark";
import { briefToMarkdown, BRIEF_LABELS_ZH, BRIEF_LABELS_EN } from "./export-brief";
import type { Finding } from "./finding-store";

const f = (id: string, claim: string, evidence = ""): Finding =>
  ({ id, pages: [2], claim, evidence, createdAt: 1, stamp: "s" }) as Finding;
const doc = { path: "/d.pdf", name: "d.pdf", totalPages: 5, pages: [], pageLabels: ["i", "ii", "1", "2", "3"] } as never;

describe("brief numbering", () => {
  it("the number shown on a conclusion is the number its evidence is filed under", () => {
    const md = briefToMarkdown(doc, [
      { finding: f("a", "Claim A", "words a"), trust: "located" },
      { finding: f("b", "Claim B"), trust: "unverified" },
      { finding: f("c", "Claim C", "words c"), trust: "located" },
    ], BRIEF_LABELS_EN);
    const html = micromark(md);
    // An ordered list would be renumbered 1., 2. when rendered: Claim C must still read as 3.
    expect(html).toContain("<strong>3.</strong> Claim C");
    expect(html).toContain("<strong>2.</strong> Claim B");
    expect(html).not.toMatch(/<ol/);
  });
});

describe("zh-CN brief page reference", () => {
  it("does not leave English 'sheet' in a Chinese export", () => {
    const md = briefToMarkdown(doc, [{ finding: f("a", "结论", "原文"), trust: "located" }], BRIEF_LABELS_ZH);
    expect(md).not.toMatch(/sheet/);
    expect(md).toContain("第 ii（第 2 张） 页");
  });
});
