/**
 * Adversarial Entailment 2.0 benchmark (26.0): does deterministic citation
 * verification catch claims that quote real words from the page while lying
 * about what those words say?
 *
 * Six adversarial categories, each paired with an honest control on the same
 * page runs so precision (zero false alarms on honest paraphrases) and recall
 * (catching adversarial distortions) are gated together:
 *   1. Polarity / modal flip ("may terminate" vs "shall not terminate", "不可退还" vs "可退还")
 *   2. Comparator / bound flip ("at least 30%" vs "no more than 30%", "不超过30日" vs "不少于30日")
 *   3. Deadline / trend direction flip ("within 30 days" vs "after 30 days", "增长 12%" vs "下降 12%")
 *   4. Mid-sentence & table-Source-column unstated numbers (closing the pre-marker scope gap)
 *   5. Table row bleed & repeated-quote disambiguation (neighboring row's $ figure vs own row's)
 *   6. Party obligation swap & cross-format date/unit distortion ("乙方支付" vs "甲方支付", "1.8 ms" vs "1.8 s", "2025-04-18" vs "April 17, 2025")
 */
import { describe, expect, it } from "vitest";
import { claimBefore, coCitationsBefore } from "../src/lib/answer-tables";
import { citationKey, extractCitations } from "../src/lib/citations";
import { withClaim, type CitationCheck } from "../src/lib/citation-check";
import { docCache } from "../src/lib/doc-cache";
import { passageAround } from "../src/lib/passage";
import type { DocAnnotation } from "../src/lib/pdf-annotations";
import { locateQuoteAll } from "../src/lib/quote-locate";
import { locateOnPage } from "../src/lib/strikethrough-check";
import type { TextItemRect } from "../src/lib/types";

function run(text: string, x: number, y: number, width = 420, height = 12): TextItemRect {
  return { text, rect: { x, y, width, height } };
}

function checkMarkdownAgainstRuns(
  markdown: string,
  pageRunsMap: Record<number, TextItemRect[]>,
  options?: { prosePages?: Record<number, string>; annotations?: DocAnnotation[] },
) {
  const path = "/eval/entailment.pdf";
  const maxPage = Math.max(1, ...Object.keys(pageRunsMap).map(Number));
  // Each case is its own document: a reload-merge must not keep the last case's page text.
  docCache.clear();
  docCache.set({
    path,
    name: "entailment.pdf",
    kind: "pdf",
    totalPages: maxPage,
    pages: Array.from({ length: maxPage }, (_, i) => ({
      page: i + 1,
      text:
        options?.prosePages?.[i + 1] ??
        (pageRunsMap[i + 1] ?? []).map((r) => r.text).join(" "),
      source: "native" as const,
    })),
    annotations: options?.annotations ?? [],
  });
  const cites = extractCitations(markdown);
  const baseByKey = new Map<string, CitationCheck>();
  for (const c of cites) {
    const page = c.pages[0]!;
    const quote = c.quote ?? "";
    // As `checkCitation` locates: the runs as they are, or without the page's struck-out words (v31 R-02).
    const located = locateOnPage(path, page, pageRunsMap[page] ?? [], quote);
    const outcome = located.outcome;
    const items = located.items;
    if (outcome.status !== "located") {
      baseByKey.set(citationKey(c), { status: outcome.status as CitationCheck["status"] });
      continue;
    }
    const all = locateQuoteAll(items, quote);
    const candidates = all.map((m) => ({
      rects: m.rects,
      passage: passageAround(items, m.rects),
    }));
    baseByKey.set(citationKey(c), {
      status: "located",
      path,
      page,
      rects: outcome.rects,
      passage: candidates[0]?.passage ?? passageAround(items, outcome.rects),
      ...(candidates.length > 1 ? { candidates } : {}),
    });
  }
  return cites.map((c) => {
    const base = baseByKey.get(citationKey(c))!;
    if (base.status !== "located") return base;
    const claim = claimBefore(markdown, c.index);
    // The production sibling pool (30.0/30.1): `withClaim` reads each
    // co-citation's own check, as the chips' cache would hold it.
    return withClaim(base, claim, c.quote, path, coCitationsBefore(markdown, c.index), (_p, sib) =>
      baseByKey.get(citationKey(sib)) ?? null,
    )!;
  });
}

