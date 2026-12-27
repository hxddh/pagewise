import { tool } from "ai";
import { z } from "zod";
import { findSectionIndex, sectionRange } from "../../section-range";
import { waitForDocumentExtraction } from "../../load-document";
import { pageForLabel } from "../../page-labels";
import * as R from "../reading";
import type { ReadBudget } from "../reading";
import { readToModelOutput } from "../model-output";

import { docCache } from "../../doc-cache";
import { buildKnowledgeGraph, pageCrossRefHints } from "../../../document/knowledge-graph";
import { continuedTableHeaderAcross } from "../continued-table";

/** Characters a read returns unless asked for more: a few dense pages. */
export const DEFAULT_READ_CHARS = 20_000;

/** One page as a read returns it: the words, or why there are none. */
export interface ReadPage {
  page: number;
  printedAs?: string;
  text?: string;
  /** False when the text stops short; `next` says where it resumes. */
  complete?: boolean;
  /** "ocr" or "vision" when the words were recognised from an image rather than extracted. */
  source?: "ocr" | "vision";
  /** The page carries struck-out words (`<s>…</s>` / `~~…~~`). */
  struck?: true;
  /** No words: "empty" (nothing on it), "scan-limit" (the run's scans are spent), "index-failed". */
  status?: "empty" | "scan-limit" | "index-failed";
  reason?: string;
  /**
   * Characters on the page the reader cannot see (white on white, off the page,
   * zero-size), when the page-text payload reports them (`hiddenTextChars`).
   */
  hiddenTextChars?: number;
  /**
   * The page opens on rows of a table begun on `from`, which this read did not
   * return: that table's header, so the rows have their columns (47.0).
   */
  continuesTable?: { from: number; header: string };
}

/**
 * The page-text payload's count of text invisible to the reader, when the
 * extractor reports one. Read defensively: older payloads have no such field.
 */
export function hiddenTextCharsOf(page: unknown): number | undefined {
  const n = (page as { hiddenTextChars?: unknown } | undefined)?.hiddenTextChars;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/**
 * Sheet numbers from what a model writes: 12, "12", "12-15", "3, 7, 12–15",
 * "p. 12", "pages 5-8", [3, 7] — at most `limit` (the document's last page),
 * so "1-1000000" costs no more than the pages there are (Codex on #211).
 * `beyond` names what was asked past the end. Null when any part is invalid.
 */
export function parsePages(
  input: number | string | readonly number[],
  limit = Number.MAX_SAFE_INTEGER,
): { pages: number[]; beyond: string[] } | null {
  const spans: Array<[number, number]> = [];
  if (typeof input === "number") spans.push([input, input]);
  else if (Array.isArray(input)) for (const p of input) spans.push([p, p]);
  else {
    const cleaned = (input as string)
      .replace(/\b(?:pages?|pp?\.?)\s*(?=\d)/gi, "")
      .trim();
    for (const part of cleaned.split(/[,，、;\s]+/).filter(Boolean)) {
      const m = /^(\d{1,9})(?:\s*[-–—~]\s*(\d{1,9}))?$/.exec(part);
      if (!m) return null;
      spans.push([Number(m[1]), m[2] === undefined ? Number(m[1]) : Number(m[2])]);
    }
  }
  if (spans.length === 0) return null;
  const seen = new Set<number>();
  const pages: number[] = [];
  const beyond: string[] = [];
  for (const [a, b] of spans) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a) return null;
    if (b > limit) beyond.push(a > limit ? (a === b ? `${a}` : `${a}-${b}`) : `${limit + 1}-${b}`.replace(/^(\d+)-\1$/, "$1"));
    for (let p = a; p <= Math.min(b, limit); p += 1) {
      if (!seen.has(p)) (seen.add(p), pages.push(p));
    }
  }
  return { pages, beyond };
}

