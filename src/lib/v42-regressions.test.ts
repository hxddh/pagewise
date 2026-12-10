import { describe, expect, it, beforeEach } from "vitest";
import {
  buildKnowledgeGraph,
  pageCrossRefHints,
} from "../document/knowledge-graph";
import { rankPages } from "./ranked-search";
import { searchForAgent } from "../document/search";
import { unstatedQuantities } from "./quantities";
import { evaluateClaimAgainstPassage } from "./citation-check";
import { claimBefore } from "./answer-tables";
import { isUncitedFactualAnswer } from "./run-citation-check";
import { passageAround, tableSliceAround } from "./passage";
import {
  BUILTIN_PLAYBOOKS,
  buildDraftFromRecordPrompt,
  buildPlaybookPrompt,
  findingsToCsv,
  findingsToJson,
  parseCustomPlaybook,
  seedSampleFindings,
} from "./playbooks";
import {
  __resetFindingStoreForTests,
  addFinding,
  confirmFindingsBatch,
  getFindings,
  sanitizeStoredFindings,
} from "./finding-store";
import {
  __resetMarkStoreForTests,
  addMark,
  getMarks,
  setMarkColor,
} from "./mark-store";
import { markAnnotations } from "./export-annotated";
import { cropToPdfRect } from "./agent-tools/tools/look";
import { compactRunMessages, lookImageLabel } from "./compact-run-messages";
import type { TextItemRect } from "./types";

function run(text: string, x: number, y: number, width = 120, height = 12): TextItemRect {
  return { text, rect: { x, y, width, height } };
}

