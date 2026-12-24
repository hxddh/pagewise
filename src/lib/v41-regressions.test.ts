import { describe, expect, it, vi } from "vitest";
import { stopWhenFor } from "./agent";
import { answerSentences } from "./answer-sentences";
import { withClaim, type CitationCheck } from "./citation-check";
import { extractCitations, extractMalformedCitations, hideOpenCitation, sentenceBefore } from "./citations";
import { searchDocumentPages } from "./document-search";
import { createDocumentStore } from "./document-store";
import { assistantReasoning } from "../model/policy";
import { resolveCapabilities } from "../model/capabilities";
import { passageAround } from "./passage";
import { locateQuote } from "./quote-locate";
import { quantities, unstatedQuantities } from "./quantities";
import {
  CITATION_MISSING_ID,
  fixCitations,
  isUncitedFactualAnswer,
  replaceSentence,
} from "./run-citation-check";
import type { TextItemRect } from "./types";

function run(text: string, x: number, y: number, width = 300, height = 12): TextItemRect {
  return { text, rect: { x, y, width, height } };
}

describe("v41 regressions — WP2 step reasoning (44.0: assistant `auto`)", () => {
  const connection = { id: "c_test", kind: "openai" as const, label: "OpenAI", baseURL: "https://api.openai.com/v1" };
  const role = { capabilities: resolveCapabilities(connection, "gpt-5.6") };

  it("lowers reasoning only on blind pre-read steps and preserves full effort once evidence is in hand", () => {
    expect(assistantReasoning(role, "auto", { finalStep: false, hasEvidence: false })).toBe("low");
    expect(assistantReasoning(role, "auto", { finalStep: false, hasEvidence: true })).toBe("high");
    expect(assistantReasoning(role, "auto", { finalStep: true, hasEvidence: false })).toBe("high");
  });

  it("exempts resumable outline({ sections: true }) progress from stopWhenFor meta-tool termination", () => {
    const [, stopMetaLoop] = stopWhenFor(() => 20);
    const resumableSteps = [1, 2, 3].map(() => ({
      toolCalls: [{ toolName: "outline" }],
      toolResults: [{ toolName: "outline", output: { sectionMapNote: "3 sections not summarised yet." } }],
      text: "",
    }));
    expect(stopMetaLoop!({ steps: resumableSteps } as never)).toBe(false);

    // Completing chunk (3rd step finishes the map and drops "not summarised yet")
    // must still allow the next step to read or synthesize rather than stopping.
    const completingSteps = [
      ...resumableSteps.slice(0, 2),
      {
        toolCalls: [{ toolName: "outline" }],
        toolResults: [{ toolName: "outline", output: { sections: [{ title: "All done" }] } }],
        text: "",
      },
    ];
    expect(stopMetaLoop!({ steps: completingSteps } as never)).toBe(false);

    const stalledSteps = [1, 2, 3].map(() => ({
      toolCalls: [{ toolName: "outline" }],
      toolResults: [{ toolName: "outline", output: { sections: [] } }],
      text: "",
    }));
    expect(stopMetaLoop!({ steps: stalledSteps } as never)).toBe(true);
  });
});

