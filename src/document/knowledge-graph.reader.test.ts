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

  it("says nothing of a section that overrides itself on its own page", () => {
    const graph = buildKnowledgeGraph(
      [{ page: 4, text: "Section 4 Fees\nSubject to Section 4, fees are fixed." }],
      [{ title: "Section 4 Fees", page: 4 }],
    );
    expect(overridesByAnchorPage(graph).size).toBe(0);
  });
});
