/**
 * Does the assistant's search find the page, when asked in the reader's words?
 *
 * Each question is a query as a model would type it — a few keywords, in the
 * words a reader would use rather than the document's — and the wording the
 * answer rests on. The right pages are not written down by hand: they are the
 * pages whose text carries that wording, found here, so a question cannot
 * quietly point at the wrong page.
 *
 * Scored for the search as it was before 13.0 (exact substring, page order)
 * and as it is now (the same, then ranked terms when the phrase is nowhere).
 * A hit is the right page among the first three pages returned: past three, a
 * model is reading its way to the answer rather than being taken there.
 */
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { searchForAgent } from "../src/document/search";
import { searchDocumentPages as searchInDocument } from "../src/lib/document-search";
import { corpusFiles, loadDoc, longCorpusFiles, OUT, type DumpDoc } from "./lib/corpus";
import { LONG_QUESTIONS } from "./long-questions";
import { QUESTIONS, type Question } from "./questions";

/**
 * The single lookups only (24.0). The set grew list, cross-page, unanswerable
 * and scanned questions for the live baseline; this gate was set on the 36
 * lookups and keeps measuring exactly them — a "none" question has no right
 * page, and a list question's right page is not what one query is for.
 */
const SEARCH_QUESTIONS = QUESTIONS.filter((q) => q.kind === "lookup");

const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\-­‐-—'"‘’“”]/g, "");

function pagesWith(doc: DumpDoc, answer: string): number[] {
  const needle = squash(answer);
  return doc.pages.filter((p) => squash(p.text).includes(needle)).map((p) => p.page);
}

function firstPages(hits: Array<{ page: number }>, n: number): number[] {
  const out: number[] = [];
  for (const h of hits) {
    if (!out.includes(h.page)) out.push(h.page);
    if (out.length >= n) break;
  }
  return out;
}