describe("v41 regressions — WP3 citations, verification, quantities & search", () => {
  it("flags malformed page-range citations while leaving valid markers alone", () => {
    const malformed = extractMalformedCitations('See 〔p5-10 "some quote"〕 and 〔p3 "valid quote"〕.');
    expect(malformed.map((m) => m.raw)).toEqual(['〔p5-10 "some quote"〕']);
    expect(extractCitations('See 〔p5-10 "some quote"〕 and 〔p3 "valid quote"〕.')).toHaveLength(1);
  });

  it("hides an unclosed streaming citation even across nested brackets", () => {
    expect(hideOpenCitation('Doc ref 〔p3 "京财〔2024〕')).toBe("Doc ref ");
    expect(hideOpenCitation('Doc ref 〔p3 "京财〔2024〕12号"〕 done')).toBe(
      'Doc ref 〔p3 "京财〔2024〕12号"〕 done',
    );
  });

  it("does not swallow prose between currency dollar amounts as LaTeX math", () => {
    const md = 'The setup fee is $100〔p1 "setup fee is $100"〕. The annual fee is $200〔p2 "annual fee is $200"〕.';
    const sents = answerSentences(md);
    expect(sents).toHaveLength(2);
    expect(sents[0]?.citations[0]?.pages).toEqual([1]);
    expect(sents[1]?.citations[0]?.pages).toEqual([2]);
  });

  it("handles nested 〔2024〕 brackets and common corporate abbreviations in sentence splitting", () => {
    const md = 'Acme Inc. issued Notice 〔p3 "京财〔2024〕12号"〕. Next sentence follows.';
    const sents = answerSentences(md);
    expect(sents).toHaveLength(2);
    expect(sents[0]?.text).toContain("Acme Inc.");
    expect(sentenceBefore(md, md.indexOf('〔p3'))).toContain("Acme Inc.");
  });

  it("flags deceptive elisions that omit a negation or exception from the claim", () => {
    const check: CitationCheck = {
      status: "located",
      path: "/doc.pdf",
      page: 2,
      rects: [{ x: 72, y: 640, width: 300, height: 12 }],
      passage: "The Company shall not be required to reimburse travel expenses.",
      skipped: ["not be required to"],
    };
    const deceptive = withClaim(check, "The Company shall reimburse travel expenses.", "shall … reimburse");
    expect(deceptive?.status).toBe("mismatch");

    const honest = withClaim(check, "The Company shall not reimburse travel expenses.", "shall … reimburse");
    expect(honest?.status).toBe("located");

    // Non-negating additive phrases ("not only", "without limitation") must not trigger false alarms.
    const additive = withClaim(
      {
        ...check,
        passage: "The Tenant shall not only pay rent but also maintain insurance.",
        skipped: ["not only"],
      },
      "The Tenant shall pay rent.",
      "Tenant shall … pay rent",
    );
    expect(additive?.status).toBe("located");
  });

  it("separates business/working days from calendar days and supports 100k shorthand and 人民币元", () => {
    expect(unstatedQuantities("Due within 30 calendar days.", "Due within 30 business days.").length).toBeGreaterThan(0);
    expect(unstatedQuantities("Due within 30 business days.", "Due within 30 business days.")).toEqual([]);
    expect(unstatedQuantities("5天内完成", "5个工作日内完成").length).toBeGreaterThan(0);
    expect(unstatedQuantities("5个工作日内完成", "5个工作日内完成")).toEqual([]);
    expect(unstatedQuantities("Threshold is 100k units.", "Threshold is 100,000 units.")).toEqual([]);
    expect(unstatedQuantities("Threshold is 100 units.", "Threshold is 100,000 units.").length).toBeGreaterThan(0);
    expect(unstatedQuantities("保证金为500元", "保证金为人民币500元整")).toEqual([]);
    expect(quantities("Revenue rose 5% while margin fell 5%").map((q) => q.start)).toEqual([13, 34]);
    // Sentence boundaries prevent an earlier decline sentence from excusing a later positive claim.
    expect(unstatedQuantities("收入下降5%。利润增长7%", "Revenue: -5%; Profit: -7%").map((q) => q.text)).toEqual(["7%"]);
    // Banner scale must NOT multiply per-share rows ("except per share amounts").
    expect(
      unstatedQuantities(
        "Earnings per share were $2.50 million.",
        "(in $ millions, except per share amounts) Earnings per share 2.50",
      ).map((q) => q.text),
    ).toEqual(["$2.50 million"]);
    expect(
      unstatedQuantities(
        "Cloud revenue was $42.5 million.",
        "(in $ millions, except per share amounts) Cloud revenue 42.5",
      ),
    ).toEqual([]);
    // Section/article references must preserve character offsets for clauseOf in statedAsLoss and per-share rows.
    expect(unstatedQuantities("Under Sections 1, 2, 3, 4 and 5, loss was 5%.", "-5%")).toEqual([]);
    expect(
      unstatedQuantities(
        "Earnings per share were $2.50 million.",
        "Sections 1, 2 and 3 (in $ millions, except per share amounts) Earnings per share 2.50",
      ).map((q) => q.text),
    ).toEqual(["$2.50 million"]);
  });

  it("locates concise 4-character CJK quotes without marking them tooShort", () => {
    const items = [run("质保期为最终验收合格之日起三十六个月。", 72, 640)];
    const out = locateQuote(items, "质保期为");
    expect(out.status).toBe("located");
  });

  it("includes column header and unit banner for multi-column financial table rows in passageAround", () => {
    const items = [
      run("(in $ millions)", 72, 718, 110, 11),
      run("Metric", 72, 700, 90, 12),
      run("2024", 220, 700, 60, 12),
      run("2025", 320, 700, 60, 12),
      run("Revenue", 72, 680, 90, 12),
      run("31.0", 220, 680, 60, 12),
      run("42.5", 320, 680, 60, 12),
    ];
    const passage = passageAround(items, [items[4]!.rect]);
    expect(passage).toContain("in $ millions");
    expect(passage).toContain("2025");
    expect(passage).toContain("42.5");

    // Headerless table: topmost data row with arbitrary numeric figures must NOT bleed into Profit row.
    const headerless = [
      run("Revenue", 72, 700, 90, 12),
      run("100", 220, 700, 60, 12),
      run("200", 320, 700, 60, 12),
      run("Profit", 72, 680, 90, 12),
      run("10", 220, 680, 60, 12),
      run("20", 320, 680, 60, 12),
    ];
    const profitPassage = passageAround(headerless, [headerless[3]!.rect]);
    expect(profitPassage).not.toContain("200");
    expect(profitPassage).toContain("Profit 10 20");
  });

  it("detects uncited factual answers, skips refusals, and replaces uncited answers cleanly in fixCitations", () => {
    expect(isUncitedFactualAnswer("The contract total is $500,000 payable within 30 business days.")).toBe(true);
    expect(isUncitedFactualAnswer("The document does not mention any termination fee.")).toBe(false);
    expect(isUncitedFactualAnswer("文档中未提及任何违约金条款。")).toBe(false);
    expect(isUncitedFactualAnswer('Total is $500,000〔p1 "Total is $500,000"〕.')).toBe(false);

    const parts = [
      { type: "text", text: "The contract total is $500,000 payable within 30 business days." },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: "Add citations" },
      { type: "text", text: 'The contract total is $500,000〔p1 "total is $500,000"〕.' },
    ];
    const fixed = fixCitations(parts, { finished: true });
    expect(fixed.applied).toBe(1);
    const texts = fixed.parts.filter((p) => p.type === "text").map((p) => p.text);
    expect(texts).toEqual(['The contract total is $500,000〔p1 "total is $500,000"〕.']);
  });

  it("keeps one answer when the rewrite still quotes nothing (45.0: the reader saw it twice)", () => {
    const uncited = "The contract total is $500,000 payable within 30 business days.";
    const parts = [
      { type: "text", text: uncited },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: "Add citations" },
      { type: "text", text: uncited },
    ];
    const fixed = fixCitations(parts, { finished: true });
    expect(fixed.applied).toBe(0);
    expect(fixed.parts.filter((p) => p.type === "text").map((p) => p.text)).toEqual([uncited]);
  });

  it("keeps a rewrite that retracts the claim with 〔—〕 in place of the unsupported answer", () => {
    // The nudge asks for exactly this when the document has no such figure: the
    // retraction replaces the claim, rather than the claim surviving it.
    const uncited = "The contract total is $500,000 payable within 30 business days.";
    const retraction = "The document does not state a contract total 〔—〕.";
    const parts = [
      { type: "text", text: uncited },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: "Add citations" },
      { type: "text", text: retraction },
    ];
    const fixed = fixCitations(parts, { finished: true });
    expect(fixed.applied).toBe(1);
    expect(fixed.parts.filter((p) => p.type === "text").map((p) => p.text)).toEqual([retraction]);
  });

  it("preserves list prefixes and sanitizes table cell pipes in replaceSentence", () => {
    const bullet = '- Fee is $500〔p1 "Fee is $500"〕.\n- Next item.';
    expect(replaceSentence(bullet, '〔p1 "Fee is $500"〕', 'Fee is $350〔p1 "Fee is $350"〕.')).toBe(
      '- Fee is $350〔p1 "Fee is $350"〕.\n- Next item.',
    );

    const row = '| Warranty | 12 months 〔p2 "12 months"〕 | Notes |';
    expect(replaceSentence(row, '〔p2 "12 months"〕', '| 36 months | extra |')).toBe(
      '| Warranty | 36 months / extra | Notes |',
    );
    expect(replaceSentence(row, '〔p2 "12 months"〕', '36 months 〔p2 "Revenue | 42.5"〕')).toBe(
      '| Warranty | 36 months 〔p2 "Revenue | 42.5"〕 | Notes |',
    );
    expect(replaceSentence(row, '〔p2 "12 months"〕', "")).toBe("| Warranty | — | Notes |");
  });

  it("applies right word-boundary matching for short ASCII queries in document search", () => {
    const hits = searchDocumentPages(
      [{ page: 1, text: "Paid claims are excluded, while AI governance applies and air travel is covered." }],
      "AI",
      80,
      true,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet.toLowerCase()).toContain("ai governance");
  });
});

