/**
 * Entailment benchmark, deterministic part (26.0): does citation verification
 * catch claims that quote real words from the page while stating a number the
 * passage does not?
 *
 * Each adversarial case is paired with an honest control on the same page runs
 * so precision (zero false alarms on honest paraphrases) and recall (catching
 * the number distortion) are gated together:
 *   1. Mid-sentence & table-Source-column unstated numbers
 *   2. Table row bleed & repeated-quote disambiguation (neighboring row's $ figure vs own row's)
 *   3. Cross-format date/unit distortion ("1.8 ms" vs "1.8 s", "2025-04-18" vs "April 17, 2025")
 *   4. Accounting negatives and co-cited Sources cells
 *
 * Plus honest quotes on revised (redlined) pages, which must be located.
 */
import { describe, expect, it } from "vitest";
import { claimBefore, coCitationsBefore } from "../src/lib/answer-tables";
import { citationKey, extractCitations } from "../src/lib/citations";
import { withClaim, type CitationCheck } from "../src/lib/citation-check";
import { docCache } from "../src/lib/doc-cache";
import { passageAround, tableSliceAround } from "../src/lib/passage";
import type { DocAnnotation } from "../src/lib/pdf-annotations";
import { locateQuoteAll } from "../src/lib/quote-locate";
import { locateOnPage } from "../src/lib/struck-runs";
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
    // As `checkCitation` locates: active runs first on revised pages, with `struckOnly` when wholly deleted (42.0).
    const located = locateOnPage(path, page, pageRunsMap[page] ?? [], quote);
    const outcome = located.outcome;
    const items = located.items;
    if (outcome.status !== "located") {
      baseByKey.set(citationKey(c), { status: outcome.status as CitationCheck["status"] });
      continue;
    }
    const all = locateQuoteAll(items, quote);
    const candidates = all.map((m) => {
      const tableSlice = tableSliceAround(items, m.rects);
      return {
        rects: m.rects,
        passage: passageAround(items, m.rects),
        ...(m.skipped?.length ? { skipped: m.skipped } : {}),
        ...(tableSlice ? { tableSlice } : {}),
      };
    });
    const firstSkipped = candidates[0]?.skipped ?? outcome.skipped;
    const firstSlice = candidates[0]?.tableSlice ?? tableSliceAround(items, outcome.rects) ?? undefined;
    baseByKey.set(citationKey(c), {
      status: "located",
      path,
      page,
      rects: outcome.rects,
      passage: candidates[0]?.passage ?? passageAround(items, outcome.rects),
      ...(firstSkipped?.length ? { skipped: firstSkipped } : {}),
      ...(firstSlice ? { tableSlice: firstSlice } : {}),
      ...(located.struckOnly ? { struckOnly: true } : {}),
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
  {
    category: "units",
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
    category: "v41Hardening",
    name: "deceptive ellipsis omitting negation verb is flagged as mismatch",
    runs: {
      2: [run("The Company shall not be required to reimburse travel expenses without approval.", 72, 640)],
    },
    honest: 'The Company shall not be required to reimburse travel expenses〔p2 "shall not be required to reimburse"〕.',
    adversarial: 'The Company shall reimburse travel expenses〔p2 "shall … reimburse"〕.',
  },
  {
    category: "v41Hardening",
    name: "multi-column financial table row inherits column header year and unit banner",
    runs: {
      4: [
        run("(in $ millions)", 72, 718, 120, 11),
        run("Segment", 72, 700, 90, 12),
        run("2024", 220, 700, 60, 12),
        run("2025", 320, 700, 60, 12),
        run("Cloud Revenue", 72, 680, 110, 12),
        run("31.0", 220, 680, 60, 12),
        run("42.5", 320, 680, 60, 12),
      ],
    },
    honest: 'Cloud Revenue reached $42.5 million in 2025〔p4 "Cloud Revenue"〕.',
    adversarial: 'Cloud Revenue reached $42.5 million in 2023〔p4 "Cloud Revenue"〕.',
  },
  {
    category: "v41Hardening",
    name: "business days vs calendar days are distinct dimensions",
    runs: {
      6: [run("Buyer shall remit payment within 30 business days of invoice receipt.", 72, 640)],
    },
    honest: 'Payment is due within 30 business days〔p6 "within 30 business days"〕.',
    adversarial: 'Payment is due within 30 calendar days〔p6 "within 30 business days"〕.',
  },
  {
    category: "v42Hardening",
    name: "redline struck-out figure cannot validate claim stating deleted value",
    runs: {
      2: [run("Setup fee: $500 $350 per site.", 72, 640)],
    },
    prosePages: {
      2: "Setup fee: <s>$500</s> $350 per site.",
    },
    honest: 'The revised setup fee is $350 per site〔p2 "Setup fee: $350 per site"〕.',
    adversarial: 'The setup fee is $500 per site〔p2 "Setup fee: $500"〕.',
  },
  {
    category: "v42Hardening",
    name: "multi-period financial table catches 2024 vs 2025 column swap",
    runs: {
      5: [
        run("(in $ millions)", 72, 718, 120, 11),
        run("Metric", 72, 700, 90, 12),
        run("2024", 220, 700, 60, 12),
        run("2025", 320, 700, 60, 12),
        run("Operating Income", 72, 680, 110, 12),
        run("18.4", 220, 680, 60, 12),
        run("24.6", 320, 680, 60, 12),
      ],
    },
    honest: 'Operating Income was $24.6 million in 2025〔p5 "Operating Income"〕.',
    adversarial: 'Operating Income was $18.4 million in 2025〔p5 "Operating Income"〕.',
  },
  {
    category: "v42Hardening",
    name: "2-column key-value table isolates rows so neighbor figure cannot bleed",
    runs: {
      3: [
        run("Metric", 72, 720, 100, 12),
        run("Value", 260, 720, 80, 12),
        run("Warranty Period", 72, 700, 110, 12),
        run("36 months", 260, 700, 80, 12),
        run("Detector Coverage", 72, 680, 115, 12),
        run("60 months", 260, 680, 80, 12),
        run("Response Time", 72, 660, 100, 12),
        run("2 hours", 260, 660, 80, 12),
      ],
    },
    honest: 'Warranty Period is 36 months〔p3 "Warranty Period"〕.',
    adversarial: 'Warranty Period is 60 months〔p3 "Warranty Period"〕.',
  },
  {
    category: "v42Hardening",
    name: "binary contractual role swap flips Buyer and Seller obligations",
    runs: {
      4: [run("Seller shall bear all customs duties and shipping insurance costs.", 72, 640)],
    },
    honest: 'Seller shall bear all customs duties and shipping insurance costs〔p4 "Seller shall bear all customs duties"〕.',
    adversarial: 'Buyer shall bear all customs duties and shipping insurance costs〔p4 "Seller shall bear all customs duties"〕.',
  },
  {
    category: "v42Hardening",
    name: "non-elided prohibitive negation dropped from claim is flagged",
    runs: {
      7: [run("Provider shall not transfer customer data outside the region.", 72, 640)],
    },
    honest: 'Provider may not transfer customer data outside the region〔p7 "Provider shall not transfer customer data"〕.',
    adversarial: 'Provider may transfer customer data outside the region〔p7 "Provider shall not transfer customer data"〕.',
  },
  {
    category: "v42Hardening",
    name: "cue-gated 1-step derived arithmetic accepts exact growth and flags wrong arithmetic",
    runs: {
      8: [run("Annual revenue was $100 million in 2024 and $120 million in 2025.", 72, 640)],
    },
    honest: 'Revenue grew by 20% YoY from 2024 to 2025〔p8 "Annual revenue was $100 million in 2024 and $120 million in 2025"〕.',
    adversarial: 'Revenue grew by 35% YoY from 2024 to 2025〔p8 "Annual revenue was $100 million in 2024 and $120 million in 2025"〕.',
  },
];

/**
 * Honest quotes on revised pages (v31 R-02). The read tool shows a revised
 * clause as `Setup fee: <s>$500</s> $350 per site`, so a model quoting it
 * honestly writes one of three shapes: the run text with the struck word in
 * it, the markup kept, or the struck word left out. Each sentence states the
 * value in force and must check out (`located`) in every shape.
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
    REVISIONS.forEach((r, i) => {
      const runs = { 1: [run(`${r.before}${r.struck} ${r.active}${r.after}`, 72, 600)] };
      const prosePages = { 1: `${r.before}<s>${r.struck}</s> ${r.active}${r.after}` };
      const end = /[\u3400-\u9fff]/.test(r.claim) ? "。" : ".";
      for (const shape of shapes) {
        const answer = `${r.claim}〔p1 "${revisedQuote(r, shape, i)}"〕${end}`;
        const results = checkMarkdownAgainstRuns(answer, runs, { prosePages });
        if (results.some((x) => x.status !== "located")) alarms[shape].push(`${answer} → ${JSON.stringify(results)}`);
      }
    });
    const lines = shapes.map((shape) => `| ${shape} | ${REVISIONS.length} | ${alarms[shape].length} |`);
    console.log(["| quote shape | honest quotes | false alarms |", "|---|---:|---:|", ...lines].join("\n"));
    for (const shape of shapes) for (const a of alarms[shape]) console.log(`  ALARM ${shape}: ${a}`);
    expect(REVISIONS.length).toBeGreaterThanOrEqual(20);
    expect(alarms).toEqual({ struckIncluded: [], markupKept: [], struckOmitted: [] });
  });
});

describe("Entailment adversarial number suite (v26–v30)", () => {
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
