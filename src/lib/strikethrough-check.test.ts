import { afterEach, describe, expect, it } from "vitest";
import { docCache } from "./doc-cache";
import { locateOnPage, struckOutMismatch } from "./strikethrough-check";
import type { TextItemRect } from "./types";

/**
 * Honest quotes on revised pages (v31 R-02). `read_pdf_page` hands the model
 * a revised page with its deletions as `<s>…</s>`, so an honest quote of the
 * clause around a deletion takes one of three shapes. Each must check out
 * when the sentence states the active value, and the deleted value stated as
 * fact must still be caught.
 */
const PATH = "/docs/revised.pdf";
const run = (text: string, y = 600): TextItemRect => ({ text, rect: { x: 72, y, width: 420, height: 12 } });

function revisedPage(pages: string[]): void {
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "revised.pdf",
    kind: "pdf",
    totalPages: pages.length,
    pages: pages.map((text, i) => ({ page: i + 1, text, source: "native" as const })),
  });
}

afterEach(() => docCache.clear());

describe("struckOutMismatch on a revised page (v31 R-02)", () => {
  it("does not flag a quote that carries the struck word when the sentence states the active value", () => {
    revisedPage(["Setup fee: <s>$500</s> $350 per site."]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: $500 $350 per site", "The setup fee is $350 per site")).toEqual([]);
  });

  it("does not flag a quote that kept the page's strike markup", () => {
    revisedPage(["Setup fee: <s>$500</s> $350 per site."]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: <s>$500</s> $350 per site", "The setup fee is $350 per site")).toEqual([]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: ~~$500~~ $350 per site", "The setup fee is $350 per site")).toEqual([]);
  });

  it("still flags the struck value stated as fact, quoted any way", () => {
    revisedPage(["Setup fee: <s>$500</s> $350 per site."]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: $500", "The setup fee is $500")).toEqual(["~~$500~~"]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: <s>$500</s> $350", "The setup fee is $500")).toEqual(["~~$500~~"]);
    expect(struckOutMismatch(PATH, 1, [], "Setup fee: $500 $350 per site", "The setup fee is $500 per site")).toEqual([
      "~~$500~~",
    ]);
  });

  it("does not count a struck word the quote also carries unstruck", () => {
    revisedPage(["Payment is due within <s>30 calendar days</s> 60 calendar days of invoice."]);
    const quote = "Payment is due within 30 calendar days 60 calendar days";
    expect(struckOutMismatch(PATH, 1, [], quote, "Payment is due within 60 calendar days")).toEqual([]);
    expect(struckOutMismatch(PATH, 1, [], quote, "Payment is due within 30 calendar days")).toEqual(["~~30 calendar days~~"]);
  });
});

describe("a cross-page quote (v31 R-15)", () => {
  it("is not flagged for an unrelated struck word on its first page", () => {
    revisedPage([
      "Clause 2. The deposit is <s>30</s> 20 percent. Clause 9. The Seller shall deliver the goods",
      "within 30 days of the order date. Clause 10. Risk passes on delivery.",
    ]);
    const quote = "The Seller shall deliver the goods within 30 days of the order date";
    const claim = "The Seller delivers within 30 days of the order";
    expect(struckOutMismatch(PATH, 1, [], quote, claim)).toEqual([]);
    expect(struckOutMismatch(PATH, 2, [], quote, claim)).toEqual([]);
  });
});

describe("locateOnPage (v31 R-02)", () => {
  it("finds a quote that left out the struck word, among runs that still carry it", () => {
    revisedPage(["Setup fee: <s>$500</s> $350 per site."]);
    const items = [run("Setup fee: $500 $350 per site.")];
    const found = locateOnPage(PATH, 1, items, "Setup fee: $350 per site");
    expect(found.outcome.status).toBe("located");
    expect(found.items[0]!.text).not.toContain("$500");
    expect(found.items[0]!.rect).toEqual(items[0]!.rect);
  });

  it("leaves a page without deletions, and words that are not on the page, as they were", () => {
    revisedPage(["Setup fee: $350 per site."]);
    const items = [run("Setup fee: $350 per site.")];
    expect(locateOnPage(PATH, 1, items, "Setup fee: $350 per site").items).toBe(items);
    expect(locateOnPage(PATH, 1, items, "Setup fee: $990 per site").outcome.status).toBe("absent");
  });

  it("keeps a struck phrase that also stands unstruck on the page", () => {
    revisedPage(["The fee is <s>payable monthly</s> payable yearly. Rent is payable monthly."]);
    const items = [run("The fee is payable monthly payable yearly. Rent is payable monthly.")];
    expect(locateOnPage(PATH, 1, items, "The fee is payable yearly").outcome.status).toBe("absent");
  });
});

describe("a struck amount restated at another scale (Codex on #182)", () => {
  it("is still the struck value", () => {
    const quote = "Setup fee: <s>$1,200,000</s> $350 per site";
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The setup fee is $1.2 million per site.")).toEqual(["~~$1,200,000~~"]);
    // The sentence that states the live figure is not flagged.
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The setup fee is $350 per site.")).toEqual([]);
  });
});

describe("a revision that only adds a negation (Codex on #182)", () => {
  it("still flags the struck permission", () => {
    const quote = "The Licensee <s>may assign this Agreement</s> may not assign this Agreement.";
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The Licensee may assign this Agreement.").length).toBe(1);
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The Licensee may not assign this Agreement.")).toEqual([]);
  });
});

describe("a revision from an obligation to a permission (Codex on #182)", () => {
  it("flags a sentence that keeps the struck obligation", () => {
    const quote = "The Buyer <s>shall</s> may reimburse the Seller.";
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The Buyer shall reimburse the Seller.").length).toBe(1);
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "The Buyer may reimburse the Seller.")).toEqual([]);
  });
});
