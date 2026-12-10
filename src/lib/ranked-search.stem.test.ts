import { describe, expect, it } from "vitest";
import { rankPages, tokenize } from "./ranked-search";

describe("stemmer singular/plural agreement (v42.1)", () => {
  const pairs: Array<[string, string]> = [
    ["supply", "supplies"],
    ["family", "families"],
    ["quickly", "quick"],
    ["assembly", "assemblies"],
    ["anomaly", "anomalies"],
    ["warranty", "warranties"],
    ["indemnity", "indemnities"],
  ];
  it.each(pairs)("%s and %s share a stem", (a, b) => {
    expect(tokenize(a)).toEqual(tokenize(b));
  });

  it("finds a page that says 'supplies' when searching 'supply', as v41 did", () => {
    const docs = [
      { page: 1, text: "Buyer pays for all supplies delivered under this order." },
      { page: 2, text: "Nothing relevant here." },
    ];
    expect(rankPages(docs, "supply")[0]?.page).toBe(1);
    expect(rankPages([{ page: 1, text: "The supply of parts is monthly." }], "supplies")[0]?.page).toBe(1);
    expect(rankPages([{ page: 1, text: "All families are covered." }], "family")[0]?.page).toBe(1);
  });
});
