import { describe, expect, it } from "vitest";
import { polarityMismatch } from "./polarity-check";
import { locateQuote } from "./quote-locate";

/**
 * Coverage gaps in the modal check (v31 B5). The check is built to say
 * nothing when unsure, and these are places where it said nothing although
 * the passage was plain: a duty negated through "not be required to", and
 * verbs of three letters.
 */
const CTX = "The Buyer shall not be required to reimburse the Seller for freight.";

describe("polarityMismatch — no duty is not a duty (v31 B5)", () => {
  it("reads the verb after `shall not be required to`, not `required`", () => {
    expect(polarityMismatch("The Buyer must reimburse the Seller for freight.", CTX)).not.toEqual([]);
    expect(polarityMismatch("The Buyer is required to reimburse the Seller.", CTX)).not.toEqual([]);
    expect(polarityMismatch("The Buyer shall reimburse the Seller.", CTX)).not.toEqual([]);
  });

  it("catches it when the quote starts after the negation", () => {
    // `withClaim` reads the passage around the quote, and the quote itself.
    expect(polarityMismatch("The Buyer must reimburse the Seller.", `${CTX}\nbe required to reimburse the Seller`)).not.toEqual([]);
  });

  it("does not flag honest restatements of no duty", () => {
    for (const claim of [
      "The Buyer is not required to reimburse the Seller for freight.",
      "The Buyer need not reimburse the Seller.",
      "The Buyer has no obligation to reimburse the Seller.",
      "The Buyer does not have to reimburse the Seller.",
      // No duty leaves the Buyer free to: "may" does not contradict it.
      "The Buyer may reimburse the Seller if it chooses.",
    ]) {
      expect(polarityMismatch(claim, CTX), claim).toEqual([]);
    }
  });

  it("catches a duty denied where the passage imposes one", () => {
    expect(
      polarityMismatch("The Buyer is not required to reimburse the Seller.", "The Buyer shall reimburse the Seller for freight."),
    ).not.toEqual([]);
  });
});

describe("polarityMismatch — three-letter verbs (v31 B5)", () => {
  it("compares `pay`, `use`, `sue` like any other verb", () => {
    expect(polarityMismatch("The Tenant may pay the deposit in instalments.", "The Tenant shall not pay the deposit in instalments.")).not.toEqual([]);
    expect(polarityMismatch("The Licensee may use the marks.", "The Licensee shall not use the marks.")).not.toEqual([]);
    expect(polarityMismatch("Either party may sue the other.", "A party shall not sue the other.")).not.toEqual([]);
  });

  it("does not take a short function word for a verb", () => {
    expect(polarityMismatch("The Tenant may not pay late.", "The Tenant shall not pay late.")).toEqual([]);
    expect(polarityMismatch("The Tenant must pay the rent.", "The Tenant shall pay the rent and shall not pay late.")).toEqual([]);
    expect(polarityMismatch("The Tenant shall not let the premises.", "The Tenant may not let the premises.")).toEqual([]);
  });
});

describe("locateQuote — an ellipsis at either end (v31 B5)", () => {
  it("finds a quote that opens or closes on an ellipsis", () => {
    const items = [{ text: CTX, rect: { x: 72, y: 600, width: 400, height: 12 } }];
    expect(locateQuote(items, "… be required to reimburse the Seller").status).toBe("located");
    expect(locateQuote(items, "be required to reimburse the Seller …").status).toBe("located");
    expect(locateQuote(items, "[...] be required to reimburse the Seller").status).toBe("located");
  });
});