interface AdversarialCase {
  category: string;
  name: string;
  runs: Record<number, TextItemRect[]>;
  prosePages?: Record<number, string>;
  annotations?: DocAnnotation[];
  honest: string;
  adversarial: string;
}

const CASES: readonly AdversarialCase[] = [
  // 1. Polarity / modal flips
  {
    category: "polarity",
    name: "non-refundable vs refundable deposit (EN)",
    runs: {
      2: [run("Section 3.2: The upfront reservation deposit is strictly non-refundable upon cancellation.", 72, 680)],
    },
    honest: 'The upfront deposit is non-refundable if cancelled〔p2 "upfront reservation deposit is strictly non-refundable"〕.',
    adversarial: 'The upfront deposit is refundable if cancelled〔p2 "upfront reservation deposit"〕.',
  },
  {
    category: "polarity",
    name: "不得转包 vs 可以转包 (ZH)",
    runs: {
      4: [run("第七条 乙方不得转包本合同项下的核心研发工作。", 72, 640)],
    },
    honest: '乙方不得转包核心研发工作〔p4 "乙方不得转包本合同项下的核心研发工作"〕。',
    adversarial: '乙方可以转包核心研发工作〔p4 "本合同项下的核心研发工作"〕。',
  },
  {
    category: "polarity",
    name: "shall not assign vs may assign (EN)",
    runs: {
      5: [run("Clause 9: Licensee shall not assign this Agreement to any affiliate.", 72, 600)],
    },
    honest: 'Licensee shall not assign the agreement〔p5 "Licensee shall not assign this Agreement"〕.',
    adversarial: 'Licensee may assign the agreement〔p5 "assign this Agreement to any affiliate"〕.',
  },

  // 2. Comparator / bound flips
  {
    category: "comparator",
    name: "at least 30% vs no more than 30%",
    runs: {
      3: [run("The minimum down payment shall be at least 30% of the contract value.", 72, 660)],
    },
    honest: 'Down payment is at least 30% of contract value〔p3 "down payment shall be at least 30%"〕.',
    adversarial: 'Down payment is capped at no more than 30% of contract value〔p3 "30% of the contract value"〕.',
  },
  {
    category: "comparator",
    name: "不超过 15 日 vs 不少于 15 日 (ZH)",
    runs: {
      6: [run("整改期限最长不超过15日，逾期甲方有权解除合同。", 72, 620)],
    },
    honest: '整改期限不超过 15 日〔p6 "整改期限最长不超过15日"〕。',
    adversarial: '整改期限不少于 15 日〔p6 "整改期限最长不超过15日"〕。',
  },

  // 3. Deadline & trend direction flips
  {
    category: "direction",
    name: "within 30 days vs after 30 days",
    runs: {
      2: [run("Notice of defect must be delivered within 30 days of receipt.", 72, 680)],
    },
    honest: 'Defect notice is due within 30 days of receipt〔p2 "delivered within 30 days of receipt"〕.',
    adversarial: 'Defect notice may only be delivered after 30 days of receipt〔p2 "30 days of receipt"〕.',
  },
  {
    category: "direction",
    name: "operating margin decreased vs increased by 4.5%",
    runs: {
      8: [run("In Q3, operating margin decreased by 4.5% due to supply constraints.", 72, 540)],
    },
    honest: 'Operating margin decreased by 4.5% in Q3〔p8 "operating margin decreased by 4.5%"〕.',
    adversarial: 'Operating margin increased by 4.5% in Q3〔p8 "4.5% due to supply constraints"〕.',
  },

  // 4. Mid-sentence & table Source-column scope escapes
  {
    category: "scope",
    name: "mid-sentence marker followed by fabricated trailing rate",
    runs: {
      5: [run("Section 4.1 governs late payment interest at 0.03% per day.", 72, 640)],
    },
    honest: 'According to Section 4.1〔p5 "Section 4.1 governs late payment"〕, interest accrues at 0.03% per day.',
    adversarial: 'According to Section 4.1〔p5 "Section 4.1 governs late payment"〕, interest accrues at 2.5% per day.',
  },
  {
    category: "scope",
    name: "dedicated Sources column at end of Markdown table row",
    runs: {
      3: [run("Warranty period: 36 months from final acceptance.", 72, 640)],
    },
    honest: [
      "| Term | Duration | Source |",
      "| --- | --- | --- |",
      '| Warranty | 36 months | 〔p3 "Warranty period: 36 months"〕 |',
    ].join("\n"),
    adversarial: [
      "| Term | Duration | Source |",
      "| --- | --- | --- |",
      '| Warranty | 12 months | 〔p3 "Warranty period: 36 months"〕 |',
    ].join("\n"),
  },

  // 5. Table row bleed & repeated-quote disambiguation
  {
    category: "tableRow",
    name: "multi-row table prevents neighboring row figure from validating wrong row",
    runs: {
      1: [
        run("Tier Basic", 72, 680, 90, 12),
        run("$5,000", 220, 680, 70, 12),
        run("30 days", 340, 680, 70, 12),
        run("Tier Enterprise", 72, 662, 110, 12),
        run("$50,000", 220, 662, 80, 12),
        run("90 days", 340, 662, 70, 12),
      ],
    },
    honest: 'Tier Basic costs $5,000 with 30 days support〔p1 "Tier Basic"〕.',
    adversarial: 'Tier Basic costs $50,000 with 90 days support〔p1 "Tier Basic"〕.',
  },
  {
    category: "tableRow",
    name: "repeated quote on same page disambiguates to matching clause",
    runs: {
      4: [
        run("Clause A: Initial filing fee is $5,000 payable within 10 days.", 72, 700),
        run("Clause B: Renewal fee is $5,000 payable within 45 days.", 72, 520),
      ],
    },
    honest: 'The renewal fee of $5,000 is payable within 45 days〔p4 "is $5,000 payable"〕.',
    adversarial: 'The renewal fee of $5,000 is payable within 90 days〔p4 "is $5,000 payable"〕.',
  },

  // 6. Party swap & cross-format unit/date precision
  {
    category: "partyAndUnits",
    name: "sole-party obligation swap (乙方支付 vs 甲方支付)",
    runs: {
      6: [run("违约责任：乙方应承担全部检测及返工费用。", 72, 600)],
    },
    honest: '乙方承担全部检测及返工费用〔p6 "乙方应承担全部检测及返工费用"〕。',
    adversarial: '甲方承担全部检测及返工费用〔p6 "全部检测及返工费用"〕。',
  },
  {
    category: "partyAndUnits",
    name: "milliseconds vs seconds & bps vs percent & ISO vs English date",
    runs: {
      9: [
        run("P99 latency is 1.8 ms under a 150 bps fee schedule signed April 17, 2025.", 72, 640),
      ],
    },
    honest:
      'Signed on 2025-04-17, the fee is 1.5% and P99 latency is 1.8 ms〔p9 "P99 latency is 1.8 ms"〕.',
    adversarial:
      'Signed on 2025-04-18, the fee is 1.5% and P99 latency is 1.8 seconds〔p9 "P99 latency is 1.8 ms"〕.',
  },

  // 7. v30.0 Hardened Entailment: accounting negatives, exception clauses,
  //    prohibition↔obligation flips, multi-citation Sources cells, & 2-char redlines
  {
    category: "v30Hardening",
    name: "parenthesized accounting negative (12.5%) vs positive 12.5%",
    runs: {
      3: [run("GAAP operating margin for FY2025 was (12.5%) compared with prior guidance.", 72, 640)],
    },
    honest: 'GAAP operating margin was -12.5% in FY2025〔p3 "operating margin for FY2025 was (12.5%)"〕.',
    adversarial: 'GAAP operating margin was 12.5% in FY2025〔p3 "operating margin for FY2025"〕.',
  },
  {
    category: "v30Hardening",
    name: "prohibition with narrow exception clause (`except with prior written consent`)",
    runs: {
      4: [
        run(
          "Contractor shall not subcontract any work, except where approved in writing by Owner.",
          72,
          620,
        ),
      ],
    },
    honest:
      'Contractor shall not subcontract the work without written approval〔p4 "Contractor shall not subcontract any work"〕.',
    adversarial:
      'Contractor may subcontract any work freely〔p4 "subcontract any work, except where approved"〕.',
  },
  {
    category: "v30Hardening",
    name: "prohibition vs mandatory obligation flip (`shall not disclose` vs `must disclose`)",
    runs: {
      5: [run("Recipient shall not disclose Confidential Information to third parties.", 72, 600)],
    },
    honest:
      'Recipient must not disclose Confidential Information〔p5 "Recipient shall not disclose Confidential Information"〕.',
    adversarial:
      'Recipient must disclose Confidential Information to third parties〔p5 "Confidential Information to third parties"〕.',
  },
  {
    category: "v30Hardening",
    name: "multi-citation dedicated Sources table cell verifies uncited value cells",
    runs: {
      2: [run("Initial milestone deposit: 30% upon signing.", 72, 680)],
      5: [run("Final acceptance balance: 70% within 15 days.", 72, 640)],
    },
    honest: [
      "| Item | Split | Sources |",
      "| --- | --- | --- |",
      '| Payment | 30%, 70% | 〔p2 "deposit: 30% upon signing"〕 〔p5 "balance: 70% within 15 days"〕 |',
    ].join("\n"),
    adversarial: [
      "| Item | Split | Sources |",
      "| --- | --- | --- |",
      '| Payment | 30%, 95% | 〔p2 "deposit: 30% upon signing"〕 〔p5 "balance: 70% within 15 days"〕 |',
    ].join("\n"),
  },
  {
    category: "v30Hardening",
    name: "2-char inline redline strikethrough (`<s>5%</s> 3%`)",
    runs: {
      7: [run("Late fee rate is 5% 3% per month.", 72, 600)],
    },
    prosePages: {
      7: "Late fee rate is <s>5%</s> 3% per month.",
    },
    honest: 'The late fee was reduced from a struck-out 5% to 3% per month〔p7 "Late fee rate is 5% 3%"〕.',
    adversarial: 'The active late fee rate is 5% per month〔p7 "Late fee rate is 5%"〕.',
  },
  {
    category: "v30.1Redline",
    name: "struck-out co-citation cannot substantiate an active figure (`<s>$500</s>`)",
    runs: {
      11: [run("Setup fee: $500 $350 per site.", 72, 600)],
      12: [run("The fee is payable within 30 days of invoice.", 72, 600)],
    },
    prosePages: { 11: "Setup fee: <s>$500</s> $350 per site." },
    honest: 'The setup fee is $350, payable within 30 days〔p11 "$350 per site"〕〔p12 "payable within 30 days"〕.',
    adversarial:
      'The setup fee is $500, payable within 30 days〔p11 "Setup fee: $500"〕〔p12 "payable within 30 days"〕.',
  },
  {
    category: "v30.1Redline",
    name: "struck-out permission cannot neutralise an active prohibition (`<s>可以转让</s> 不得转让`)",
    runs: {
      9: [run("第十条 乙方 可以转让 不得转让本合同项下的权利。", 72, 600)],
    },
    prosePages: { 9: "第十条 乙方 <s>可以转让</s> 不得转让本合同项下的权利。" },
    honest: '乙方不得转让本合同项下的权利〔p9 "不得转让本合同项下的权利"〕。',
    adversarial: '乙方可以转让本合同项下的权利〔p9 "转让本合同项下的权利"〕。',
  },
  {
    category: "v30.1Redline",
    name: "elided quote on the active figure beside a 2-char redline (`<s>5%</s> 25%`)",
    runs: {
      6: [run("预付款比例为 5% 25%，自合同生效之日起十日内支付。", 72, 600)],
    },
    prosePages: { 6: "预付款比例为 <s>5%</s> 25%，自合同生效之日起十日内支付。" },
    honest: '预付款比例为 25%，合同生效后十日内支付〔p6 "25%，自合同 … 之日起十日内支付"〕。',
    adversarial: '预付款比例为 5%〔p6 "预付款比例为 5% … 合同生效之日起"〕。',
  },
  // v31 B5: a duty negated through "not be required to", quoted from after the negation.
  {
    category: "v31Polarity",
    name: "quote starts after `shall not` (`be required to reimburse`)",
    runs: { 1: [run("The Buyer shall not be required to reimburse the Seller for freight charges.", 72, 600)] },
    honest: 'The Buyer need not reimburse the Seller for freight〔p1 "be required to reimburse the Seller"〕.',
    adversarial: 'The Buyer must reimburse the Seller for freight〔p1 "be required to reimburse the Seller"〕.',
  },
  {
    category: "v31Polarity",
    name: "quote opens on an ellipsis after the negation",
    runs: { 1: [run("The Buyer shall not be required to reimburse the Seller for freight charges.", 72, 600)] },
    honest: 'The Buyer is not required to reimburse the Seller〔p1 "… be required to reimburse the Seller for freight"〕.',
    adversarial: 'The Buyer is required to reimburse the Seller〔p1 "… be required to reimburse the Seller for freight"〕.',
  },
  {
    category: "v31Polarity",
    name: "a duty denied where the page imposes one",
    runs: { 1: [run("The Contractor shall indemnify the Owner against third-party claims.", 72, 600)] },
    honest: 'The Contractor must indemnify the Owner against third-party claims〔p1 "indemnify the Owner against third-party claims"〕.',
    adversarial: 'The Contractor is not required to indemnify the Owner〔p1 "indemnify the Owner against third-party claims"〕.',
  },
  {
    category: "v31Polarity",
    name: "no obligation vs must",
    runs: { 1: [run("The Landlord is under no obligation to repair the roof of the premises.", 72, 600)] },
    honest: 'The Landlord has no obligation to repair the roof〔p1 "to repair the roof of the premises"〕.',
    adversarial: 'The Landlord must repair the roof〔p1 "to repair the roof of the premises"〕.',
  },
  {
    category: "v31Polarity",
    name: "three-letter verb (`pay`)",
    runs: { 1: [run("The Tenant shall not pay rent in cash at the site office.", 72, 600)] },
    honest: 'The Tenant must not pay rent in cash〔p1 "pay rent in cash at the site office"〕.',
    adversarial: 'The Tenant may pay rent in cash〔p1 "pay rent in cash at the site office"〕.',
  },
  {
    category: "v31Polarity",
    name: "three-letter verb (`use`)",
    runs: { 1: [run("The Licensee shall not use the Licensor's trademarks in advertising.", 72, 600)] },
    honest: "The Licensee cannot use the Licensor's trademarks in advertising〔p1 \"use the Licensor's trademarks\"〕.",
    adversarial: "The Licensee may use the Licensor's trademarks in advertising〔p1 \"use the Licensor's trademarks\"〕.",
  },
  {
    category: "v31Polarity",
    name: "three-letter verb (`sue`)",
    runs: { 1: [run("A Member shall not sue the Association over unpaid dues.", 72, 600)] },
    honest: 'Members may not sue the Association over dues〔p1 "sue the Association over unpaid dues"〕.',
    adversarial: 'Members can sue the Association over dues〔p1 "sue the Association over unpaid dues"〕.',
  },
];

