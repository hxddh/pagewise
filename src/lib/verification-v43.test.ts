import { afterEach, describe, expect, it } from "vitest";
import { quantities, unstatedQuantities as u } from "./quantities";
import { evaluateClaimAgainstPassage as e } from "./citation-check";
import { isUncitedFactualAnswer } from "./run-citation-check";
import { docCache } from "./doc-cache";
import { locateAcrossOnPagesWithItems, locateOnPage } from "./struck-runs";
import type { TextItemRect } from "./types";

/**
 * v43 verification audit: each case below was a confirmed wrong verdict in
 * v42 — a wrong claim verified, or an honest one flagged.
 */

describe("derived arithmetic binds to the claim's subject (v43 #1)", () => {
  it("rejects arithmetic on operands the claim is not about", () => {
    expect(u("Net margin was 25%.", "Revenue $400M. Net income $60M. R&D $100M.")).toHaveLength(1);
    expect(u("Net margin was 15%.", "Revenue $400M. Net income $60M. R&D $100M.")).toEqual([]);
    expect(u("Asia's share of revenue was 40%.", "Revenue: Asia $30M, Europe $45M, US $75M.")).toHaveLength(1);
    expect(u("Asia's share of revenue was 20%.", "Revenue: Asia $30M, Europe $45M, US $75M. Total revenue $150M.")).toEqual([]);
    expect(u("The average fee was $70.", "Fee A $50, Fee B $60, Fee C $90, Fee D $120.")).toHaveLength(1);
    expect(u("The average fee was $80.", "Fee A $50, Fee B $60, Fee C $90, Fee D $120.")).toEqual([]);
    expect(u("Revenue grew 50% in 2025.", "Revenue 2024 $100M; 2025 $120M. Costs 2025 $150M.")).toHaveLength(1);
    expect(u("Revenue grew 20% in 2025.", "Revenue 2024 $100M; 2025 $120M. Costs 2025 $150M.")).toEqual([]);
    expect(u("Margin rose 3 percentage points.", "Margin 2024: 20%. Margin 2025: 22%. Tax 25%.")).toHaveLength(1);
    expect(u("Margin rose 2 percentage points.", "Margin 2024: 20%. Margin 2025: 22%. Tax 25%.")).toEqual([]);
  });

  it("almost never verifies a random wrong derived claim on a multi-figure income statement", () => {
    const passage =
      "Revenue 2024 $480M; 2025 $560M. Cost of sales 2024 $300M; 2025 $340M. Gross profit 2024 $180M; 2025 $220M. " +
      "R&D 2024 $60M; 2025 $75M. SG&A 2024 $50M; 2025 $55M. Net income 2024 $52M; 2025 $68M.";
    const truth: Record<string, number> = {
      "Revenue grew {x}% in 2025.": (560 / 480 - 1) * 100,
      "Gross margin was {x}% in 2025.": (220 / 560) * 100,
      "Net margin was {x}% in 2025.": (68 / 560) * 100,
      "R&D grew {x}% in 2025.": (75 / 60 - 1) * 100,
      "SG&A grew {x}% in 2025.": (55 / 50 - 1) * 100,
      "Net income grew {x}% in 2025.": (68 / 52 - 1) * 100,
      "Total costs were ${x}M in 2025.": 340 + 75 + 55,
    };
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    let wrong = 0;
    let falseVerified = 0;
    for (const [tpl, value] of Object.entries(truth)) {
      for (let k = 0; k < 40; k += 1) {
        const x = Math.round(rand() * (tpl.includes("$") ? 800 : 120) * 10) / 10;
        if (Math.abs(x - value) <= Math.max(0.03 * Math.abs(value), 0.5)) continue;
        wrong += 1;
        if (u(tpl.replace("{x}", String(x)), passage).length === 0) falseVerified += 1;
      }
    }
    expect(wrong).toBeGreaterThan(200);
    expect(falseVerified / wrong).toBeLessThan(0.02);
    // and the true ones still pass
    expect(u("Revenue grew 16.7% in 2025.", passage)).toEqual([]);
    expect(u("Gross margin was 39.3% in 2025.", passage)).toEqual([]);
    expect(u("Net margin was 12.1% in 2025.", passage)).toEqual([]);
  });

  it("does not read 'more than' / 'less than' as a subtraction cue (#2)", () => {
    expect(u("The fee is more than $50.", "Fee $30. Deposit $80.")).toHaveLength(1);
    expect(u("The fee is less than $50.", "Fee $30. Deposit $80.")).toHaveLength(1);
  });

  it("orders a period change by the years bound to its operands (#7)", () => {
    const p = "Report dated 2025 covering 2024. Revenue H1 $100M, H2 $120M.";
    expect(u("Revenue fell 16.7%.", p)).toHaveLength(1);
    expect(u("Revenue grew 20%.", p)).toEqual([]);
    expect(u("Revenue grew 20%.", "Metric 2025 2024 Revenue $120M $100M")).toEqual([]);
    expect(u("Revenue fell 16.7%.", "Metric 2025 2024 Revenue $120M $100M")).toHaveLength(1);
  });
});

