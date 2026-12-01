import { describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

const runs = (text: string): TextItemRect[] => [{ text, rect: { x: 72, y: 700, width: 400, height: 12 } }];
const pages: Record<number, TextItemRect[]> = {
  3: runs("The setup fee is $350 per site, payable on signing."),
  2: runs("Payment terms: 30% upfront on signing."),
  5: runs("The balance, 70% on delivery, within ten days."),
  1: runs("Payment terms: 30% upfront."),
  4: runs("Payment terms: 70% on delivery."),
};
vi.mock("./pdf", () => ({ pageTextItems: async (_p: string, page: number) => pages[page] ?? [] }));
vi.mock("./ocr/ocr-service", () => ({ ocrEnabled: () => false, ocrPage: async () => null }));
vi.mock("./doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", totalPages: 5 }) } }));

import { citationCheckMessage, citationProblems } from "./run-citation-check";

const PATH = "/docs/contract.pdf";

describe("citations checked in the run that wrote them (v33)", () => {
  it("finds nothing wrong with quotes that are on their pages", async () => {
    expect(await citationProblems(PATH, 5, 'The fee is $350.〔p3 "setup fee is $350 per site"〕')).toEqual([]);
  });

  it("names a quote that is not on its page, and one past the end", async () => {
    const problems = await citationProblems(
      PATH,
      5,
      'Notice is 90 days.〔p3 "ninety days written notice"〕 It renews.〔p9 "renews yearly"〕',
    );
    expect(problems.map((p) => p.why)).toEqual(["not on the page", "page out of range"]);
  });

  it("reads a claim's figures across all its citations, however cold the cache (Codex on #212)", async () => {
    const { clearCitationChecks } = await import("./citation-check");
    clearCitationChecks();
    expect(await citationProblems(PATH, 5, '30% upfront and 70% on delivery 〔p2 "30% upfront"〕 〔p5 "70% on delivery"〕')).toEqual([]);
  });

  it("counts the same words cited on two pages, each with its own figures (Codex on #212)", async () => {
    expect(await citationProblems(PATH, 5, '30% upfront and 70% on delivery 〔p1 "Payment terms"〕 〔p4 "Payment terms"〕')).toEqual([]);
  });

  it("names a figure the quoted passage does not state", async () => {
    const [p] = await citationProblems(PATH, 5, 'The fee is $500.〔p3 "setup fee is $350 per site"〕');
    expect(p).toMatchObject({ why: "figures not in the passage", unstated: ["$500"] });
    expect(citationCheckMessage([p!])).toContain("does not state $500");
  });
});
