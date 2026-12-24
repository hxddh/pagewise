import { describe, expect, it } from "vitest";
import type { PageText } from "../lib/types";
import { refTargets, writtenRefs } from "./written-refs";

const doc = (...texts: string[]) => texts.map((text, i) => ({ page: i + 1, text })) as PageText[];
/** Each reference found in `text`, as "words→page". */
const found = (text: string, pages: PageText[], page = 1) =>
  writtenRefs(text, page, refTargets(pages)).map((r) => `${text.slice(r.from, r.to)}→${r.spot.page}`);

const EN = doc("Contract", "## Section 1 Scope\n## Section 2 Fees\n## Section 3 Term", "## Section 7.2 Notices\n## Exhibit A Forms");
const ZH = doc("合同", "第一条 定义\n第二条 价格", "第十二条 争议解决\n附件一 设备清单");

describe("written references", () => {
  it("finds the section, clause or exhibit a sentence names", () => {
    expect(found("See Section 2, § 7.2(b) and Exhibit A.", EN)).toEqual(["Section 2→2", "§ 7.2(b)→3", "Exhibit A→3"]);
  });

  it("looks a decimal section up by its whole number (Codex on #265)", () => {
    const pages = doc("## Section 7.1 Terms\n## Section 7.2 Notices. All notices are in writing.");
    expect(writtenRefs("see Section 7.2", 1, refTargets(pages)).map((r) => r.spot.title)).toEqual(["Section 7.2 Notices"]);
  });

  it("reads a label whole, or not at all (Codex on #265)", () => {
    const figures = doc("Figure 1: Overview", "Figure 1-2: Detailed results", "Exhibit A Forms\nSection 1 Scope");
    expect(found("See Figure 1-2, Figure 1 and Figures 1-2", figures, 3)).toEqual(["Figure 1-2→2", "Figure 1→1", "Figures 1-2→2"]);
    for (const text of ["Figure 1-3", "Figure 1-A", "Exhibit A1", "Section 12.a"]) expect(found(`See ${text}`, figures), text).toEqual([]);
    // Several, written with a hyphen: the first of them.
    expect(found("under Sections 1-3 below", EN)).toEqual(["Sections 1→2"]);
  });

  it("reads every number of a list, but one number after a singular word", () => {
    expect(found("under Sections 1, 2 and 3", EN)).toEqual(["Sections 1→2", "2→2", "3→2"]);
    expect(found("under Section 1, 2 days after", EN)).toEqual(["Section 1→2"]);
  });

  it("leaves a reference into another document alone", () => {
    for (const text of ["Section 2 of the Tax Act", "[RFC9111], Section 3", "Sections 1 and 2 of [CACHING]", "RFC 9111 Section 3", "Section 9 is absent"]) {
      expect(found(text, EN), text).toEqual([]);
    }
    expect(found("Section 2 of this Agreement", EN)).toEqual(["Section 2→2"]);
  });

  it("reads Chinese clauses in either kind of number, and skips a statute's", () => {
    expect(found("按第十二条及附件一执行，另见第2条", ZH)).toEqual(["第十二条→3", "附件一→3", "第2条→2"]);
    expect(found("依照《民法典》第二条和合同法第一条", ZH)).toEqual([]);
  });

  it("makes no link when two headings carry the label, nor on the heading itself", () => {
    const twice = doc("x", "## Section 1 Scope", "## Section 1 Scope of Schedule");
    expect(found("see Section 1", twice)).toEqual([]);
    // On one page as well (Codex on #265), but not for a title repeated there, nor for a heading and its bookmark.
    expect(found("see Section 1", doc("x", "## Section 1 Apples\n## Section 1 Oranges"))).toEqual([]);
    expect(found("see Section 1", doc("x", "**Section 1**\n## Section 1 Apples"))).toEqual(["Section 1→2"]);
    const bookmarked = refTargets(doc("x", "## Section 1 Apples"), [{ title: "Section 1: All about apples", page: 2, level: 1 }]);
    expect(writtenRefs("see Section 1", 1, bookmarked)).toHaveLength(1);
    expect(found("第一条 定义\n见第一条", ZH, 2)).toEqual(["第一条→2"]);
  });

  it("reads clauses whose number starts their paragraph, when nothing better marks the headings", () => {
    const gpl = doc("0. Definitions. This License means…", "1. Source Code. The source…\n2. Basic Permissions.", "3. Patents. A contributor…");
    expect(found("as in section 3 and section 2", gpl)).toEqual(["section 3→3", "section 2→2"]);
    // A numbered line in a document whose headings are marked is a list item.
    const marked = doc("## 1 Intro\n## 2 Method\n## 3 Results", "4. Wash the sample.");
    expect(found("see Section 4 and Section 2", marked)).toEqual(["Section 2→1"]);
  });
});