describe("v41 regressions — WP4 json-store A -> B -> A flush safety", () => {
  it("does not lose dirty edits when a document is reloaded while a previous flush is in flight", async () => {
    const disk = new Map<string, unknown>();
    let releaseFirstSave: (() => void) | null = null;
    let saves = 0;

    const handle = {
      get: async <T,>(k: string) => disk.get(k) as T | undefined,
      set: async (k: string, v: unknown) => {
        disk.set(k, structuredClone(v));
      },
      delete: async (k: string) => disk.delete(k),
      has: async (k: string) => disk.has(k),
      keys: async () => [...disk.keys()],
      save: async () => {
        saves += 1;
        if (saves === 1) {
          await new Promise<void>((r) => {
            releaseFirstSave = r;
          });
        }
      },
    };

    const { createStoreRuntime } = await import("./json-store");
    const runtime = createStoreRuntime(() => handle);
    const store = createDocumentStore<{ path: string; identity?: string; entries: Array<{ id: string; text: string }> }, { id: string; text: string }>(
      runtime,
      {
        file: "test-v41.json",
        key: "docs",
        version: 1,
        migrations: [],
        flushDelayMs: 5,
        maxPerDoc: 100,
        maxTotal: 100,
        entriesOf: (d) => d.entries,
        build: (path, entries, identity) => ({ path, identity, entries }),
        sanitize: (raw) => (Array.isArray(raw) ? raw : []),
      },
    );

    store.identify("/a.pdf", "id-a");
    store.replace("/a.pdf", [{ id: "1", text: "first" }]);
    const flushPromise = store.flush();
    await vi.waitFor(() => expect(releaseFirstSave).not.toBeNull());
    // Simulate rapid A -> B -> A while flush of A is still in flight.
    store.forget("/a.pdf");
    const reopened = store.reopen("/a.pdf");
    expect(reopened).toEqual([{ id: "1", text: "first" }]);
    releaseFirstSave!();
    await flushPromise;
    expect(store.cached("/a.pdf")).toEqual([{ id: "1", text: "first" }]);
  });
});
