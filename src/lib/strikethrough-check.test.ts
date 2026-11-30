import { afterEach, describe, expect, it } from "vitest";
import { docCache } from "./doc-cache";
import { activeText, locateAcrossOnPages, locateOnPage, struckOutMismatch } from "./strikethrough-check";
import { locateAcrossPages } from "./quote-locate";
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

describe("locateAcrossOnPages (v31.1)", () => {
  it("finds a quote across a page break that left out a struck word, as locateOnPage does on one page", () => {
    revisedPage(["Either party may terminate this <s>Lease</s> Agreement by giving", "ninety days written notice to the other party."]);
    const a = [run("Either party may terminate this Lease Agreement by giving")];
    const b = [run("ninety days written notice to the other party.")];
    const quote = "… terminate this Agreement by giving ninety days written notice";
    expect(locateAcrossPages(a, b, quote)).toBeNull();
    const found = locateAcrossOnPages(PATH, 1, a, b, quote);
    expect(found?.status).toBe("located");
    expect(found?.first.rects).toEqual([a[0]!.rect]);
    expect(locateAcrossOnPages(PATH, 1, a, b, "terminate this Agreement by giving sixty days written notice")).toBeNull();
  });
});

describe("a prefix-antonym revision (v31.1)", () => {
  const cases: Array<[string, string, string]> = [
    ["The deposit is <s>refundable</s> non-refundable.", "The deposit is refundable.", "The deposit is non-refundable."],
    ["The licence is <s>exclusive</s> non-exclusive.", "The licence is exclusive.", "The licence is non-exclusive."],
    ["The rights are <s>transferable</s> non-transferable.", "The rights are transferable.", "The rights are non-transferable."],
    ["The offer is <s>revocable</s> irrevocable.", "The offer is revocable.", "The offer is irrevocable."],
    ["定金<s>可退还</s>不可退还。", "定金可退还。", "定金不可退还。"],
    ["本许可为<s>独家</s>非独家许可。", "本许可为独家许可。", "本许可为非独家许可。"],
    ["该授权<s>可撤销</s>不可撤销。", "该授权可撤销。", "该授权不可撤销。"],
    ["乙方<s>承担</s>不承担违约责任。", "乙方承担违约责任。", "乙方不承担违约责任。"],
  ];
  it.each(cases)("flags the struck positive in %s, not the negated replacement", (quote, struck, active) => {
    expect(struckOutMismatch(undefined, undefined, undefined, quote, struck).length).toBe(1);
    expect(struckOutMismatch(undefined, undefined, undefined, quote, active)).toEqual([]);
  });

  it("takes the struck positive out of the passage without touching the negated replacement", () => {
    revisedPage(["The deposit is <s>refundable</s> non-refundable. 定金<s>可退还</s>不可退还。"]);
    const text = "The deposit is refundable non-refundable. 定金可退还不可退还。";
    const out = activeText(PATH, 1, text, "The deposit is refundable.").replace(/\s+/g, " ");
    expect(out).toBe("The deposit is non-refundable. 定金 不可退还。");
  });
});

describe("a clause redline whose replacement drops a topic word (v31.1)", () => {
  const NOTICE = "Notice of termination must be sent by certified mail within 10 days.";
  it("does not flag a sentence that states the replacement's terms", () => {
    const quote = `<s>${NOTICE}</s> Notice must be sent by email within 30 days.`;
    const flags = (claim: string) => struckOutMismatch(undefined, undefined, undefined, quote, claim).length;
    expect(flags("Notice of termination must be sent by email within 30 days.")).toBe(0);
    expect(flags("Notice of termination must be sent by certified mail within 30 days.")).toBe(1);
    expect(flags("Notice must be sent within 10 days.")).toBe(1);
  });

  it("does the same for a Chinese clause", () => {
    const quote = "<s>甲方应在收到发票后15日内付款。</s>甲方应在验收合格后30日内向乙方支付货款。";
    const flags = (claim: string) => struckOutMismatch(undefined, undefined, undefined, quote, claim).length;
    expect(flags("甲方应在验收合格后30日内付款。")).toBe(0);
    expect(flags("甲方应在收到发票后30日内付款。")).toBe(1);
    expect(flags("甲方应在收到发票后15日内付款。")).toBe(1);
  });

  it("does the same for a /StrikeOut annotation", () => {
    const text = `${NOTICE} Notice must be sent by email within 30 days.`;
    const rect = { x: 72, y: 600, width: 420, height: 12 };
    revisedPage([text]);
    docCache.get(PATH)!.annotations = [{ page: 1, subtype: "StrikeOut", rect, quoted: NOTICE } as never];
    const flags = (claim: string) => struckOutMismatch(PATH, 1, [rect], text, claim).length;
    expect(flags("Notice of termination must be sent by email within 30 days.")).toBe(0);
    expect(flags("Notice of termination must be sent by certified mail.")).toBe(1);
  });
});

