import { beforeEach, describe, expect, it, vi } from "vitest";

const mockTextItems = vi.hoisted(() => ({
  byPage: new Map<number, Array<{ text: string; rect: { x: number; y: number; width: number; height: number } }>>(),
}));

vi.mock("./pdf", () => ({
  pageTextItems: vi.fn(async (_path: string, page: number) => mockTextItems.byPage.get(page) ?? []),
  renderPageRegionToDataUrl: vi.fn(async () => "data:image/png;base64,AA=="),
  getPageGeometry: vi.fn(async () => ({ view: [0, 0, 612, 792], rotate: 0, width: 612, height: 792 })),
}));

vi.mock("./ocr/ocr-service", () => ({
  ocrEnabled: () => false,
  ocrPage: async () => null,
}));

import { setActiveReaderSelection, clearActiveReaderSelection } from "./active-selection";
import { coerceNumericToolInput } from "./agent-tool-repair";
import { createDocumentTools, newReadBudget } from "./agent-tools";
import { buildDocumentMapInstructions, buildViewContextInstructions } from "./agent-view-context";
import { verifiedSentences } from "./answer-sentences";
import { checkAnswer, clearCitationChecks } from "./citation-check";
import { claimSpanBefore, extractCitations, hideOpenCitation } from "./citations";
import { docCache } from "./doc-cache";
import { clearSearchFoldCache, searchDocumentPages } from "./document-search";
import { clearFindingAnchors } from "./finding-anchors";
import { forgetFindings } from "./finding-store";
import { addMark, forgetMarks } from "./mark-store";
import { buildSmartStarters } from "./smart-starters";

const DOC_PATH = "/docs/v29.pdf";
const toolCtx = { context: { defaultDocPath: DOC_PATH } } as never;

type ToolMap = Record<string, { execute: (input: unknown, options: unknown) => Promise<unknown> }>;