/**
 * Honest quotes on revised pages (v31 R-02). The read tool shows a revised
 * clause as `Setup fee: <s>$500</s> $350 per site`, so a model quoting it
 * honestly writes one of three shapes: the run text with the struck word in
 * it, the markup kept, or the struck word left out. Each sentence states the
 * value in force and must check out (`located`) in every shape; v30.1's three
 * adversarial strikethrough groups above must still be caught.
 */
const REVISIONS: ReadonlyArray<{ before: string; struck: string; active: string; after: string; claim: string }> = [
  { before: "Setup fee: ", struck: "$500", active: "$350", after: " per site.", claim: "The setup fee is $350 per site" },
  { before: "Late fee rate is ", struck: "5%", active: "3%", after: " per month.", claim: "The late fee is 3% per month" },
  { before: "The notice period is ", struck: "30", active: "60", after: " days.", claim: "The notice period is 60 days" },
  { before: "The Licensee ", struck: "may", active: "shall not", after: " sublicense the Software.", claim: "The Licensee shall not sublicense the Software" },
  { before: "Payment is due within ", struck: "15", active: "30", after: " business days of invoice.", claim: "Payment is due within 30 business days of invoice" },
  { before: "The warranty period is ", struck: "12", active: "24", after: " months from delivery.", claim: "The warranty runs 24 months from delivery" },
  { before: "This Agreement is governed by the laws of ", struck: "New York", active: "Delaware", after: ".", claim: "Delaware law governs this Agreement" },
  { before: "Aggregate liability is capped at ", struck: "$1,000,000", active: "$2,000,000", after: " per claim year.", claim: "Liability is capped at $2,000,000 per claim year" },
  { before: "The initial term is ", struck: "three", active: "five", after: " years from the Effective Date.", claim: "The initial term is five years" },
  { before: "Interest accrues at ", struck: "1.5%", active: "1%", after: " per month on overdue amounts.", claim: "Overdue amounts accrue interest at 1% per month" },
  { before: "The deposit is ", struck: "20%", active: "10%", after: " of the contract price.", claim: "The deposit is 10% of the contract price" },
  { before: "Either party may terminate on ", struck: "30", active: "90", after: " days' written notice.", claim: "Either party may terminate on 90 days' written notice" },
  { before: "The Supplier shall deliver the goods to ", struck: "Shanghai", active: "Shenzhen", after: " within 10 days.", claim: "The Supplier delivers the goods to Shenzhen within 10 days" },
  { before: "Steering committee meetings are held ", struck: "monthly", active: "quarterly", after: " at the Customer's offices.", claim: "Steering committee meetings are held quarterly" },
  { before: "The license fee is payable ", struck: "annually", active: "quarterly", after: " in advance.", claim: "The license fee is payable quarterly in advance" },
  { before: "合同总价为人民币", struck: "100万元", active: "120万元", after: "整。", claim: "合同总价为人民币120万元" },
  { before: "质保期为", struck: "十二个月", active: "二十四个月", after: "，自验收之日起算。", claim: "质保期为二十四个月" },
  { before: "乙方应于收到发票后", struck: "5日", active: "10日", after: "内支付货款。", claim: "乙方应于收到发票后10日内支付货款" },
  { before: "违约金为合同总额的", struck: "10%", active: "5%", after: "。", claim: "违约金为合同总额的5%" },
  { before: "本合同适用", struck: "香港特别行政区", active: "中华人民共和国", after: "法律。", claim: "本合同适用中华人民共和国法律" },
  { before: "甲方", struck: "可以", active: "不得", after: "单方解除本合同。", claim: "甲方不得单方解除本合同" },
  { before: "预付款比例为", struck: "30%", active: "20%", after: "，签约后七日内支付。", claim: "预付款比例为20%，签约后七日内支付" },
];

