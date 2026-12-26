import { describe, expect, it } from "vitest";
import { excerptAround } from "./passage-excerpt";

const lead = "The Supplier shall deliver the Goods to the Buyer at the place stated in the Order, and shall give the Buyer not less than five working days written notice of each delivery. Title passes on payment in full of the invoice to which the delivery relates; risk passes on delivery. ";
const passage = `${lead}Where a delivery is late by more than ten days the Buyer may recover any sum already paid, together with interest at 4 percent a year above the base rate from the date of payment until the date of refund. ${lead}`;

describe("the excerpt a flagged citation shows (54.0)", () => {
  it("holds the quote and the figure that differs, not the passage's first words", () => {
    const out = excerptAround(passage, "recover any sum already  paid", ["6%"]);
    expect(out).toContain("recover any sum already paid");
    expect(out).toContain("4 percent");
    expect(out.length).toBeLessThanOrEqual(262);
    expect(out).toMatch(/^…\S.*\S…$/s);
  });

  it("keeps the figure when it is too far from the quote for both", () => {
    expect(excerptAround(passage, "deliver the Goods", ["6 percent"])).toContain("4 percent");
  });

  it("is round the quote when no figure differs, and the start when neither is found", () => {
    expect(excerptAround(passage, "from the date of payment until")).toContain("from the date of payment until");
    expect(excerptAround(passage, "nothing of the kind")).toMatch(/^The Supplier/);
    expect(excerptAround("Short passage.", "Short")).toBe("Short passage.");
  });

  it("works where words have no spaces", () => {
    const zh = `${"供应商应按订单交付货物并提前通知买方。".repeat(20)}逾期交付的，违约金为每日万分之五，按年利率4%计息。${"所有权自付款时转移。".repeat(20)}`;
    expect(excerptAround(zh, "违约金为每日万分之五", ["6%"])).toMatch(/违约金为每日万分之五，按年利率4%/);
  });
});