describe("v42.0 qualitative leap regressions", () => {
  beforeEach(() => {
    __resetFindingStoreForTests();
    __resetMarkStoreForTests();
  });

  it("builds a zero-LLM Document Knowledge Graph with EN/ZH defined terms, cross-ref overrides, and table catalog", () => {
    const pages = [
      {
        page: 1,
        text: [
          '1.1 "Confidential Information" means all non-public technical and business data disclosed by either party.',
          '1.2 “交付日”指乙方将设备运抵甲方指定地点并经甲方签收之日。',
        ].join("\n"),
      },
      {
        page: 4,
        text: [
          "Table 1: Quarterly Revenue Breakdown",
          "| Quarter | 2024 | 2025 |",
          "| --- | --- | --- |",
          "| Q1 | 10.0 | 12.5 |",
          "Notwithstanding Section 1.1, public benchmarks are excluded.",
        ].join("\n"),
      },
      {
        page: 7,
        text: "除第 1.2 款另有约定外，双方应按交付日验收。",
      },
    ];
    const graph = buildKnowledgeGraph(pages);
    expect(graph.definitions.some((d) => d.term.includes("Confidential Information") && d.page === 1)).toBe(true);
    expect(graph.definitions.some((d) => d.term.includes("交付日") && d.page === 1)).toBe(true);
    expect(graph.tables.length).toBe(1);
    expect(graph.tables[0]?.page).toBe(4);
    expect(graph.overrideCount).toBeGreaterThanOrEqual(2);
    const hints = pageCrossRefHints(graph, [pages[2]!]);
    expect(hints?.definedTerms?.some((t) => t.term === "交付日" && t.page === 1)).toBe(true);
  });

  it("indexes PDF bookmark titles and legal/financial morphology in BM25 power retrieval", () => {
    const pages = [
      { page: 1, text: "Introduction and overview of agreement scope." },
      { page: 6, text: "The Vendor shall indemnify the Client against third-party claims." },
    ];
    const hits = rankPages(pages, "indemnification", 5);
    expect(hits[0]?.page).toBe(6);

    const bookmarkHits = rankPages(
      [
        { page: 1, text: "General overview." },
        { page: 9, text: "Detailed schedule text without repeating the chapter title." },
      ],
      "Disaster Recovery",
      5,
      [{ title: "Appendix B: Disaster Recovery Plan", page: 9 }],
    );
    expect(bookmarkHits[0]?.page).toBe(9);

    const supplemented = searchForAgent(
      [
        { page: 1, text: "See Warranty in Section 8." },
        { page: 8, text: "## 8. Warranty & Support\nEquipment carries a 36-month warranty from acceptance." },
      ],
      "Warranty",
      10,
    );
    expect(supplemented[0]?.page).toBe(8);
  });

  it("normalizes global currencies, physical/tech units, and cue-gated 1-step derived arithmetic without leaking", () => {
    expect(unstatedQuantities("Storage requires 2 GB of RAM", "Minimum memory is 2000 MB")).toEqual([]);
    expect(unstatedQuantities("Storage requires 2 GB of RAM", "Minimum memory is 200 MB")).toHaveLength(1);
    expect(unstatedQuantities("Total weight is 1.5 kg", "Unit mass: 1500 grams")).toEqual([]);
    expect(unstatedQuantities("Fee is CHF 5,000", "The charge equals 5,000 CHF")).toEqual([]);
    expect(unstatedQuantities("Fee is CHF 5,000", "The charge equals USD 5,000")).toHaveLength(1);

    // Cue-gated derived arithmetic: honest passes, wrong fails, uncued fails
    expect(
      unstatedQuantities("Combined fees total $200.", "Base fee is $120 and onboarding is $80."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Combined fees total $250.", "Base fee is $120 and onboarding is $80."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("The fee is $200.", "Base fee is $120 and onboarding is $80."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Revenue grew by 20% YoY.", "Revenue was $100M in 2024 and $120M in 2025."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Revenue grew by 32% YoY.", "Revenue was $100M in 2024 and $120M in 2025."),
    ).toHaveLength(1);
  });

  it("catches table period swaps, 2-column row isolation, prohibitive negations, bound flips, and role swaps", () => {
    const items = [
      run("(in $ millions)", 72, 720, 110, 11),
      run("Metric", 72, 700, 90, 12),
      run("2024", 220, 700, 50, 12),
      run("2025", 320, 700, 50, 12),
      run("Revenue", 72, 680, 90, 12),
      run("100.0", 220, 680, 50, 12),
      run("120.0", 320, 680, 50, 12),
    ];
    const seed = [items[4]!.rect];
    const slice = tableSliceAround(items, seed);
    expect(slice?.headers).toEqual(["Metric", "2024", "2025"]);
    const passage = passageAround(items, seed);
    expect(evaluateClaimAgainstPassage("Revenue was $120.0 million in 2025", passage, "Revenue", { tableSlice: slice })).toEqual([]);
    expect(
      evaluateClaimAgainstPassage("Revenue was $100.0 million in 2025", passage, "Revenue", { tableSlice: slice }).length,
    ).toBeGreaterThan(0);

    // Prohibitive negation drop
    expect(
      evaluateClaimAgainstPassage(
        "乙方可以复制患者数据",
        "9.2 乙方不得复制、存储、传输患者影像及个人信息。",
        "乙方不得复制、存储、传输",
      ).length,
    ).toBeGreaterThan(0);

    // Bound-direction flip
    expect(
      evaluateClaimAgainstPassage(
        "Liquidated damages are at least 5%.",
        "Liquidated damages are capped at 5% of total contract value.",
        "capped at 5%",
      ).length,
    ).toBeGreaterThan(0);

    // Binary contractual role swap (EN + ZH)
    expect(
      evaluateClaimAgainstPassage(
        "甲方应承担全部安装调试费用",
        "乙方应承担全部安装调试费用与运输保险。",
        "乙方应承担全部安装调试费用",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      evaluateClaimAgainstPassage(
        "乙方应承担全部安装调试费用",
        "乙方应承担全部安装调试费用与运输保险。",
        "乙方应承担全部安装调试费用",
      ),
    ).toEqual([]);
  });

  it("prepends fiscal-period headers in Markdown answer table claimBefore and catches mixed uncited answers", () => {
    const md = [
      "| Metric | 2024 | 2025 |",
      "| --- | --- | --- |",
      '| Revenue | $100M〔p2 "Revenue 100"〕 | $120M〔p2 "Revenue 120"〕 |',
    ].join("\n");
    const secondCiteAt = md.lastIndexOf("〔p2");
    expect(claimBefore(md, secondCiteAt)).toContain("2025");

    const mixedUncited = [
      'The contract total is $320,000〔p1 "Total Contract Value $320,000"〕.',
      "Delivery takes place within 90 days of execution across three regional hubs.",
      "Payment is split into four equal quarterly installments with 2% late interest.",
      "Arbitration takes place in London under ICC rules.",
    ].join(" ");
    expect(isUncitedFactualAnswer(mixedUncited)).toBe(true);
  });

  it("supports Verified Playbooks, custom Markdown checklists, Record CSV/JSON export, v3 migration, and semantic mark colors", async () => {
    expect(BUILTIN_PLAYBOOKS).toHaveLength(3);
    const custom = parseCustomPlaybook("## Commercial\n- [ ] Cap: Liability cap\n- Termination notice");
    expect(custom?.items).toHaveLength(2);
    expect(custom?.items[0]?.group).toBe("Commercial");
    expect(buildPlaybookPrompt(custom!, "en")).toContain("Liability cap");

    // Lossless v2 -> v3 migration
    const migrated = sanitizeStoredFindings({
      version: 2,
      docs: [
        {
          path: "/a.pdf",
          findings: [{ id: "f1", pages: [1], claim: "Legacy v2 finding", evidence: "quote", createdAt: 1, stamp: "s" }],
        },
      ],
    });
    expect(migrated[0]?.findings[0]?.claim).toBe("Legacy v2 finding");

    // Sample PDF zero-key seeding + batch confirmation + CSV/JSON export
    const samplePages = [
      {
        page: 1,
        text: 'Supplier delivers two digital radiography units and one diagnostic workstation to Riverside Clinic ("Buyer") within 45 calendar days for $320,000.',
      },
      {
        page: 2,
        text: "The complete system carries a 36-month warranty from final acceptance, while flat-panel detector modules are covered for 60 months. Aggregate liability of either party under this Agreement shall not exceed 100% of the total contract value ($320,000), except for breaches of confidentiality or patient data protection.",
      },
    ];
    const samplePath = "/tmp/PageWise-Sample-Brief.pdf";
    // Edited or unrelated files sharing a suffix/filename must NEVER be seeded.
    expect(await seedSampleFindings("/tmp/Updated-PageWise-Sample-Brief.pdf", "stamp-1", "en", samplePages)).toBe(0);
    expect(await seedSampleFindings(samplePath, "stamp-1", "en", [{ page: 1, text: "Unrelated PDF" }, { page: 2, text: "Other text" }])).toBe(0);
    expect(await seedSampleFindings(samplePath, "stamp-1", "en", samplePages)).toBe(3);
    expect(await seedSampleFindings(samplePath, "stamp-1", "en", samplePages)).toBe(0); // idempotent
    const seeded = getFindings(samplePath);
    expect(seeded.some((f) => f.verdict === "risk")).toBe(true);
    expect(confirmFindingsBatch(samplePath, seeded.map((f) => f.id), "stamp-1")).toBe(3);

    const csv = findingsToCsv(
      [
        {
          finding: addFinding("/formula.pdf", {
            pages: [1],
            claim: "=CMD('calc')",
            evidence: "+sum",
            stamp: "s",
            group: "Risk",
            key: "Injection",
            verdict: "risk",
            value: "@test",
          })!,
          trustLabel: "found",
        },
      ],
      { group: "Group", key: "Item", verdict: "Verdict", value: "Value", claim: "Claim", pages: "Page", evidence: "Evidence", status: "Status" },
    );
    expect(csv).toContain("'=CMD('calc')");
    expect(csv).toContain("'@test");
    expect(csv).toContain("'+sum");
    const confirmedSeeded = getFindings(samplePath);
    expect(JSON.parse(findingsToJson([{ finding: confirmedSeeded[0]!, trust: "confirmed" }]))[0].confirmed).toBe(true);
    expect(buildDraftFromRecordPrompt(seeded, "zh-CN")).toContain("执行备忘录");

    // Semantic highlight colors & PDF annotation RGB export
    const mark = addMark("/m.pdf", {
      page: 1,
      rects: [{ x: 10, y: 20, width: 100, height: 12 }],
      text: "Liability cap",
      stamp: "s1",
      color: "red",
    })!;
    expect(mark.color).toBe("red");
    const annots = markAnnotations(getMarks("/m.pdf"), "s1", {
      assistant: "PageWise",
      reader: "Reader",
      finding: "Finding",
      mark: "Mark",
      foundOnPage: (p) => `p${p}`,
      confirmed: "ok",
    });
    expect(annots[0]?.color).toEqual([0.96, 0.42, 0.42]);
    setMarkColor("/m.pdf", mark.id, "green");
    expect(getMarks("/m.pdf")[0]?.color).toBe("green");
  });

  it("enforces operation-specific derived cues, stops clause expansion at terminal punctuation, and isolates doubtful findings in draft prompts (Codex #225)", () => {
    // 1. Operation-specific derived arithmetic
    expect(
      unstatedQuantities("Combined fees total $40.", "Base fee is $120 and onboarding is $80."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Fee difference is $40.", "Base fee is $120 and onboarding is $80."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Revenue grew 120%.", "Revenue rose from $100M to $120M."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Revenue grew 20%.", "Revenue rose from $100M to $120M."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Current revenue represented a 120% ratio of prior revenue.", "Revenue rose from $100M to $120M."),
    ).toEqual([]);

    // 2. Terminal punctuation on a verbatim quote stops clause expansion into the next sentence
    expect(
      evaluateClaimAgainstPassage(
        "Supplier shall install the equipment.",
        "Supplier shall install the equipment. Buyer shall not disclose patient data.",
        "Supplier shall install the equipment.",
      ),
    ).toEqual([]);

    // 3. Trust-aware draft prompt separates doubtful findings from verified facts and excludes retracted ones
    const verified = addFinding("/draft.pdf", {
      pages: [1],
      claim: "Term is 24 months.",
      evidence: "Initial term is 24 months.",
      stamp: "s1",
    })!;
    const stale = addFinding("/draft.pdf", {
      pages: [2],
      claim: "Cap is $1M.",
      evidence: "Cap is $1M.",
      stamp: "old",
    })!;
    const retracted = addFinding("/draft.pdf", {
      pages: [3],
      claim: "Retracted claim.",
      evidence: "Retracted.",
      stamp: "s1",
    })!;
    const prompt = buildDraftFromRecordPrompt(
      [
        { finding: verified, trust: "located" },
        { finding: stale, trust: "stale" },
        { finding: retracted, trust: "retracted" },
      ],
      "en",
    );
    expect(prompt).toContain("Term is 24 months.");
    expect(prompt).toContain("Doubtful entries requiring re-verification");
    expect(prompt).toContain("[STALE] \"Cap is $1M.\"");
    expect(prompt).not.toContain("Retracted claim.");

    // 4. Passive-voice recipient must NOT trigger false role swap
    expect(
      evaluateClaimAgainstPassage(
        "Buyer shall be paid $100 by Seller.",
        "Seller shall pay Buyer $100.",
        "Seller shall pay Buyer $100.",
      ),
    ).toEqual([]);
    expect(
      evaluateClaimAgainstPassage(
        "Buyer shall pay Seller $100.",
        "Seller shall pay Buyer $100.",
        "Seller shall pay Buyer $100.",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      evaluateClaimAgainstPassage(
        "甲方应由乙方赔偿损失",
        "乙方应赔偿甲方全部直接损失。",
        "乙方应赔偿甲方全部直接损失。",
      ),
    ).toEqual([]);

    // 5. Rotated 90° page crop maps viewport corners through geom.toPdfPoint
    // 612x792 PDF page rotated 90° CW has viewport 792x612 with toPdfPoint(vx, vy) = [vy, vx]
    const rotatedGeom = {
      viewportWidth: 792,
      viewportHeight: 612,
      toPdfPoint: (vx: number, vy: number): [number, number] => [vy, vx],
    };
    expect(cropToPdfRect(rotatedGeom, [0, 0, 1000, 1000])).toEqual({
      x: 0,
      y: 0,
      width: 612,
      height: 792,
    });
    expect(cropToPdfRect(rotatedGeom, [0, 500, 500, 1000])).toEqual({
      x: 306,
      y: 0,
      width: 306,
      height: 396,
    });

    // 6. Structured matrix `value` is verified alongside `claim`
    expect(
      evaluateClaimAgainstPassage(
        "Payment is due within 30 days.",
        "Payment is due within 30 days of invoice.",
        "Payment is due within 30 days",
        { value: "60 days" },
      ),
    ).toContain("60");
    expect(
      evaluateClaimAgainstPassage(
        "Payment is due within 30 days.",
        "Payment is due within 30 days of invoice.",
        "Payment is due within 30 days",
        { value: "30 days" },
      ),
    ).toEqual([]);

    // 7. Percentage-change operands bind to source chronological order and direction
    expect(
      unstatedQuantities("Revenue grew by 20% YoY.", "Revenue was $120M in 2024 and $100M in 2025."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Revenue fell by 16.7% YoY.", "Revenue was $120M in 2024 and $100M in 2025."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Revenue grew by 20% YoY.", "2025 revenue was $120M vs 2024 revenue of $100M."),
    ).toEqual([]);

    // 8. Historical redline claim preserves deleted quote as numeric evidence while active claim rejects it
    expect(
      evaluateClaimAgainstPassage(
        "The fee was previously $100.",
        "The fee is $200.",
        "The fee is $100.",
        { struckOnly: true },
      ),
    ).toEqual([]);
    expect(
      evaluateClaimAgainstPassage(
        "The fee is $100.",
        "The fee is $200.",
        "The fee is $100.",
        { struckOnly: true },
      ).length,
    ).toBeGreaterThan(0);

    // 9. Stale `look` image user turns emitted with lookImageLabel are pruned beyond the latest 2
    const makeLookTurn = (page: number) => ({
      role: "user",
      content: [
        { type: "text", text: lookImageLabel(page) },
        { type: "image", image: new Uint8Array([1, 2, 3]), mediaType: "image/png" },
      ],
    });
    const compacted = compactRunMessages([makeLookTurn(1), makeLookTurn(2), makeLookTurn(3)], 12_000);
    expect(compacted[0]?.content).toEqual([
      { type: "text", text: "[Page 1 image previously viewed — call look again if needed.]" },
    ]);
    expect((compacted[1]?.content as Array<{ type: string }>).some((p) => p.type === "image")).toBe(true);
    expect((compacted[2]?.content as Array<{ type: string }>).some((p) => p.type === "image")).toBe(true);

    // 10. Upper-bound 'shall not exceed' allows affirmative cap restatement while catching bound flips
    expect(
      evaluateClaimAgainstPassage(
        "Liability is capped at $100.",
        "Liability shall not exceed $100.",
        "Liability shall not exceed $100.",
      ),
    ).toEqual([]);
    expect(
      evaluateClaimAgainstPassage(
        "Liability is at least $100.",
        "Liability shall not exceed $100.",
        "Liability shall not exceed $100.",
      ).length,
    ).toBeGreaterThan(0);

    // 11. Margin/share ratios reject reciprocal whole/part (e.g. 400%) while passing part/whole (25%)
    expect(
      unstatedQuantities("Profit margin is 400%.", "Revenue is $100 and profit is $25."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Profit margin is 25%.", "Revenue is $100 and profit is $25."),
    ).toEqual([]);

    // 12. Calendar years inheriting implicit currency never enter derived arithmetic operands
    expect(
      unstatedQuantities("Combined fees total $2144.", "Fees were $120 in 2024 and $100 in 2025."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Combined fees total $220.", "Fees were $120 in 2024 and $100 in 2025."),
    ).toEqual([]);

    // 13. Percentage-point differences require explicit percentage-point wording; relative growth uses baseline
    expect(
      unstatedQuantities("Margin grew by 20%.", "Margin was 10% in 2024 and 30% in 2025."),
    ).toHaveLength(1);
    expect(
      unstatedQuantities("Margin grew by 200%.", "Margin was 10% in 2024 and 30% in 2025."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Margin rose by 20 percentage points.", "Margin was 10% in 2024 and 30% in 2025."),
    ).toEqual([]);
    expect(
      unstatedQuantities("Margin rose by 2000 bps.", "Margin was 10% in 2024 and 30% in 2025."),
    ).toEqual([]);
  });
});
