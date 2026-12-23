import { describe, expect, it } from "vitest";
import { buildKnowledgeGraph, definitionFor, overridesByAnchorPage } from "./knowledge-graph";

describe("knowledge graph, reader surfaces (47.0)", () => {
  it("names the definition a query is the whole term of", () => {
    const graph = buildKnowledgeGraph([
      { page: 3, text: '"Material Adverse Effect" means any event that is materially adverse.' },
    ]);
    expect(definitionFor(graph, "material adverse effect")?.page).toBe(3);
    expect(definitionFor(graph, "“Material  Adverse Effect”")?.term).toBe("Material Adverse Effect");
    expect(definitionFor(graph, "Material")).toBeNull();
    expect(definitionFor(graph, "M")).toBeNull();
  });

  it("lists overrides on the page the overridden section is headed", () => {
    const graph = buildKnowledgeGraph(
      [
        { page: 4, text: "Section 4 Fees\nFees are payable monthly." },
        { page: 9, text: "Notwithstanding Section 4, fees for pilots are waived." },
        { page: 11, text: "This Section 9 supersedes Section 4 for renewals." },
        { page: 12, text: "Subject to Section 4, the Supplier invoices quarterly." },
        { page: 13, text: "Section 4 lists the fees." },
        { page: 14, text: "In case of conflict, Section 4 shall prevail." },
      ],
      [{ title: "Section 4 Fees", page: 4 }],
    );
    const byPage = overridesByAnchorPage(graph);
    expect(byPage.get(4)).toEqual([
      { target: "section 4", page: 9 },
      { target: "section 4", page: 11 },
    ]);
    expect(byPage.size).toBe(1);
    // Cached per graph.
    expect(overridesByAnchorPage(graph)).toBe(byPage);
  });

  it("leaves out clauses that give way to the section (Codex P2 on #250)", () => {
    const graph = buildKnowledgeGraph(
      [
        { page: 5, text: "第5条 价格\n价格按月结算。" },
        { page: 8, text: "除第5条另有约定外，双方应按交付日验收。" },
        { page: 9, text: "价格以第5条为准。" },
        { page: 10, text: "尽管第5条的规定，试点费用免除。" },
      ],
      [{ title: "第5条 价格", page: 5 }],
    );
    const refs = graph.referencesByTarget.get("第5条") ?? [];
    expect(refs.filter((r) => r.override).map((r) => r.fromPage)).toEqual([8, 9, 10]);
    expect(overridesByAnchorPage(graph).get(5)).toEqual([{ target: "第5条", page: 10 }]);
  });

  it("marks no override that is denied, or of another document's section (v47.1 review P3)", () => {
    const overrides = (text: string) =>
      [...buildKnowledgeGraph([{ page: 2, text }]).referencesByTarget.values()].flat().filter((r) => r.override).length;
    expect(overrides("This Schedule does not override Section 4.")).toBe(0);
    expect(overrides("This clause shall not supersede Section 4.")).toBe(0);
    expect(overrides("Notwithstanding Section 4 of the Securities Act, the notes may be sold.")).toBe(0);
    expect(overrides("Notwithstanding Section 4(a) of the Securities Exchange Act of 1934, notes may be sold.")).toBe(0);
    expect(overrides("This Schedule overrides Section 4.")).toBe(1);
    expect(overrides("Notwithstanding Section 4 of this Agreement, the notes may be sold.")).toBe(1);
  });

  it("decides who wins by the lead right before the reference (47.1.0, review §3.1-1)", () => {
    const prevails = (text: string) => {
      const graph = buildKnowledgeGraph([{ page: 2, text }]);
      const refs = [...graph.referencesByTarget.values()].flat().filter((r) => r.override);
      expect(refs).toHaveLength(1);
      return Boolean(refs[0]!.referrerPrevails);
    };
    // The review's two sentences: Section 4 wins, though a prevail word comes first.
    expect(prevails("Notwithstanding anything to the contrary herein, but subject to Section 4, fees are fixed.")).toBe(false);
    expect(prevails("This Agreement supersedes all prior agreements, except as provided in Section 4.")).toBe(false);
    expect(prevails("This Agreement overrides the order form, except as otherwise provided in Section 4.")).toBe(false);
    expect(prevails("尽管有本协议其他约定，除第4条另有规定外，费用固定。")).toBe(false);
    // Counter-examples: the referring clause still wins.
    expect(prevails("Notwithstanding Section 4, fees for pilots are waived.")).toBe(true);
    expect(prevails("Notwithstanding anything to the contrary in Section 4, fees are fixed.")).toBe(true);
    expect(prevails("Subject to the order form, this Section supersedes Section 4.")).toBe(true);
    expect(prevails("This Section prevails over the terms of Section 4.")).toBe(true);
    expect(prevails("尽管第4条的规定，试点费用免除。")).toBe(true);
    // The target wins in the "… shall prevail" form.
    expect(prevails("Notwithstanding the above, in case of conflict, Section 4 shall prevail.")).toBe(false);
  });

  it("puts the reader's chip on a heading-like line, not prose or contents (47.1.0, review §3.1-2)", () => {
    const pages = [
      { page: 2, text: "Contents\nSection 1 Definitions ........ 1\nSection 4 Fees ........ 4\nSection 9 Term ........ 9" },
      {
        page: 3,
        text: "The Supplier shall invoice the Customer in accordance with\nSection 4 of this Agreement, and the Customer shall pay\nSection 4 below, within thirty days.",
      },
      { page: 4, text: "Section 4 Fees\nFees are payable monthly." },
      { page: 9, text: "Section 9 Term\nNotwithstanding Section 4, fees for pilots are waived." },
    ];
    const graph = buildKnowledgeGraph(pages);
    expect(overridesByAnchorPage(graph).get(4)).toEqual([{ target: "section 4", page: 9 }]);
    expect(overridesByAnchorPage(graph).has(2)).toBe(false);
    expect(overridesByAnchorPage(graph).has(3)).toBe(false);
    // The agent's anchors are unchanged: the first mention of any kind.
    expect(graph.anchors.get("section 4")).toBe(2);
  });

  it("prefers the bookmark for the reader's chip, and skips a mid-sentence or lowercase line", () => {
    const pages = [
      { page: 2, text: "Section 4 hereof applies to renewals,\nand to nothing else." },
      { page: 3, text: "Section 4 Fees\nFees are payable monthly." },
      { page: 4, text: "Section 4 Fees (continued)\nLate fees accrue." },
      { page: 9, text: "Notwithstanding Section 4, fees for pilots are waived." },
    ];
    expect(overridesByAnchorPage(buildKnowledgeGraph([...pages])).get(3)).toEqual([{ target: "section 4", page: 9 }]);
    const withOutline = buildKnowledgeGraph([...pages], [{ title: "Section 4 Fees", page: 4 }]);
    expect(overridesByAnchorPage(withOutline).get(4)).toEqual([{ target: "section 4", page: 9 }]);
    // Counter-example: a bare heading or a Chinese heading line still anchors.
    const bare = buildKnowledgeGraph([
      { page: 5, text: "SECTION 4\nFEES" },
      { page: 6, text: "第5条 价格\n价格按月结算。" },
      { page: 9, text: "Notwithstanding Section 4, fees are waived. 尽管第5条的规定，试点费用免除。" },
    ]);
    expect(overridesByAnchorPage(bare).get(5)).toEqual([{ target: "section 4", page: 9 }]);
    expect(overridesByAnchorPage(bare).get(6)).toEqual([{ target: "第5条", page: 9 }]);
  });

  it("says nothing of a section that overrides itself on its own page", () => {
    const graph = buildKnowledgeGraph(
      [{ page: 4, text: "Section 4 Fees\nSubject to Section 4, fees are fixed." }],
      [{ title: "Section 4 Fees", page: 4 }],
    );
    expect(overridesByAnchorPage(graph).size).toBe(0);
  });
});