describe("unit-bearing figures need a unit-compatible source (#8)", () => {
  it("never lets a year or a count satisfy a currency or physical amount", () => {
    expect(u("The license fee is $2,024.", "This agreement is dated 2024. The license fee is $1,500.")).toHaveLength(1);
    expect(u("The shipment weighs 5 kg.", "The shipment holds 5000 units.")).toHaveLength(1);
    expect(u("The route is 3 km.", "The company has 3000 employees.")).toHaveLength(1);
    // inherited units still work
    expect(u("Revenue was $120 million.", "(in $ millions) Revenue 120.0 100.0")).toEqual([]);
    expect(u("The fee is $1,500.", "The fee is 1,500.")).toEqual([]);
  });
});

describe("number formats (#13)", () => {
  it("reads European grouping and never lets ambiguity verify a 1000x error", () => {
    expect(u("The amount is EUR 1,500.", "The amount is EUR 1.500.")).toEqual([]);
    expect(u("The amount is EUR 1.5.", "The amount is EUR 1.500.")).toHaveLength(1);
    expect(u("The total is €1,234.56.", "The total is 1 234,56 €.")).toEqual([]);
    expect(u("The total is €1,234.56.", "The total is 1.234,56 €.")).toEqual([]);
  });
  it("keeps three-decimal currency amounts as decimals (Codex on #226)", () => {
    // A dividend of an eighth of a dollar is not $125.
    expect(u("The dividend is $125 per share.", "The dividend is $0.125 per share.")).toHaveLength(1);
    expect(u("The dividend is $0.125 per share.", "The dividend is $0.125 per share.")).toEqual([]);
    expect(u("The price is £1,375.", "The price is £1.375 per unit.")).toHaveLength(1);
    expect(u("The fee is €125.", "The fee is €0.125.")).toHaveLength(1);
    // Two or more dot groups are grouping in any currency.
    expect(u("The total is $1,234,567.", "The total is $1.234.567.")).toEqual([]);
  });
  it("reads 千 after a digit, banner cells that look like years, ranges in words, ambiguous slash dates", () => {
    expect(u("合同金额为3千万元。", "合同金额为30,000,000元。")).toEqual([]);
    expect(u("合同金额为3千元。", "合同金额为30,000,000元。")).toHaveLength(1);
    expect(u("Revenue was $1,950 million.", "(in $ millions) Revenue 1950 1800")).toEqual([]);
    // A year header above a row of figures is not an amount (Codex on #226).
    expect(u("Revenue was $2025 million.", "(in $ millions)\n2024 2025\n100 120")).toHaveLength(1);
    expect(u("Revenue was $2024 million.", "(in $ millions)\n2024 2025\r\n100 120")).toHaveLength(1);
    expect(u("Revenue was $120 million.", "(in $ millions)\n2024 2025\n100 120")).toEqual([]);
    expect(u("The term is 5-10 years.", "The term is five to ten years.")).toEqual([]);
    expect(u("Signed 01/03/2025.", "Signed on 1 March 2025.")).toEqual([]);
    expect(u("Signed 01/03/2025.", "Signed on 3 January 2025.")).toEqual([]);
    expect(u("Signed 01/03/2025.", "Signed on 5 March 2025.")).toHaveLength(1);
  });
});

describe("negation acknowledgement is word-level (#4)", () => {
  it("does not take 不 inside 不动产 or 非 in 非公开 for a negation", () => {
    expect(e("乙方可以出售该不动产。", "乙方不得出售该不动产。", "乙方不得出售该不动产").length).toBeGreaterThan(0);
    expect(
      e("乙方可以向第三方披露非公开信息。", "乙方不得向第三方披露任何非公开信息。", "乙方不得向第三方披露任何非公开信息").length,
    ).toBeGreaterThan(0);
    expect(
      e(
        "The Licensee may sublicense the Software without the Licensor's consent.",
        "The Licensee shall not sublicense the Software without the Licensor's prior written consent.",
        "shall not sublicense the Software",
      ).length,
    ).toBeGreaterThan(0);
    expect(e("Fees can be refunded at no extra cost.", "All fees are non-refundable.", "All fees are non-refundable").length).toBeGreaterThan(0);
  });
  it("still accepts honest negative restatements", () => {
    expect(e("乙方不得出售该不动产。", "乙方不得出售该不动产。", "乙方不得出售该不动产")).toEqual([]);
    expect(e("乙方无权出售该不动产。", "乙方不得出售该不动产。", "乙方不得出售该不动产")).toEqual([]);
    expect(e("The Licensee may not sublicense the Software.", "The Licensee shall not sublicense the Software.", "shall not sublicense the Software")).toEqual([]);
    expect(e("Fees are not refundable.", "All fees are non-refundable.", "All fees are non-refundable")).toEqual([]);
    expect(e("Sublicensing is prohibited without consent.", "The Licensee shall not sublicense the Software.", "shall not sublicense the Software")).toEqual([]);
  });
});

