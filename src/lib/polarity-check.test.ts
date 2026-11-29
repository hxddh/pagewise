import { describe, expect, it } from "vitest";
import { elisionDoubts, polarityMismatch } from "./polarity-check";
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

describe("elisionDoubts — what an ellipsis left out (v31 R-04)", () => {
  it("names a negation, exception or number the sentence does not carry", () => {
    expect(elisionDoubts("The Buyer must reimburse the Seller.", ["not be required to"])).toEqual(["… not …"]);
    expect(elisionDoubts("Refunds are available within 14 days.", [", except digital downloads,"])).toEqual(["… except …"]);
    expect(elisionDoubts("The Seller refunds the deposit.", ["50% of"])).toEqual(["… 50% …"]);
    expect(elisionDoubts("甲方会退还乙方已支付的定金", ["不"])).toEqual(["… 不 …"]);
    expect(elisionDoubts("乙方可以转让", ["，不得"])).toEqual(["… 不得 …"]);
  });

  it("accepts what the sentence itself says", () => {
    expect(elisionDoubts("The Licensee may not assign without consent.", ["not, without prior written consent,"])).toEqual([]);
    expect(elisionDoubts("The Seller doesn't refund it.", ["not"])).toEqual([]);
    expect(elisionDoubts("The Seller refunds 50% of the deposit.", ["50% of"])).toEqual([]);
    expect(elisionDoubts("甲方不得单方解除合同", ["不得"])).toEqual([]);
    expect(elisionDoubts("The fee is payable monthly.", ["in advance and"])).toEqual([]);
    expect(elisionDoubts("The fee is payable monthly.", undefined)).toEqual([]);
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

describe("a skipped negation stated in other words (Codex on #182)", () => {
  it("is accounted for; an exception still needs its own word", () => {
    expect(elisionDoubts("The Licensee is prohibited from assigning this Agreement to third parties.", ["not"])).toEqual([]);
    expect(elisionDoubts("乙方禁止转让本协议。", ["不得"])).toEqual([]);
    // No negative wording at all: still a doubt.
    expect(elisionDoubts("The Licensee may assign this Agreement.", ["not"])).toEqual(["… not …"]);
    // An exception is not a negation: "unless" needs its own word.
    expect(elisionDoubts("The Licensee may not assign this Agreement.", ["unless the Licensor consents"])).toEqual(["… unless …"]);
  });
});

describe("Codex on #182, third pass", () => {
  it("catches a reversed bound on a space-grouped amount", () => {
    expect(polarityMismatch("The fee is at least EUR 1 000.", "The fee is at most EUR 1 000.")).not.toEqual([]);
  });

  it("accepts a skipped accounting negative that the claim states as a loss", () => {
    expect(elisionDoubts("Operating loss was $1.2 million in 2025.", [" ($1,200,000)"])).toEqual([]);
    // Without a loss word the positive figure still does not carry it.
    expect(elisionDoubts("Operating income was $1.2 million in 2025.", [" ($1,200,000)"])).not.toEqual([]);
  });
});

describe("a skipped quarter restated in words (Codex on #182)", () => {
  it("is carried by the claim", () => {
    expect(elisionDoubts("Third-quarter revenue grew substantially.", [" in Q3"])).toEqual([]);
    expect(elisionDoubts("Revenue grew substantially.", [" in Q3"])).toEqual(["… Q3 …"]);
  });
});

describe("Codex on #182, fifth pass", () => {
  it("does not read a word that only starts like a negation as one", () => {
    expect(elisionDoubts("本公司持续向多个地区的客户提供专业服务。", ["不同地区"])).toEqual([]);
    expect(elisionDoubts("甲方会退还定金。", ["不予"])).toEqual(["… 不予 …"]);
  });
});

describe("a skipped 'not only' (Codex on #182)", () => {
  it("affirms, and a plain skipped 'not' still does not", () => {
    expect(elisionDoubts("The service is reliable.", ["not only"])).toEqual([]);
    expect(elisionDoubts("The service is reliable.", ["not"])).toEqual(["… not …"]);
  });
});

describe("a skipped part of a date the claim states whole (Codex on #182)", () => {
  it("is carried", () => {
    expect(elisionDoubts("The agreement expires on May 15, 2025.", ["15"])).toEqual([]);
    expect(elisionDoubts("The agreement expires on May 16, 2025.", ["15"])).toEqual(["… 15 …"]);
    expect(elisionDoubts("The fee is 150 euros.", ["15"])).toEqual(["… 15 …"]);
  });
});

describe("a skipped figure written with the other sign", () => {
  it("is not carried by its digits alone", () => {
    expect(elisionDoubts("Margin was -5% in 2025.", ["5%"])).toEqual(["… 5% …"]);
  });
});

describe("a skipped bound phrase (Codex on #182)", () => {
  it("is left to the bound check", () => {
    expect(elisionDoubts("Payment is due within 30 days after invoice.", ["no later than"])).toEqual([]);
    expect(elisionDoubts("The fee is at most 5%.", ["not more than"])).toEqual([]);
    expect(elisionDoubts("Payment is due 30 days after invoice.", ["no"])).toEqual(["… no …"]);
  });
});

describe("a skipped numbering abbreviation (Codex on #182)", () => {
  it("is not a negation", () => {
    expect(elisionDoubts("Invoice 123 is payable within 30 days.", ["No. 123"])).toEqual([]);
    expect(elisionDoubts("Invoice 123 is payable within 30 days.", ["no"])).toEqual(["… no …"]);
  });
});

describe("a skipped exception stated in other words (Codex on #182)", () => {
  it("is accounted for", () => {
    expect(elisionDoubts("Refunds are available for all products other than digital downloads within 14 days.", [", except digital downloads,"])).toEqual([]);
    expect(elisionDoubts("Refunds are available for all products excluding digital downloads.", ["except"])).toEqual([]);
    expect(elisionDoubts("所有产品（数字下载以外）均可退款。", ["除数字下载外"])).toEqual([]);
    // A negation is not an exception.
    expect(elisionDoubts("The Licensee may not assign this Agreement.", ["unless the Licensor consents"])).toEqual(["… unless …"]);
  });
});