describe("a duty the revision deleted outright (Codex on #185)", () => {
  it("is still flagged when the sentence keeps it alongside the replacement wording", () => {
    const quote = "<s>Buyer shall pay fees and maintain insurance.</s> Buyer shall reimburse fees.";
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "Buyer shall reimburse fees and maintain insurance.").length).toBe(1);
    expect(struckOutMismatch(undefined, undefined, undefined, quote, "Buyer shall reimburse fees.")).toEqual([]);
  });
});

describe("a struck number or word inside a longer one (D1)", () => {
  const so = (page: string, claim: string) => (revisedPage([page]), struckOutMismatch(PATH, 1, [], page, claim));
  it("is not stated by the longer active value", () => {
    expect(so("合同金额：<s>50万元</s> 150万元。", "合同金额为150万元。")).toEqual([]);
    expect(so("Payment is due within <s>20 days</s> 120 days.", "Payment is due within 120 days.")).toEqual([]);
  });
  it("is still flagged when the sentence states it", () => {
    expect(so("合同金额：<s>50万元</s> 150万元。", "合同金额为50万元。")).toEqual(["~~50万元~~"]);
    expect(so("Payment is due within <s>20 days</s> 120 days.", "Payment is due within 20 days.")).toEqual(["~~20 days~~"]);
  });
  it("is taken out of the active text, not kept by a longer value on the page", () => {
    revisedPage(["Rate: <s>5%</s> 8%. Share: 25%."]);
    expect(activeText(PATH, 1, "Rate: 5% 8%. Share: 25%.", "x")).not.toMatch(/(?<!\d)5%/);
    revisedPage(["Limit: <s>cap</s> floor. Working capital rose."]);
    expect(activeText(PATH, 1, "Limit: cap floor. Working capital rose.", "x")).toMatch(/capital/);
    expect(activeText(PATH, 1, "Limit: cap floor. Working capital rose.", "x")).not.toMatch(/\bcap\b/);
  });
});

describe("a substitution that took out several words (D1)", () => {
  it("flags a sentence restating one of them in its own order", () => {
    revisedPage(["<s>Tenant may assign or sublet this Lease.</s> Tenant can sublet this Lease."]);
    const quote = "<s>Tenant may assign or sublet this Lease.</s> Tenant can sublet this Lease.";
    expect(struckOutMismatch(PATH, 1, [], quote, "Tenant can sublet and may assign the Lease.").length).toBe(1);
    expect(struckOutMismatch(PATH, 1, [], quote, "Tenant can sublet the Lease.")).toEqual([]);
    // Negated, the deleted permission is not stated (Codex on #189).
    expect(struckOutMismatch(PATH, 1, [], quote, "Tenant can sublet but may not assign the Lease.")).toEqual([]);
    expect(struckOutMismatch(PATH, 1, [], quote, "Tenant can sublet but can't assign the Lease.")).toEqual([]);
    // A retained permission's own modal is not the deleted one (Codex on #189).
    const page2 = "<s>Tenant may assign or sublet this Lease.</s> Tenant can sublet this Lease and occupy the premises.";
    revisedPage([page2]);
    expect(struckOutMismatch(PATH, 1, [], page2, "Tenant can sublet this Lease and may occupy the premises.")).toEqual([]);
    expect(struckOutMismatch(PATH, 1, [], page2, "Tenant may assign this Lease and occupy the premises.").length).toBe(1);
  });
});