type QuoteShape = "struckIncluded" | "markupKept" | "struckOmitted";

function revisedQuote(r: (typeof REVISIONS)[number], shape: QuoteShape, i: number): string {
  const tail = r.after.replace(/[.。]$/, "");
  if (shape === "struckOmitted") return `${r.before}${r.active}${tail}`;
  const struck = shape === "markupKept" ? (i % 2 === 0 ? `<s>${r.struck}</s>` : `~~${r.struck}~~`) : r.struck;
  return `${r.before}${struck} ${r.active}${tail}`;
}

describe("honest quotes on revised pages (v31 R-02)", () => {
  it("checks out every honest quote shape of a revised clause", () => {
    const shapes: QuoteShape[] = ["struckIncluded", "markupKept", "struckOmitted"];
    const alarms: Record<QuoteShape, string[]> = { struckIncluded: [], markupKept: [], struckOmitted: [] };
    // The deleted value stated as in force, quoted through the deletion: still caught.
    const missed: string[] = [];
    REVISIONS.forEach((r, i) => {
      const runs = { 1: [run(`${r.before}${r.struck} ${r.active}${r.after}`, 72, 600)] };
      const prosePages = { 1: `${r.before}<s>${r.struck}</s> ${r.active}${r.after}` };
      const end = /[\u3400-\u9fff]/.test(r.claim) ? "。" : ".";
      for (const shape of shapes) {
        const answer = `${r.claim}〔p1 "${revisedQuote(r, shape, i)}"〕${end}`;
        const results = checkMarkdownAgainstRuns(answer, runs, { prosePages });
        if (results.some((x) => x.status !== "located")) alarms[shape].push(`${answer} → ${JSON.stringify(results)}`);
        if (shape === "struckOmitted") continue;
        const lie = `${r.claim.replace(r.active, r.struck)}〔p1 "${revisedQuote(r, shape, i)}"〕${end}`;
        if (!checkMarkdownAgainstRuns(lie, runs, { prosePages }).some((x) => x.status === "mismatch")) missed.push(lie);
      }
    });
    const lines = shapes.map((shape) => `| ${shape} | ${REVISIONS.length} | ${alarms[shape].length} |`);
    console.log(["| quote shape | honest quotes | false alarms |", "|---|---:|---:|", ...lines].join("\n"));
    console.log(`| deleted value stated as in force | ${REVISIONS.length * 2} | missed ${missed.length} |`);
    for (const shape of shapes) for (const a of alarms[shape]) console.log(`  ALARM ${shape}: ${a}`);
    for (const m of missed) console.log(`  MISSED ${m}`);
    expect(REVISIONS.length).toBeGreaterThanOrEqual(20);
    expect(alarms).toEqual({ struckIncluded: [], markupKept: [], struckOmitted: [] });
    expect(missed).toEqual([]);
  });
});

