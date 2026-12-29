import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "./citation-check";

const reasons = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage);

describe("a limit the claim drops or turns round (58.0)", () => {
  it.each([
    ["The Buyer may terminate this Agreement in every case.", "The Buyer may terminate this Agreement only if the Supplier is in breach."],
    ["甲方在任何情况下均可解除合同。", "仅在乙方逾期交货的情况下，甲方方可解除合同。"],
    ["乙方无需甲方同意即可转让合同义务。", "未经甲方书面同意，乙方不得转让合同义务。"],
    ["Coffee consumption causes lower mortality.", "Coffee consumption was associated with lower mortality in this cohort."],
    ["All of the participants reported headaches.", "Some of the participants reported headaches; none reported pain."],
    ["The alarm sounds when the temperature is below 80 °C.", "The alarm sounds when the temperature is above 80 °C."],
  ])("marks: %s", (claim, passage) => expect(reasons(claim, passage)).toHaveLength(1));

  it.each([
    // The condition is another clause's.
    ["Rent is always due on the first of the month.", "Rent is due on the first day of each month, and late fees apply only if payment is late."],
    ["Every region cut costs.", "Revenue rose in four of the six regions; every region cut costs."],
    ["No consent is needed for an assignment to an affiliate.", "The Lender may assign to an affiliate without consent. Any other assignment requires the Borrower's consent."],
    ["Sleep restriction caused higher calorie intake.", "Sleep loss was associated with weight gain, and sleep restriction caused higher calorie intake."],
    ["单笔不足五万元的采购不需要总经理审批。", "单笔金额在五万元以上的采购须经总经理审批。"],
    ["Bids must be under $3.4 million.", "Bids over $3.4 million are rejected."],
    ["Subletting without the Landlord's consent is not allowed.", "With the Landlord's consent the Tenant may sublet the premises."],
  ])("leaves: %s", (claim, passage) => expect(reasons(claim, passage)).toEqual([]));
});
