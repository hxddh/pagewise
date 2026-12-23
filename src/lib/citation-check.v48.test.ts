import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "./citation-check";

const flagged = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage).length > 0;

describe("found by the review of 48.0", () => {
  it.each([
    ["The penalty is 8% of the total price.", "The penalty is 5% of the total price."],
    ["Total revenue was $7.2 million.", "Total revenue was $5.4 million."],
    ["合同总额为800万元。", "合同总额为500万元。"],
    ["Average age was 45.", "The average age was 52."],
  ])("a word both have is a name, not a sum: %s", (claim, passage) => {
    expect(flagged(claim, passage)).toBe(true);
  });

  it("still leaves a sum it cannot redo open", () => {
    expect(flagged("Together that comes to 1,350 units.", "Plant A made 700 units and plant B made 650 units.")).toBe(false);
  });

  it.each([
    ["The Tenant may recover the deposit up to the limit in Schedule 2.", "The Tenant shall not recover the deposit."],
    ["The Supplier may subcontract 50% of the work.", "The Supplier shall not sublet 50% of the work."],
    ["The Buyer may assign 2 contracts.", "The Buyer shall not assign the contracts."],
  ])("a permission over a prohibition is wrong: %s", (claim, passage) => {
    expect(flagged(claim, passage)).toBe(true);
  });

  it("a limit put the other way round is right", () => {
    expect(flagged("Sixteen bar is the highest discharge pressure the pump may be run at.", "The pump must not be operated at discharge pressures exceeding 16 bar.")).toBe(false);
  });
});