/**
 * The `read` tool (v33/42.0): one reader for every span. Until v33 there were three —
 * a page (or up to eight), a range and a section — each with its own way to
 * resume, its own minimum and its own notes, and a run that had read a page was
 * answered "already returned" when it asked again. Now a read returns each page
 * it was asked for as data, a `next` to continue from, where the run's budget
 * stands, and compact zero-LLM cross-reference/definition pointers.
 */
export function createReadTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, tokens: number) => void,
) {
  return tool({
    description:
      "Read the document's text: pages by number, a page by its printed label, or a section by its heading. " +
      "Returns each page's words, and `next` when there is more to continue from.",
    inputSchema: z.object({
      pages: z
        .union([z.number().int().min(1), z.string().min(1), z.array(z.coerce.number().int().min(1)).min(1)])
        .optional()
        .describe('Sheet numbers, as the tools number them: 12, "12-15" or "3, 7, 12-15"'),
      label: z.string().min(1).optional().describe('A page as printed on it, e.g. "xiv"'),
      section: z
        .string()
        .min(1)
        .optional()
        .describe("A heading from outline; with pages, the one at that page when several share the title"),
      offset: z.coerce.number().int().min(0).optional().describe("Characters to skip on the first page (from `next`)"),
      maxChars: z.coerce
        .number()
        .int()
        .min(1_000)
        .max(60_000)
        .optional()
        .describe(`Most characters to return (default ${DEFAULT_READ_CHARS})`),
    }),
    contextSchema: R.docToolContextSchema,
    // The model reads pages as plain text: headers and the words verbatim (model-output.ts).
    toModelOutput: readToModelOutput,
    execute: R.bindToolExecute(
      () => budget.gen,
      async ({ pages, label, section, offset = 0, maxChars }, options, runGen) => {
        const remainingTokens = Math.max(0, budget.max - budget.used);
        const effectiveMaxChars =
          maxChars ??
          Math.min(60_000, Math.max(4_000, Math.min(48_000, remainingTokens < 8_000 ? Math.floor(remainingTokens * 3) : Math.max(DEFAULT_READ_CHARS, Math.floor(remainingTokens * 1.5)))));
        const path = R.activeDocPath(options);
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);

        let wanted: number[];
        /** What was asked past the last page, as written ranges. */
        let beyond: string[] = [];
        let sectionTitle: string | undefined;
        if (section) {
          const outline = R.resolveOutline(doc);
          // "Exercises" in every chapter: `pages` names which one (31.5).
          const near = pages === undefined ? null : parsePages(pages, doc.totalPages || undefined)?.pages[0] ?? null;
          const range = sectionRange(
            outline,
            findSectionIndex(outline, section, near === null ? undefined : { page: near, totalPages: doc.totalPages }),
            doc.totalPages,
          );
          if (!range) {
            throw new Error(
              outline.length === 0
                ? "This document has no section headings; read it by pages."
                : `No section matches "${section}"; outline lists the headings there are.`,
            );
          }
          sectionTitle = range.title;
          wanted = [];
          for (let p = range.startPage; p <= range.endPage; p += 1) wanted.push(p);
        } else if (label) {
          // A label that matches no page is an error, never page 1 (v33).
          const page = doc.pageLabels
            ? pageForLabel(doc.pageLabels, label)
            : /^\d+$/.test(label.trim())
              ? Number(label.trim())
              : null;
          if (page === null) throw new Error(`No page is printed as "${label}".`);
          wanted = [page];
        } else if (pages !== undefined) {
          const parsed = parsePages(pages, doc.totalPages > 0 ? doc.totalPages : undefined);
          if (!parsed) throw new Error(`"${pages}" is not a page list; write 12, "12-15" or "3, 7, 12-15".`);
          // In page order: `next` names the pages left as ranges, and its offset belongs to the
          // first of them, so the order read must be the order continued (Codex on #211).
          wanted = [...parsed.pages].sort((a, b) => a - b);
          beyond = parsed.beyond;
        } else {
          throw new Error("Say what to read: pages, label or section.");
        }

        const total = doc.totalPages;
        const past = total > 0 ? wanted.filter((p) => p > total) : [];
        if (past.length > 0) {
          wanted = wanted.filter((p) => p <= total);
          beyond = [...beyond, R.compressPageRanges(past)];
        }
        if (wanted.length === 0) throw new Error(`"${doc.name}" has ${total} page(s).`);
        R.assertPageInBounds(doc, wanted[0]!);

        const out: ReadPage[] = [];
        const carried: number[] = [];
        const carriedTexts: Array<{ page: number; text: string }> = [];
        let chars = 0;
        let next: { pages: string; offset?: number } | undefined;

        for (let i = 0; i < wanted.length; i += 1) {
          const page = wanted[i]!;
          const rest = (from: number, at = 0) => ({
            pages: R.compressPageRanges(wanted.slice(from)),
            ...(at > 0 ? { offset: at } : {}),
          });
          if (budget.used >= R.readCeiling(budget) || chars >= effectiveMaxChars) {
            next = rest(i);
            break;
          }
          const printedAs = R.printedLabel(doc, page) ?? undefined;
          const read = await R.readPageText(path, page, budget, runGen, options.abortSignal);
          if (read.scanLimit) {
            out.push({ page, ...(printedAs ? { printedAs } : {}), status: "scan-limit" });
            continue;
          }
          if (!read.text.trim()) {
            out.push({
              page,
              ...(printedAs ? { printedAs } : {}),
              ...(read.indexFailure ? { status: "index-failed" as const, reason: read.indexFailure } : { status: "empty" as const }),
            });
            continue;
          }
          const start = i === 0 ? Math.min(offset, read.text.length) : 0;
          const remaining = read.text.slice(start);
          const room = Math.min(effectiveMaxChars - chars, R.affordableChars(remaining, budget));
          if (room <= 0) {
            next = rest(i, start);
            break;
          }
          const slice = remaining.slice(0, room);
          const complete = slice.length === remaining.length;
          chars += slice.length;
          chargeBudget(runGen, R.estimateTokens(slice));
          carried.push(page);
          carriedTexts.push({ page, text: slice });
          const cachedPages = docCache.getPages(path);
          const hiddenTextChars = hiddenTextCharsOf(cachedPages.find((p) => p.page === page));
          // From the page's start only, and not when the page before was just returned with its header.
          // A table over three or more pages: its header is on the first page that has one (47.1.0).
          const continued =
            start === 0 && page > 1 && !carried.includes(page - 1)
              ? continuedTableHeaderAcross(slice, (back) => cachedPages.find((p) => p.page === page - back)?.text)
              : null;
          const tableHeader = continued?.header ?? null;
          if (tableHeader) chargeBudget(runGen, R.estimateTokens(tableHeader));
          out.push({
            page,
            ...(printedAs ? { printedAs } : {}),
            ...(hiddenTextChars ? { hiddenTextChars } : {}),
            ...(continued ? { continuesTable: { from: page - continued.back, header: continued.header } } : {}),
            text: slice,
            ...(complete ? {} : { complete: false }),
            ...(read.source === "ocr" || read.source === "vision" ? { source: read.source } : {}),
            ...(R.hasStruckMarkup(slice) ? { struck: true as const } : {}),
          });
          if (!complete) {
            next = rest(i, start + slice.length);
            break;
          }
        }

        const crossRefs =
          total >= 5 && carriedTexts.length > 0
            ? pageCrossRefHints(buildKnowledgeGraph(docCache.getPages(path), R.resolveOutline(doc)), carriedTexts)
            : undefined;

        return {
          ...(sectionTitle ? { section: sectionTitle } : {}),
          pages: out,
          ...(next ? { next } : {}),
          ...(beyond.length > 0 ? { outOfRange: beyond.join(", "), totalPages: total } : {}),
          ...(crossRefs ? { crossRefs } : {}),
          budget: R.budgetState(budget),
          ...R.chargedAttachments(doc, path, carried, runGen, chargeBudget),
        };
      },
    ),
  });
}