describe("bounds (#5, #11)", () => {
  it("catches an upper bound read as permissive or as a floor", () => {
    expect(e("Liability may exceed $1M.", "Liability shall not exceed $1M.", "Liability shall not exceed $1M").length).toBeGreaterThan(0);
    expect(
      e("Liquidated damages are at least 5%.", "Liquidated damages are maximum 5% of the contract value.", "maximum 5% of the contract value").length,
    ).toBeGreaterThan(0);
    expect(e("Damages are at least 5%.", "Damages are subject to a cap of 5%.", "a cap of 5%").length).toBeGreaterThan(0);
    expect(e("The fee can be more than 5%.", "The fee is no more than 5%.", "no more than 5%").length).toBeGreaterThan(0);
    expect(e("违约金至少为5%。", "违约金最高为合同金额的5%。", "违约金最高为合同金额的5%").length).toBeGreaterThan(0);
    expect(e("违约金至少为5%。", "违约金不超过合同金额的5%。", "违约金不超过合同金额的5%").length).toBeGreaterThan(0);
    expect(e("Liability is capped at $1M.", "Liability shall not exceed $1M.", "Liability shall not exceed $1M")).toEqual([]);
    expect(e("Liability cannot exceed $1M.", "Liability shall not exceed $1M.", "Liability shall not exceed $1M")).toEqual([]);
  });
  it("reads a deadline before an event as a minimum lead time", () => {
    expect(
      e(
        "Notice must be given at least 30 days before renewal.",
        "Notice must be given no later than 30 days before renewal.",
        "no later than 30 days before renewal",
      ),
    ).toEqual([]);
    expect(
      e(
        "Notice must be given at least 30 days prior to the renewal date.",
        "Notice shall be given not later than 30 days prior to the renewal date.",
        "not later than 30 days prior to the renewal date",
      ),
    ).toEqual([]);
  });
});

describe("roles (#6)", () => {
  it("keeps 许可方 and 被许可方 apart, and reads the agent of a passive", () => {
    expect(e("许可方应支付许可费。", "被许可方应支付许可费。", "被许可方应支付许可费").length).toBeGreaterThan(0);
    expect(e("被许可方应支付许可费。", "被许可方应支付许可费。", "被许可方应支付许可费")).toEqual([]);
    expect(
      e("The Seller bears all shipping costs.", "All shipping costs are borne by the Buyer.", "All shipping costs are borne by the Buyer").length,
    ).toBeGreaterThan(0);
    expect(e("The Buyer bears all shipping costs.", "All shipping costs are borne by the Buyer.", "All shipping costs are borne by the Buyer")).toEqual([]);
    expect(e("运输费用由卖方承担。", "运输费用由买方承担。", "运输费用由买方承担").length).toBeGreaterThan(0);
  });
});

