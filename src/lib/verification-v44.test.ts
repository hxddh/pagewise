import { afterEach, describe, expect, it } from "vitest";
import { checkTraceable } from "./agent-tools/finding-gate";
import { evaluateClaimAgainstPassage as e } from "./citation-check";
import { docCache } from "./doc-cache";
import {
  anchorKey,
  cachedPlacement,
  clearFindingAnchors,
  itemCache,
  placementsRevision,
} from "./finding-anchor-cache";
import type { TextItemRect } from "./types";
import { extractCitations, extractMalformedCitations, hideOpenCitation } from "./citations";
import { quantities, unstatedQuantities as u } from "./quantities";

/**
 * v44 verification audit: each case below was a confirmed wrong verdict or
 * a dropped citation in v43, with the honest restatements that must still pass.
 */

describe("page citation spellings (v44 P2-1)", () => {
  const pages = (s: string) => extractCitations(s).map((c) => [c.pages, c.quote]);

  it("reads `page N`, `pp. N-M`, `pN-pM` and `第N页` as citations", () => {
    expect(pages('Revenue rose〔page 12 "the Company shall"〕.')).toEqual([[[12], "the Company shall"]]);
    expect(pages('〔Page 12: "q"〕')).toEqual([[[12], "q"]]);
    expect(pages('〔pages 3-4 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages('〔pp. 3-4 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages('〔pg. 7 "q"〕')).toEqual([[[7], "q"]]);
    expect(pages('〔p12-p13 "q"〕')).toEqual([[[12, 13], "q"]]);
    expect(pages('收入增长〔第12页 "公司应当"〕。')).toEqual([[[12], "公司应当"]]);
    expect(pages('〔第 3-4 页 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages("〔第3至4页 「q」〕")).toEqual([[[3, 4], "q"]]);
  });

  it("still leaves prose in brackets alone and still flags a range too wide", () => {
    expect(pages('〔pagination "q"〕')).toEqual([]);
    expect(extractMalformedCitations('〔pagination "q"〕')).toEqual([]);
    expect(pages("财税〔2024〕3号")).toEqual([]);
    expect(extractMalformedCitations('〔page 2-40 "q"〕')).toHaveLength(1);
    expect(extractMalformedCitations('〔第2-40页 "q"〕')).toHaveLength(1);
  });

  it("hides a half-streamed `第` or `page` marker", () => {
    expect(hideOpenCitation('Revenue rose〔第12')).toBe("Revenue rose");
    expect(hideOpenCitation('Revenue rose〔page 1')).toBe("Revenue rose");
  });
});

describe("a mismatch shows the figure as written (v44 P2-3)", () => {
  it("reports `$5bn`, not `$5`", () => {
    expect(u("Revenue was $5bn.", "Revenue was $5,000,000.").map((q) => q.text)).toEqual(["$5bn"]);
    expect(u("Revenue was €2.5bn.", "Revenue was €2,500,000.").map((q) => q.text)).toEqual(["€2.5bn"]);
    expect(u("The loan is USD 3mn.", "The loan is USD 3,000.").map((q) => q.text)).toEqual(["USD 3mn"]);
  });

  it("reads `bn` / `mn` / `mm` as scales, so the honest restatement passes", () => {
    expect(u("Revenue was $5bn.", "Revenue was $5 billion.")).toEqual([]);
    expect(u("Revenue was $5mm.", "Revenue was $5,000,000.")).toEqual([]);
    expect(u("Revenue was 4bn.", "Revenue was 4 billion.")).toEqual([]);
  });

  it("keeps millimetres as a length", () => {
    expect(quantities("The plate is 5mm thick.")[0]).toMatchObject({ text: "5", dimension: "length" });
    expect(u("The plate is 5mm thick.", "Plate thickness: 5 mm.")).toEqual([]);
    expect(u("The plate is 5mm thick.", "Plate thickness: 5 cm.")).toHaveLength(1);
  });
});

describe("the record gate leaves nothing in the placement cache (v44 P2-4)", () => {
  const PATH = "/v44/gate.pdf";
  const TEXT = "The Supplier shall deliver 500 units by March 2025.";
  afterEach(() => {
    clearFindingAnchors(PATH);
    docCache.clear();
  });

  it("checks a draft without storing a `draft-…` placement or waking subscribers", async () => {
    docCache.set({
      path: PATH,
      name: "gate.pdf",
      kind: "pdf",
      totalPages: 1,
      pages: [{ page: 1, text: TEXT, source: "native" as const }],
    });
    const runs: TextItemRect[] = [{ text: TEXT, rect: { x: 40, y: 100, width: 420, height: 12 } }];
    itemCache.set(anchorKey(PATH, 1), Promise.resolve({ items: runs, reason: "ok" as const, source: "text" as const }));
    const evidence = "shall deliver 500 units";
    const before = placementsRevision();

    expect(await checkTraceable(PATH, { pages: [1], claim: "The Supplier delivers 500 units.", evidence, stamp: "s" })).toBeNull();
    const refused = await checkTraceable(PATH, { pages: [1], claim: "The Supplier delivers 600 units.", evidence, stamp: "s" });
    expect(refused?.mismatch).toEqual(["600"]);

    expect(cachedPlacement(PATH, `draft-1-${evidence.length}`)).toBeNull();
    expect(placementsRevision()).toBe(before);
  });
});

/** The claim checked against `passage`, quoting all of it. */
const against = (claim: string, passage: string, quote = passage) => e(claim, passage, quote);

describe("prohibitions on the subject or the event (v44 P1-1)", () => {
  it("flags a claim that allows what the clause prohibits", () => {
    const claim = "The Supplier may subcontract the work.";
    expect(against(claim, "The Supplier will not subcontract the work.")).toEqual(["will not"]);
    expect(against(claim, "The Supplier cannot subcontract the work.")).toEqual(["cannot"]);
    expect(against(claim, "Neither party may subcontract the work.")).toEqual(["Neither party"]);
    expect(against(claim, "No party shall subcontract the work.")).toEqual(["No party"]);
    expect(against(claim, "The Supplier shall in no event subcontract the work.")).toEqual(["in no event"]);
    expect(against(claim, "Under no circumstances may the Supplier subcontract the work.")).toHaveLength(1);
    expect(against("Either party may assign this Agreement.", "Neither party may assign this Agreement.")).toHaveLength(1);
    // A prohibition with a condition is not judged (Codex on #229: guessing whether a claim keeps
    // the condition kept producing false alarms), so this one is a known miss.
    expect(against("Either party may assign.", "No party may assign this Agreement without consent.")).toEqual([]);
  });

  it("flags the Chinese forms", () => {
    expect(against("乙方可以转让本合同。", "乙方不能转让本合同。")).toEqual(["不能"]);
    expect(against("乙方可以转让本合同。", "乙方不可以转让本合同。")).toEqual(["不可以"]);
    expect(against("任何一方可以转让本合同。", "任何一方均不得转让本合同。")).toHaveLength(1);
    expect(against("卖方对间接损失承担责任。", "在任何情况下卖方均不对间接损失承担责任。")).toHaveLength(1);
  });

  it("passes an honest restatement", () => {
    const consent = "Neither party may assign this Agreement without the other party's prior written consent.";
    expect(against("Assignment requires the other party's consent.", consent)).toEqual([]);
    expect(against("Neither party may assign without consent.", consent)).toEqual([]);
    expect(against("Assignment requires the other party's consent.", "No party may assign this Agreement without the other party's consent.")).toEqual([]);
    expect(against("The Supplier may subcontract only with consent.", "The Supplier cannot subcontract the work without the Buyer's consent.")).toEqual([]);
    expect(against("转让须经对方同意。", "未经对方书面同意，任何一方均不得转让本合同。")).toEqual([]);
    expect(against("乙方不能转让本合同。", "乙方不能转让本合同。")).toEqual([]);
    expect(against("The Supplier won't subcontract the work.", "The Supplier cannot subcontract the work.")).toEqual([]);
  });

  it("leaves `will not be liable`, bounds, `no later than` and `at no extra cost` alone", () => {
    expect(against("The Supplier is not liable for indirect damages.", "The Supplier will not be liable for indirect damages.")).toEqual([]);
    expect(against("The Supplier is not liable for indirect damages.", "In no event will the Supplier be liable for indirect damages.")).toEqual([]);
    expect(against("Liability is capped at $1 million.", "In no event shall liability exceed $1 million.")).toEqual([]);
    expect(against("The system handles up to 100 requests per second.", "The system cannot handle more than 100 requests per second.")).toEqual([]);
    expect(against("Payment is due within 30 days.", "Payment will be made no later than 30 days after invoice.")).toEqual([]);
    expect(against("Upgrades are provided at no extra cost.", "Upgrades will be provided at no extra cost.")).toEqual([]);
    expect(against("Consent may be withheld only on reasonable grounds.", "Consent will not be unreasonably withheld.")).toEqual([]);
  });

  it("holds a claim only to the verb the prohibition governs, and to its condition", () => {
    expect(against("Revenue is recognised on delivery.", "Revenue will not be recognised until delivery.")).toEqual([]);
    expect(against("Amendments must be in writing.", "No amendment shall be effective unless in writing.")).toEqual([]);
    expect(against("Each party bears its own costs.", "Neither party shall be entitled to recover its costs from the other.")).toEqual([]);
    expect(against("The warranty lasts 12 months.", "The warranty cannot be extended beyond 12 months.")).toEqual([]);
  });
});

describe("a negation the clause does not have (v44 P1-2)", () => {
  it("flags a claim that adds one", () => {
    expect(against("Employees may not disclose information.", "Employees may disclose information.")).toEqual([
      "not disclose (negation added)",
    ]);
    expect(against("The warranty is not transferable.", "The warranty is transferable.")).toHaveLength(1);
    expect(against("The warranty is non-transferable.", "The warranty is transferable.")).toHaveLength(1);
    expect(against("The Employee shall not compete.", "The Employee may compete.")).toHaveLength(1);
    expect(against("The Licensee may use but not sublicense the Software.", "The Licensee may use and sublicense the Software.")).toHaveLength(1);
    expect(against("员工不得披露该信息。", "员工可以披露该信息。")).toEqual(["不得披露 (negation added)"]);
  });

  it("passes a negation on both sides, an idiom, or a negation of something else", () => {
    expect(against("Employees may not disclose information.", "Employees may not disclose information.")).toEqual([]);
    expect(against("Upgrades are provided at no extra cost.", "Upgrades are provided free of charge.")).toEqual([]);
    expect(against("Payment is due no later than 30 days after invoice.", "Payment is due within 30 days after invoice.")).toEqual([]);
    expect(against("It is not only the Seller who pays.", "The Seller pays the freight.")).toEqual([]);
    expect(against("Revenue did not decline.", "Revenue rose 5%.")).toEqual([]);
    expect(against("The Supplier is not required to subcontract.", "The Supplier may subcontract the work.")).toEqual([]);
    expect(against("The price does not include taxes.", "The price includes delivery.")).toEqual([]);
    expect(against("Nothing prevents the Buyer from reselling the goods.", "The Buyer may resell the goods.")).toEqual([]);
    expect(against("该合同不可抗力条款适用。", "该合同不可抗力条款适用。")).toEqual([]);
  });

  it("passes an exception the clause allows, or a negation the passage states elsewhere", () => {
    expect(against("The tenant may not sublet without consent.", "The tenant may sublet with the landlord's consent.")).toEqual([]);
    expect(against("Employees may not disclose information to others.", "Employees may disclose information only to auditors.")).toEqual([]);
    expect(against("员工未经同意不得披露该信息。", "员工经公司同意可以披露该信息。")).toEqual([]);
    expect(
      e(
        "Employees may not disclose information to competitors.",
        "Employees may disclose information to auditors. Employees may not disclose information to competitors.",
        "may disclose information to auditors",
      ),
    ).toEqual([]);
    expect(
      e("The Licensee may not modify the Software.", "The Licensee may use the Software. Modification of the Software is prohibited.", "may use the Software"),
    ).toEqual([]);
  });
});

describe("the period a rate is per (v44 P1-4b)", () => {
  it("flags a rate or amount put per another period", () => {
    expect(u("The fee is 1.5% per month.", "The fee is 1.5% per year.").map((q) => q.text)).toEqual(["1.5% per month"]);
    expect(u("Rent is $500 a month.", "The annual rent is $500.").map((q) => q.text)).toEqual(["$500 a month"]);
    expect(u("Interest is 5% p.a.", "Interest is 5% per month.")).toHaveLength(1);
    expect(u("年利率为5%。", "月利率为5%。")).toHaveLength(1);
    expect(u("租金为5000元/年。", "租金为每月5000元。")).toHaveLength(1);
  });

  it("passes the same period however written, and a figure with no period", () => {
    expect(u("The fee is 1.5% per month.", "The fee is 1.5% per month.")).toEqual([]);
    expect(u("The fee is 1.5%.", "The fee is 1.5% per year.")).toEqual([]);
    expect(u("The fee is 1.5% per month.", "The fee is 1.5%.")).toEqual([]);
    expect(u("Interest accrues at 18% per annum.", "Interest accrues at 1.5% per month (18% per year).")).toEqual([]);
    expect(u("Rent is $500 a month.", "The monthly rent is $500.")).toEqual([]);
    expect(u("The fee rises 3% each year.", "The fee increases by 3% annually.")).toEqual([]);
    expect(u("租金为5000元/月。", "租金为每月5000元。")).toEqual([]);
    expect(u("The loan is repaid in 5 payments.", "The loan is repaid in 5 monthly payments.")).toEqual([]);
  });
});

describe("a loss is not a profit (v44 P1-3)", () => {
  it("flags a loss over a figure the passage states as income", () => {
    expect(u("Net loss was $5 million.", "Net income was $5 million.").map((q) => q.text)).toEqual(["$5 million"]);
    expect(u("The company reported a loss of $5 million.", "The company reported net income of $5 million.")).toHaveLength(1);
    expect(e("Net loss was $5 million.", "Net income was $5 million.", "Net income was")).toEqual(["$5 million"]);
    expect(u("公司净亏损500万元。", "公司净利润为500万元。")).toHaveLength(1);
  });

  it("does not bind a figure between two different years (Codex on #229)", () => {
    const p = "In 2024, the board approved investments of $10 million for 2025.";
    expect(e("In 2024, the board approved investments of $10 million.", p, p)).toEqual([]);
  });
  it("reads 'in 2023 dollars' as a price base, not the year of the figure (Codex on #229)", () => {
    const p = "In 2024, revenue was $10 million in 2023 dollars.";
    expect(e("Revenue in 2024 was $10 million in constant dollars.", p, p)).toEqual([]);
    const zh = "2024年按2023年不变价格计算的营业收入为1000万元。";
    expect(e("2024年营业收入为1000万元。", zh, zh)).toEqual([]);
  });
  it("does not read a count as a profit figure (Codex on #229)", () => {
    const p = "Net income was $5 million after 200 customers departed.";
    expect(e("The company lost 200 customers.", p, p)).toEqual([]);
  });
  it("passes a claim that denies a loss over income (Codex on #229)", () => {
    const p = "The company reported net income of $5 million.";
    expect(e("The company did not record a loss of $5 million.", p, p)).toEqual([]);
  });
  it("passes a loss over income the passage calls negative (Codex on #229)", () => {
    const p = "Net income was negative $5 million.";
    expect(e("Net loss was $5 million.", p, p)).toEqual([]);
    const zh = "净利润为负500万元。";
    expect(e("净亏损500万元。", zh, zh)).toEqual([]);
  });
  it("does not read a calendar year as a profit figure (Codex on #229)", () => {
    const p = "Net income in 2024 was $3 million, with an operating loss of $5 million.";
    expect(u("Operating loss in 2024 was $5 million.", p)).toEqual([]);
    expect(e("Operating loss in 2024 was $5 million.", p, p)).toEqual([]);
  });
  it("passes a loss the passage states, and a loss word about another figure", () => {
    expect(u("Net loss was $5 million.", "Net loss was $5 million.")).toEqual([]);
    expect(u("Net loss was $5 million.", "Net income (loss): $5 million")).toEqual([]);
    expect(u("Operating loss was $1.2 million.", "Operating income (loss) ($1,200,000)")).toEqual([]);
    expect(u("Despite a loss of customers, net income was $5 million.", "Net income was $5 million.")).toEqual([]);
    expect(
      u("Net income was $20 million, after a $5 million loss on disposal.", "Net income was $20 million, including a $5 million loss on disposal."),
    ).toEqual([]);
    expect(u("Net income fell to $5 million.", "Net income was $5 million.")).toEqual([]);
    expect(u("The loss ratio was 60%.", "Underwriting profit margin was 60%.")).toEqual([]);
    expect(
      u("Net loss was $5 million, compared with net income of $3 million.", "Net income was $3 million in 2023 and net loss was $5 million in 2024."),
    ).toEqual([]);
  });
});

describe("a figure put in the wrong year in prose (v44 P1-4a)", () => {
  const twoYears = "Revenue was $10 million in 2024 and $8 million in 2023.";

  it("flags a figure the passage pairs with another year", () => {
    expect(e("Revenue rose to $10 million in 2023.", twoYears, "Revenue was $10 million")).toEqual(["$10 million (2024, not 2023)"]);
    expect(
      e("Revenue was $8 million in 2024.", "Revenue for 2024 was $10 million, up from $8 million for 2023.", "Revenue for 2024"),
    ).toEqual(["$8 million (2023, not 2024)"]);
    expect(
      e("In 2023, revenue was $10 million.", "In 2024, revenue was $10 million. In 2023, revenue was $8 million.", "revenue was $10 million"),
    ).toHaveLength(1);
    expect(e("2023年营业收入为1000万元。", "2024年营业收入为1000万元，2023年营业收入为800万元。", "营业收入为1000万元")).toHaveLength(1);
  });

  it("passes the right year, a baseline, `respectively`, and a figure the passage gives two years", () => {
    expect(e("Revenue rose to $10 million in 2024.", twoYears, "Revenue was $10 million")).toEqual([]);
    expect(e("Revenue rose to $10 million in 2024 from $8 million.", twoYears, "Revenue was $10 million")).toEqual([]);
    expect(e("Revenue was $10 million in 2024, up from $8 million.", twoYears, "Revenue was $10 million")).toEqual([]);
    expect(e("Revenue was $8 million in 2023 and $10 million in 2024.", twoYears, "Revenue was $10 million")).toEqual([]);
    expect(
      e("Revenue was $10 million in 2024.", "Revenue was $10 million and $8 million in 2024 and 2023, respectively.", "Revenue was"),
    ).toEqual([]);
    expect(
      e("Revenue was $10 million in 2024.", "Revenue was $10 million in 2023; capex was $10 million in 2024.", "Revenue was"),
    ).toEqual([]);
    expect(
      e("Revenue was $10 million in fiscal 2024.", "In fiscal 2024 revenue was $10 million; in fiscal 2023 it was $8 million.", "revenue was"),
    ).toEqual([]);
    expect(e("The 2023 revenue figure was restated to $10 million.", twoYears, "Revenue was $10 million")).toEqual([]);
  });

  it("does not read a year before `and $10 million` as a range in dollars", () => {
    expect(u("Revenue was $8 million in 2023 and $10 million in 2024.", twoYears)).toEqual([]);
    expect(u("The fee is 10 to 15 days.", "The fee is 10 to 15 days.")).toEqual([]);
    expect(u("租金为10至15万元。", "租金为10万元至15万元。")).toEqual([]);
  });
});

describe("role swaps in ownership and across languages (v44 P2-2)", () => {
  it("flags the other party as owner, and a Chinese claim naming the other party", () => {
    expect(against("The Licensee owns all IP.", "The Licensor owns all IP.")).toEqual(["role swap: licensee vs licensor"]);
    expect(against("买方承担运费。", "All shipping costs are borne by the Seller.")).toEqual(["role swap: buyer vs seller"]);
    expect(against("The Buyer pays the freight.", "运费由卖方承担。")).toHaveLength(1);
    expect(against("承租人支付维修费用。", "The Landlord shall pay for all repairs.")).toHaveLength(1);
  });

  it("passes the same party in either language, another object, or both parties", () => {
    expect(against("The Licensor owns all IP.", "The Licensor owns all IP.")).toEqual([]);
    expect(against("卖方承担运费。", "All shipping costs are borne by the Seller.")).toEqual([]);
    expect(against("The Seller pays the freight.", "运费由卖方承担。")).toEqual([]);
    expect(against("许可方拥有全部知识产权。", "The Licensor owns all intellectual property.")).toEqual([]);
    expect(against("The Licensee owns its own data.", "The Licensor owns all IP in the Software.")).toEqual([]);
    expect(against("The Licensor owns the Software and the Licensee owns its data.", "The Licensor owns the Software.")).toEqual([]);
    expect(against("Title passes to the Buyer on payment.", "The Seller retains title until the Buyer pays in full.")).toEqual([]);
  });
});

// Codex on #229: a `non-` term the passage itself states is not an added negation.
describe("non- terms stated by the passage", () => {
  it("passes a verbatim claim with a non- term beside its positive", () => {
    for (const s of [
      "Non-current assets include current investments.",
      "Non-executive directors oversee executive remuneration.",
    ]) {
      expect(e(s, s, s), s).toEqual([]);
    }
  });
  it("still flags a non- term the passage does not have", () => {
    const passage = "The licence is transferable to affiliates.";
    expect(e("The licence is non-transferable.", passage, passage)).not.toEqual([]);
  });
});

// Codex on #229: a restriction restates a prohibition; it does not contradict it.
describe("restrictive paraphrases of a prohibition", () => {
  const kept: [string, string][] = [
    ["Assignment is restricted.", "Neither party may assign this Agreement."],
    ["Assignment is restricted.", "The Supplier shall not assign this Agreement."],
    ["Disclosure is limited.", "The Recipient will not disclose Confidential Information."],
    ["Assignment requires the other party's consent.", "Neither party may assign this Agreement."],
    ["Subletting is subject to the Landlord's approval.", "The Tenant shall not sublet the Premises."],
    ["转让受到限制。", "任何一方均不得转让本协议。"],
    ["转让须经对方同意。", "任何一方均不得转让本协议。"],
  ];
  it("passes them", () => {
    for (const [claim, passage] of kept) expect(e(claim, passage, passage), claim).toEqual([]);
  });
  it("still flags a claim that grants what the clause prohibits", () => {
    for (const [claim, passage] of [
      ["Either party may assign this Agreement.", "Neither party may assign this Agreement."],
      ["The Supplier may assign this Agreement.", "The Supplier shall not assign this Agreement."],
      ["Assignment is unrestricted.", "Neither party may assign this Agreement."],
    ] as const) {
      expect(e(claim, passage, passage), claim).not.toEqual([]);
    }
  });
});

// Codex on #229: timing restated with "at"; each party's own background IP.
describe("conditions restated with 'at', and each party's own property", () => {
  it("passes recognition at delivery over 'cannot … before delivery'", () => {
    const p = "Revenue cannot be recognised before delivery.";
    expect(e("Revenue is recognised at delivery.", p, p)).toEqual([]);
  });
  it("does not judge a prohibition with an exception or condition (Codex on #229)", () => {
    const p = "No party may assign this Agreement except the Supplier.";
    expect(e("The Supplier may assign this Agreement.", p, p)).toEqual([]);
  });
  it("does not judge a 'shall not' clause with a named exception", () => {
    const p = "The Supplier shall not assign this Agreement except to an Affiliate.";
    expect(e("The Supplier may assign this Agreement to an Affiliate.", p, p)).toEqual([]);
  });
  it("does not judge a passage that allows the verb to one actor and forbids it to another (Codex on #229)", () => {
    const p = "The Supplier may disclose information, but the Customer cannot disclose information.";
    expect(e("The Supplier may disclose information.", p, p)).toEqual([]);
    const zh = "供应商可以披露信息，但客户不能披露信息。";
    expect(e("供应商可以披露信息。", zh, zh)).toEqual([]);
  });
  it("does not judge a prohibition when the passage states the verb on another object (Codex on #229)", () => {
    const p = "The Supplier will not disclose customer data and will disclose product specifications.";
    expect(e("The Supplier will disclose product specifications.", p, "will disclose product specifications")).toEqual([]);
  });
  it("still flags a grant over an unconditional prohibition", () => {
    const p = "Neither party may assign this Agreement.";
    expect(e("Either party may assign this Agreement at any time.", p, p)).not.toEqual([]);
  });
  it("passes ownership of its own background IP where each party keeps its own", () => {
    const passage =
      "Each party retains ownership of its background intellectual property. The Licensor owns its background intellectual property.";
    const quote = "The Licensor owns its background intellectual property.";
    expect(e("The Licensee owns its background intellectual property.", passage, quote)).toEqual([]);
  });
  it("passes 'need not' over a discretionary act (Codex on #229)", () => {
    const p = "The Supplier may disclose information at its sole discretion.";
    expect(e("The Supplier need not disclose information.", p, p)).toEqual([]);
    expect(e("The Supplier is not required to disclose information.", p, p)).toEqual([]);
  });
  it("passes a negative restatement of 'failed to' (Codex on #229)", () => {
    const p = "The Supplier failed to deliver the goods.";
    expect(e("The Supplier did not deliver the goods.", p, p)).toEqual([]);
  });
  it("passes a negative restatement of 'prevents … from' (Codex on #229)", () => {
    const p = "The agreement prevents the Supplier from disclosing confidential information.";
    expect(e("The Supplier cannot disclose confidential information.", p, p)).toEqual([]);
  });
  it("passes a claim that denies ownership to the other party (Codex on #229)", () => {
    const p = "The Licensor is the sole owner of all intellectual property.";
    expect(e("The Licensee owns no intellectual property.", p, p)).toEqual([]);
  });
  it("still flags a swapped owner of the same property", () => {
    const p = "The Licensor owns all intellectual property in the Software.";
    expect(e("The Licensee owns all intellectual property in the Software.", p, p)).not.toEqual([]);
  });
});

describe("the clause check's timing exemption stays narrow", () => {
  it("still flags 'may assign with notice' over 'shall not assign without consent'", () => {
    const p = "The Supplier shall not assign this Agreement without the Customer's prior written consent.";
    expect(e("The Supplier may assign this Agreement with notice.", p, p)).not.toEqual([]);
  });
});