describe("search", () => {
  it("finds the page asked about in the reader's words", () => {
    const docs = new Map(corpusFiles().map((f) => {
      const d = loadDoc(f);
      return [d.id, d] as const;
    }));
    const rows: Array<{ q: Question; expected: number[]; before: number[]; after: number[] }> = [];
    for (const q of SEARCH_QUESTIONS) {
      const doc = docs.get(q.doc);
      if (!doc) continue; // a fetched document that was not fetched
      const expected = pagesWith(doc, q.answer!);
      expect(expected, `"${q.answer}" must be on some page of ${q.doc}`).not.toHaveLength(0);
      const pages = doc.pages.map((p) => ({ page: p.page, text: p.text }));
      rows.push({
        q,
        expected,
        before: firstPages(searchInDocument(pages, q.query, 13), 3),
        after: firstPages(searchForAgent(pages, q.query, 13), 3),
      });
    }
    const hit = (got: number[], want: number[]) => got.some((p) => want.includes(p));
    const before = rows.filter((r) => hit(r.before, r.expected)).length;
    const after = rows.filter((r) => hit(r.after, r.expected)).length;
    // Stricter, because several documents here are three pages long and
    // "right page in the first three" is nearly free on them.
    const firstBefore = rows.filter((r) => hit(r.before.slice(0, 1), r.expected)).length;
    const firstAfter = rows.filter((r) => hit(r.after.slice(0, 1), r.expected)).length;
    const lines = [
      "| document | query | right page | before | after |",
      "|---|---|---|---|---|",
      ...rows.map(
        (r) =>
          `| ${r.q.doc} | ${r.q.query} | ${r.expected.join(",")} | ${r.before.join(",") || "—"}${hit(r.before, r.expected) ? " ✓" : ""} | ${r.after.join(",") || "—"}${hit(r.after, r.expected) ? " ✓" : ""} |`,
      ),
      `| **all** | ${rows.length} questions | | **${before}** | **${after}** |`,
      `| **first page right** | | | **${firstBefore}** | **${firstAfter}** |`,
    ];
    console.log(lines.join("\n"));
    writeFileSync(join(OUT, "search.json"), JSON.stringify({ questions: rows.length, before, after, firstBefore, firstAfter, rows }, null, 2));

    // Never worse on any single question than the search it replaces.
    for (const r of rows) {
      if (hit(r.before, r.expected)) expect(hit(r.after, r.expected), `${r.q.doc}: ${r.q.query}`).toBe(true);
    }
    expect(after / rows.length).toBeGreaterThanOrEqual(SEARCH_GATE);
    expect(firstAfter / rows.length).toBeGreaterThanOrEqual(SEARCH_TOP1_GATE);
  });

  it("finds the page in a book-length document (38.0)", (ctx) => {
    const docs = new Map(longCorpusFiles().map((f) => {
      const d = loadDoc(f);
      return [d.id, d] as const;
    }));
    if (docs.size === 0) return ctx.skip(); // `npm run eval:fetch` not run
    const rows: Array<{ q: Question; pages: number; expected: number[]; got: number[] }> = [];
    for (const q of LONG_QUESTIONS) {
      const doc = docs.get(q.doc);
      if (!doc) continue;
      const expected = pagesWith(doc, q.answer!);
      expect(expected, `"${q.answer}" must be on some page of ${q.doc}`).not.toHaveLength(0);
      rows.push({ q, pages: doc.pages.length, expected, got: firstPages(searchForAgent(doc.pages, q.query, 13, doc.outline ?? []), 3) });
    }
    const hit = (got: number[], want: number[]) => got.some((p) => want.includes(p));
    const top3 = rows.filter((r) => hit(r.got, r.expected)).length;
    const top1 = rows.filter((r) => hit(r.got.slice(0, 1), r.expected)).length;
    console.log([
      "| document | query | right page | got |",
      "|---|---|---|---|",
      ...rows.map((r) => `| ${r.q.doc} (${r.pages} pp) | ${r.q.query} | ${r.expected.join(",")} | ${r.got.join(",") || "—"}${hit(r.got, r.expected) ? " ✓" : ""} |`),
      `| **all** | ${rows.length} questions | | first three **${top3}**, first **${top1}** |`,
    ].join("\n"));
    writeFileSync(join(OUT, "search-long.json"), JSON.stringify({ questions: rows.length, top3, top1, rows }, null, 2));
    expect(top3 / rows.length).toBeGreaterThanOrEqual(LONG_SEARCH_GATE);
    expect(top1 / rows.length).toBeGreaterThanOrEqual(LONG_SEARCH_TOP1_GATE);
  });

  it("handles ligatures, hyphenated line wraps, fair multi-page coverage, heading boost, and CJK synonym backoff (v25–v30)", () => {
    const ligPages = [
      { page: 1, text: "Introductory overview." },
      { page: 2, text: "An efﬁcient workﬂow improves admis-\nsion control latency." },
    ];
    expect(searchInDocument(ligPages, "efficient workflow", 10).map((h) => h.page)).toEqual([2]);
    expect(searchInDocument(ligPages, "admission control", 10).map((h) => h.page)).toEqual([2]);

    const densePages = [
      { page: 1, text: "clause ".repeat(120) },
      { page: 2, text: "unrelated body" },
      { page: 5, text: "final termination clause applies here" },
    ];
    const fair = searchInDocument(densePages, "clause", 10);
    expect(fair.some((h) => h.page === 5)).toBe(true);

    const cjkPages = [
      { page: 1, text: "第一条 合同标的与交付地点" },
      { page: 3, text: "第六条 质保期为最终验收合格之日起三十六个月" },
    ];
    expect(searchForAgent(cjkPages, "保修期限", 5)[0]?.page).toBe(3);

    const headingPages = [
      {
        page: 1,
        text: "Overview of general obligations, including indemnification procedures described later in this agreement.",
      },
      {
        page: 8,
        text: "## 8. Indemnification Cap\nLiability under this section shall not exceed total fees paid.",
      },
    ];
    expect(searchForAgent(headingPages, "indemnification limitation", 5)[0]?.page).toBe(8);
  });
});

/** Right page in the first three, over the whole question set. */
export const SEARCH_GATE = 0.95;
/** Right page ranked #1, over the whole question set (30.0). */
export const SEARCH_TOP1_GATE = 0.8;
/** Book-length documents (38.0): right page in the first three. */
export const LONG_SEARCH_GATE = 0.7;
/** Book-length documents (38.0): right page ranked #1. */
export const LONG_SEARCH_TOP1_GATE = 0.5;