describe("honest claims stay verified (#9, #10)", () => {
  const slice = { headers: ["Metric", "2024", "2025"], cells: ["Revenue", "$100.0M", "$120.0M"] };
  const passage = "Metric 2024 2025 Revenue $100.0M $120.0M";
  it("does not flag a comparison that cites both periods", () => {
    expect(e("In 2025 revenue reached $120.0M, up from $100.0M.", passage, "Revenue", { tableSlice: slice })).toEqual([]);
    expect(e("Revenue grew 20% in 2025 from $100.0M.", passage, "Revenue", { tableSlice: slice })).toEqual([]);
    expect(e("Revenue was $100.0M in 2025.", passage, "Revenue", { tableSlice: slice }).length).toBeGreaterThan(0);
  });
  it("scopes a prohibition to the quoted clause", () => {
    expect(
      e(
        "Payment is due within 30 days of invoice.",
        "Payment is due within 30 days of invoice and the Supplier shall not charge interest on late amounts.",
        "Payment is due within 30 days of invoice",
      ),
    ).toEqual([]);
    expect(
      e(
        "Payment is due within 30 days.",
        "The Supplier shall not charge setup fees; payment is due within 30 days.",
        "payment is due within 30 days",
      ),
    ).toEqual([]);
    expect(
      e(
        "Assignment by the Buyer requires the Seller's written consent.",
        "The Buyer shall not assign this Agreement without the Seller's written consent.",
        "The Buyer shall not assign this Agreement without the Seller's written consent",
      ),
    ).toEqual([]);
    expect(
      e(
        "The Buyer may assign this Agreement.",
        "The Buyer shall not assign this Agreement without the Seller's written consent.",
        "The Buyer shall not assign this Agreement without the Seller's written consent",
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe("uncited-answer detection ignores punctuation inside quotes (#12)", () => {
  it("treats a fully cited answer whose quotes hold sentence ends as cited", () => {
    const answer =
      'The term is 24 months〔p2 "The initial term is 24 months. It renews automatically."〕. ' +
      'Either party may terminate on 90 days notice〔p3 "Either party may terminate. Notice of 90 days is required."〕. ' +
      '违约金为合同金额的5%〔p4 "违约金为合同金额的5%。逾期另计。"〕。';
    expect(isUncitedFactualAnswer(answer)).toBe(false);
  });
});

describe("performance (#14)", () => {
  it("parses long numeral runs in linear time", () => {
    let t = performance.now();
    quantities("一".repeat(50_000));
    expect(performance.now() - t).toBeLessThan(400);
    t = performance.now();
    quantities("一二三四五六七八九十百千万1 ".repeat(4000).slice(0, 50_000));
    expect(performance.now() - t).toBeLessThan(400);
  });
  it("projects banner scales in linear time", () => {
    const cells = Array.from({ length: 4000 }, (_, i) => String(100 + (i % 700))).join(" ");
    const t = performance.now();
    u("Revenue was $5 million.", `(in $ millions) ${cells}`);
    expect(performance.now() - t).toBeLessThan(400);
  });
});

const PATH = "/docs/v43-redline.pdf";
const run = (text: string, y = 600): TextItemRect => ({ text, rect: { x: 72, y, width: 420, height: 12 } });
function revised(pages: string[]): void {
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "v43-redline.pdf",
    kind: "pdf",
    totalPages: pages.length,
    pages: pages.map((text, i) => ({ page: i + 1, text, source: "native" as const })),
  });
}

describe("redline coverage is per character (#3, #15)", () => {
  afterEach(() => docCache.clear());

  it("flags a quote of deleted wording inside a run that also has live wording", () => {
    revised(["Seller shall <s>not</s> be liable for delays."]);
    const items = [run("Seller shall not be liable for delays.")];
    const found = locateOnPage(PATH, 1, items, "Seller shall not be liable for delays");
    expect(found.outcome.status).toBe("located");
    const passage = found.items.map((i) => i.text).join(" ");
    const reasons = e("The Seller is not liable for delays.", passage, "Seller shall not be liable for delays", {
      struckOnly: found.struckOnly,
      struckWords: found.struckWords,
    });
    expect(reasons.length).toBeGreaterThan(0);

    revised(["Fees: <s>All payments are non-refundable.</s> Refunds are available within 30 days."]);
    const items2 = [run("Fees: All payments are non-refundable. Refunds are available within 30 days.")];
    const found2 = locateOnPage(PATH, 1, items2, "All payments are non-refundable");
    expect(found2.outcome.status).toBe("located");
    expect(found2.struckOnly).toBe(true);
  });

  it("does not flag an honest claim over a quote spanning a struck word, on one page or across two", () => {
    revised(["The Supplier must deliver <s>promptly</s> within 30 days."]);
    const one = locateOnPage(PATH, 1, [run("The Supplier must deliver promptly within 30 days.")], "The Supplier must deliver promptly within 30 days");
    expect(one.outcome.status).toBe("located");
    expect(one.struckOnly).toBeFalsy();
    const passage1 = one.items.map((i) => i.text).join(" ");
    expect(
      e("The Supplier must deliver within 30 days.", passage1, "The Supplier must deliver promptly within 30 days", {
        struckOnly: one.struckOnly,
        struckWords: one.struckWords,
      }),
    ).toEqual([]);

    revised(["The Supplier must deliver <s>promptly</s>", "within 30 days of the order."]);
    const a = [run("The Supplier must deliver promptly")];
    const b = [run("within 30 days of the order.")];
    const cross = locateAcrossOnPagesWithItems(PATH, 1, a, b, "The Supplier must deliver promptly within 30 days");
    expect(cross).not.toBeNull();
    expect(cross!.struckOnly).toBeFalsy();
    const passage2 = `${cross!.itemsA.map((i) => i.text).join(" ")}\n${cross!.itemsB.map((i) => i.text).join(" ")}`;
    expect(
      e("The Supplier must deliver within 30 days.", passage2, "The Supplier must deliver promptly within 30 days", {
        struckOnly: cross!.struckOnly,
        struckWords: cross!.struckWords,
      }),
    ).toEqual([]);
  });
});
