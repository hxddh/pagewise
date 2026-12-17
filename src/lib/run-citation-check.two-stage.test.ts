import { describe, expect, it } from "vitest";
import { CITATION_CHECK_ID, CITATION_MISSING_ID, fixCitations } from "./run-citation-check";

// 47.0: one run that got both the missing-citations nudge and, on its rewrite,
// the citation check. The check's fix lines used to stay in the answer as raw
// `〔…〕 → …` lines because only the first correction was ever looked at.
describe("fixCitations with both stages in one run", () => {
  const uncited = "The contract total is $500,000 payable within 30 business days.";
  const rewrite = 'The fee is 5% 〔p4 "five percent"〕. The term is two years 〔p6 "two years"〕.';

  it("drops the uncited draft, then applies the check's fix lines to the rewrite", () => {
    const parts = [
      { type: "step-start" },
      { type: "text", text: uncited },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: "Add citations" },
      { type: "step-start" },
      { type: "text", text: rewrite },
      { type: "steering-message", id: `${CITATION_CHECK_ID}:2`, text: "Check" },
      { type: "step-start" },
      { type: "text", text: 'Corrected:\n- 〔p4 "five percent"〕 → The fee is 7% 〔p4 "seven percent"〕.' },
    ];
    const fixed = fixCitations(parts, { finished: true });
    const texts = fixed.parts.filter((p) => p.type === "text").map((p) => p.text);
    expect(texts).toEqual(['The fee is 7% 〔p4 "seven percent"〕. The term is two years 〔p6 "two years"〕.']);
    expect(fixed.applied).toBe(2);
  });

  it("counts only the rewrite when no fix line lands", () => {
    const parts = [
      { type: "text", text: uncited },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: "Add citations" },
      { type: "step-start" },
      { type: "text", text: rewrite },
      { type: "steering-message", id: `${CITATION_CHECK_ID}:2`, text: "Check" },
      { type: "step-start" },
      { type: "text", text: '- 〔p9 "nowhere"〕 → Something else 〔p9 "x"〕.' },
    ];
    const fixed = fixCitations(parts, { finished: true });
    const texts = fixed.parts.filter((p) => p.type === "text").map((p) => p.text);
    expect(texts).toEqual([rewrite]);
    expect(fixed.applied).toBe(1);
  });
});
