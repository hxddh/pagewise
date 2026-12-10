import { describe, expect, it } from "vitest";
import { buildKnowledgeGraph } from "./knowledge-graph";

function refsOf(text: string) {
  // A fresh array each call: the graph is cached per pages array.
  const graph = buildKnowledgeGraph([{ page: 2, text }]);
  return [...graph.referencesByTarget.values()].flat();
}

function overrideTargets(text: string): string[] {
  return refsOf(text)
    .filter((r) => r.override)
    .map((r) => r.target)
    .sort();
}

describe("knowledge graph override detection (v42.1)", () => {
  it.each([
    "Notwithstanding Section 4.1, public benchmarks are excluded.",
    "Notwithstanding anything to the contrary in Section 4.1, fees are fixed.",
    "Subject to Section 4.1, the Supplier shall deliver.",
    "Except as otherwise provided in Section 4.1, all fees are payable in advance.",
    "In the event of any conflict between the documents, Section 4.1 shall prevail.",
  ])("flags a true override: %s", (text) => {
    expect(overrideTargets(text)).toEqual(["section 4.1"]);
  });

  it.each([
    "除第5条另有约定外，双方应按交付日验收。",
    "价格以第5条为准。",
    "如有冲突，第5条优先适用。",
  ])("flags a Chinese override: %s", (text) => {
    expect(overrideTargets(text)).toEqual(["第5条"]);
  });

  it.each([
    "We may modify Section 3 from time to time.",
    "This amendment is described in Section 3 and Section 4.",
    "Section 3 lists the fees; see also Section 4 for subject matter.",
    "本合同的修订见第3条。",
    "变更通知参见第3条和第4条。",
  ])("does not flag a mere mention: %s", (text) => {
    expect(overrideTargets(text)).toEqual([]);
  });

  it("binds the override to the reference it governs, not every one nearby", () => {
    expect(overrideTargets("Subject to Section 2, the fees in Section 7 apply as listed in Section 9.")).toEqual([
      "section 2",
    ]);
  });

  it("does not treat lowercase single letters or a pronoun as labels", () => {
    expect(refsOf("For details see note a and the table I prepared.")).toEqual([]);
    const targets = refsOf("See Note A, Table IV and section 3.").map((r) => r.target).sort();
    expect(targets).toEqual(["note a", "section 3", "table iv"]);
  });
});
