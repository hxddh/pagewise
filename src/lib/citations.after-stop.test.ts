import { describe, expect, it } from "vitest";
import { claimBefore } from "./answer-tables";
import { extractCitations } from "./citations";

describe("claim of a marker placed after the full stop", () => {
  it.each([
    ['Revenue rose 5%.〔p3 "revenue rose 5%"〕 Costs fell 2%.'],
    ['营收增长5%。〔p3 "营收增长5%"〕成本下降2%。'],
    ['Revenue rose 5%. 〔p3 "revenue rose 5%"〕\nCosts fell 2%.'],
  ])("%s", (md) => {
    const c = extractCitations(md)[0]!;
    const claim = claimBefore(md, c.index);
    expect(claim).not.toMatch(/2%/);
  });
});
import { withClaim } from "./citation-check";
describe("chip status", () => {
  it("a correct quote placed after the period is not flagged by the NEXT sentence's number", () => {
    const md = 'Revenue rose 5%.〔p3 "Revenue rose 5%"〕 Costs fell 2%.';
    const c = extractCitations(md)[0]!;
    const check = { status: "located" as const, page: 3, rects: [], passage: "Revenue rose 5% in 2024, driven by exports." };
    const read = withClaim(check, claimBefore(md, c.index), c.quote, "/x.pdf");
    expect(read?.status).toBe("located");
  });
});

describe("a marker after an abbreviation's dot, mid-sentence", () => {
  it("keeps the rest of the sentence in the claim", () => {
    const md = 'According to Acme Inc.〔p3 "Acme Inc."〕, revenue rose 500%.';
    expect(claimBefore(md, md.indexOf("〔"))).toMatch(/revenue rose 500%/);
  });
});