describe("v29.0 regressions", () => {
  beforeEach(() => {
    docCache.clear();
    clearSearchFoldCache();
    clearCitationChecks();
    clearFindingAnchors();
    forgetFindings(DOC_PATH);
    forgetMarks(DOC_PATH);
    clearActiveReaderSelection();
    mockTextItems.byPage.clear();
  });

  it("parses GB/T 9704 nested 〔YYYY〕 brackets inside citation quotes and streaming tails", () => {
    const md =
      '根据政策要求，研发费用加计扣除比例提高至100%〔p4 "依据《财政部 税务总局公告〔2024〕3号》第一条，比例提高至100%"〕。';
    const cites = extractCitations(md);
    expect(cites).toHaveLength(1);
    expect(cites[0]!.pages).toEqual([4]);
    expect(cites[0]!.quote).toBe("依据《财政部 税务总局公告〔2024〕3号》第一条，比例提高至100%");

    const span = claimSpanBefore(md, cites[0]!.index);
    expect(span).toContain("研发费用加计扣除比例提高至100%");

    // Half-streamed open citation with nested 〔2024〕 stays hidden until the outer 〕 arrives,
    // while plain prose 〔2024〕 outside a citation stays visible.
    const plain = "根据财税〔2024〕3号文件精神";
    expect(hideOpenCitation(plain)).toBe(plain);

    const streaming = '结论成立〔p4 "依据《公告〔2024〕3号》第';
    expect(hideOpenCitation(streaming)).toBe("结论成立");
  });

  it("verifies a record entry against the page at once and names the figures it does not state", async () => {
    docCache.set({
      path: DOC_PATH,
      name: "v29.pdf",
      kind: "pdf",
      page_count: 2,
      totalPages: 2,
      stamp: "s1",
      pages: [
        { page: 1, text: "Total contract value is $12.5 million over three years.", needs_vision: false, has_table: false },
        { page: 2, text: "Renewal requires 60 days notice.", needs_vision: false, has_table: false },
      ],
      outline: [],
      links: [],
      figures: [],
    } as never);
    mockTextItems.byPage.set(1, [
      {
        text: "Total contract value is $12.5 million over three years.",
        rect: { x: 72, y: 700, width: 300, height: 12 },
      },
    ]);

    // An open document's record is in memory, as the workbench loads it on open.
    await (await import("./finding-store")).loadFindings(DOC_PATH);
    const t = createDocumentTools(newReadBudget()) as unknown as ToolMap;
    const ok = (await t.record!.execute(
      {
        claim: "The contract is worth $12.5 million.",
        pages: [1],
        evidence: "Total contract value is $12.5 million",
      },
      toolCtx,
    )) as { evidence: string };
    expect(ok.evidence).toBe("located");

    const badNum = (await t.record!.execute(
      {
        claim: "The contract is worth $19.5 million.",
        pages: [1],
        evidence: "Total contract value is $12.5 million",
      },
      toolCtx,
    )) as { evidence: string; notOnPage?: string[] };
    expect(badNum.evidence).toBe("mismatch");
    expect(badNum.notOnPage).toContain("$19.5 million");
  });

  it("repairs p-prefixed pages, page ranges, and stringified booleans in coerceNumericToolInput", () => {
    const fixed = coerceNumericToolInput(
      JSON.stringify({
        page: "p5",
        pages: ["1-3", "p7"],
        selection: "true",
      }),
    );
    expect(fixed).not.toBeNull();
    expect(JSON.parse(fixed!)).toEqual({
      page: 5,
      pages: [1, 2, 3, 7],
      selection: true,
    });
  });

  it("injects active reader selection and viewing-page PDF annotations into agent context", () => {
    docCache.set({
      path: DOC_PATH,
      name: "v29.pdf",
      kind: "pdf",
      page_count: 3,
      totalPages: 3,
      stamp: "s1",
      pages: [
        { page: 1, text: "First page body.", needs_vision: false, has_table: false },
        { page: 2, text: "Second page body.", needs_vision: false, has_table: false },
        { page: 3, text: "Third page body.", needs_vision: false, has_table: false },
      ],
      outline: [],
      links: [],
      figures: [],
      annotations: [
        {
          page: 2,
          id: "a2",
          subtype: "StrikeOut",
          quoted: "waive late fees",
          contents: "Removed in final draft",
          rect: { x: 10, y: 10, width: 40, height: 10 },
        },
      ],
    } as never);

    setActiveReaderSelection({
      path: DOC_PATH,
      page: 2,
      text: "Section 4.2: Lessee shall maintain liability coverage.",
      kind: "text",
    });

    const viewHint = buildViewContextInstructions({
      path: DOC_PATH,
      docName: "v29.pdf",
      viewingPage: 2,
      totalPages: 3,
      userText: "Explain this clause",
      includeViewingPage: false,
    });
    expect(viewHint).toContain("currently has this passage highlighted on page 2");
    expect(viewHint).toContain("Section 4.2: Lessee shall maintain liability coverage.");

    const mapHint = buildDocumentMapInstructions(DOC_PATH, 2);
    expect(mapHint).toContain("PDF annotations on p2");
    expect(mapHint).toContain("[StrikeOut]");
    expect(mapHint).toContain("Removed in final draft");
  });

  it("generates document-aware smart starters and keeps ASCII + CJK search parity", () => {
    const doc = {
      path: DOC_PATH,
      name: "v29.pdf",
      kind: "pdf" as const,
      page_count: 6,
      totalPages: 6,
      stamp: "s1",
      pages: [],
      outline: [
        { title: "Methodology", page: 2, level: 1 },
        { title: "Results", page: 4, level: 1 },
      ],
      tablePages: [4],
      figures: [{ page: 5, rect: { x: 0, y: 0, width: 100, height: 100 } }],
    };
    addMark(DOC_PATH, {
      page: 2,
      rects: [{ x: 10, y: 10, width: 50, height: 12 }],
      text: "Highlighted assumption",
      stamp: "s1",
    });
    const t = (key: string, vars?: Record<string, string | number>) =>
      `${key}:${JSON.stringify(vars ?? {})}`;
    const starters = buildSmartStarters(doc as never, 2, 6, t);
    expect(starters).toHaveLength(3);
    expect(starters[0]).toContain("empty.starterSection");
    expect(starters[1]).toContain("empty.starterTables");
    expect(starters[2]).toContain("empty.starterMarks");

    // ASCII fast-path + CJK line-wrap search parity
    const hitsAscii = searchDocumentPages(
      [{ page: 1, text: "Fast ASCII Folding Path matches Sub-Pixel Zoom." }],
      "sub-pixel zoom",
      10,
    );
    expect(hitsAscii).toHaveLength(1);
    expect(hitsAscii[0]!.match).toBe("Sub-Pixel Zoom");

    const hitsCjk = searchDocumentPages(
      [{ page: 2, text: "第一条 违约\n责任由违约方承担。" }],
      "违约责任",
      10,
    );
    expect(hitsCjk).toHaveLength(1);
  });

  it("keeps multi-page table rows anchored to each citation's own page in verifiedSentences", async () => {
    mockTextItems.byPage.set(2, [
      { text: "2023 gross margin was 18.4% across North America.", rect: { x: 50, y: 600, width: 280, height: 12 } },
    ]);
    mockTextItems.byPage.set(5, [
      { text: "2024 gross margin rose to 24.1% across North America.", rect: { x: 50, y: 600, width: 280, height: 12 } },
    ]);

    const md = [
      "| Metric | 2023 | 2024 |",
      "|---|---|---|",
      '| Gross margin | 18.4%〔p2 "2023 gross margin was 18.4%"〕 | 24.1%〔p5 "2024 gross margin rose to 24.1%"〕 |',
    ].join("\n");

    await checkAnswer(DOC_PATH, 6, md);
    const verified = verifiedSentences(DOC_PATH, md);
    expect(verified).toHaveLength(2);
    expect(verified.map((v) => v.page)).toEqual([2, 5]);
  });

});