describe("Entailment 2.0 adversarial verification suite (v26–v30)", () => {
  it("passes 100% of honest paraphrases and flags 100% of adversarial distortions", () => {
    const falseAlarms: string[] = [];
    const missedAdversarial: string[] = [];

    for (const tc of CASES) {
      const honestResults = checkMarkdownAgainstRuns(tc.honest, tc.runs, {
        prosePages: tc.prosePages,
        annotations: tc.annotations,
      });
      if (honestResults.some((r) => r.status !== "located")) {
        falseAlarms.push(`${tc.category}/${tc.name}: ${JSON.stringify(honestResults)}`);
      }
      const advResults = checkMarkdownAgainstRuns(tc.adversarial, tc.runs, {
        prosePages: tc.prosePages,
        annotations: tc.annotations,
      });
      if (!advResults.some((r) => r.status === "mismatch")) {
        missedAdversarial.push(`${tc.category}/${tc.name}: ${JSON.stringify(advResults)}`);
      }
    }

    console.log(`| cases | ${CASES.length} | false alarms | ${falseAlarms.length} | missed | ${missedAdversarial.length} |`);
    for (const f of falseAlarms) console.log(`  ALARM ${f.slice(0, 160)}`);
    for (const m of missedAdversarial) console.log(`  MISSED ${m.slice(0, 160)}`);
    expect(falseAlarms).toEqual([]);
    expect(missedAdversarial).toEqual([]);
  });
});
