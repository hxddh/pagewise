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
        { page: 12, text: "Subject to Section 4, the Supplier invoices quarterly." },
        { page: 13, text: "Section 4 lists the fees." },
      ],
      [{ title: "Section 4 Fees", page: 4 }],
    );
    const byPage = overridesByAnchorPage(graph);
    expect(byPage.get(4)).toEqual([
      { target: "section 4", page: 9 },
      { target: "section 4", page: 12 },
    ]);
    expect(byPage.size).toBe(1);
    // Cached per graph.
    expect(overridesByAnchorPage(graph)).toBe(byPage);
  });

  it("says nothing of a section that overrides itself on its own page", () => {
    const graph = buildKnowledgeGraph(
      [{ page: 4, text: "Section 4 Fees\nSubject to Section 4, fees are fixed." }],
      [{ title: "Section 4 Fees", page: 4 }],
    );
    expect(overridesByAnchorPage(graph).size).toBe(0);
  });
});
