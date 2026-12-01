import { tool } from "ai";
import { z } from "zod";
import { findSectionIndex, sectionRange } from "../../section-range";
import { waitForDocumentExtraction } from "../../load-document";
import { pageForLabel } from "../../page-labels";
import * as R from "../reading";
import type { ReadBudget } from "../reading";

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
}

/**
 * Sheet numbers from what a model writes: 12, "12", "12-15", "3, 7, 12–15".
 * Null when any part is not a page or a range of them.
 */
export function parsePages(input: number | string | readonly number[]): number[] | null {
  if (typeof input === "number") return Number.isInteger(input) && input >= 1 ? [input] : null;
  if (Array.isArray(input)) {
    const list = [...new Set(input)];
    return list.length > 0 && list.every((p) => Number.isInteger(p) && p >= 1) ? list : null;
  }
  const out: number[] = [];
  for (const part of (input as string).split(/[,，、;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-–—~]\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) return null;
    for (let p = a; p <= b; p += 1) if (!out.includes(p)) out.push(p);
  }
  return out.length > 0 ? out : null;
}

/**
 * The `read` tool (v33): one reader for every span. Until v33 there were three —
 * a page (or up to eight), a range and a section — each with its own way to
 * resume, its own minimum and its own notes, and a run that had read a page was
 * answered "already returned" when it asked again. Now a read returns each page
 * it was asked for as data, a `next` to continue from, and where the run's
 * budget stands. What to read, and whether to read it again, is the model's call.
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
        .union([z.number().int().min(1), z.string().min(1), z.array(z.number().int().min(1)).min(1)])
        .optional()
        .describe('Sheet numbers, as the tools number them: 12, "12-15" or "3, 7, 12-15"'),
      label: z.string().min(1).optional().describe('A page as printed on it, e.g. "xiv"'),
      section: z
        .string()
        .min(1)
        .optional()
        .describe("A heading from outline; with pages, the one at that page when several share the title"),
      offset: z.number().int().min(0).optional().describe("Characters to skip on the first page (from `next`)"),
      maxChars: z
        .number()
        .int()
        .min(1_000)
        .max(60_000)
        .optional()
        .describe(`Most characters to return (default ${DEFAULT_READ_CHARS})`),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      ({ pages, label, section }): { message: string; key: string; params?: Record<string, string | number> } =>
        section
          ? { message: `Reading section “${section}”…`, key: "agent.activityReadSection", params: { title: section } }
          : typeof pages === "number" || (typeof pages === "string" && /^\d+$/.test(pages.trim()))
            ? { message: `Reading page ${pages}…`, key: "agent.activityReadPage", params: { page: String(pages).trim() } }
            : label
              ? { message: `Reading page ${label}…`, key: "agent.activityReadPage", params: { page: label } }
              : { message: "Reading pages…", key: "agent.activityReadRange" },
      "read",
      () => budget.gen,
      async ({ pages, label, section, offset = 0, maxChars = DEFAULT_READ_CHARS }, options, runGen) => {
        const path = R.activeDocPath(options);
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);

        let wanted: number[];
        let sectionTitle: string | undefined;
        if (section) {
          const outline = R.resolveOutline(doc);
          // "Exercises" in every chapter: `pages` names which one (31.5).
          const near = pages === undefined ? null : parsePages(pages)?.[0] ?? null;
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
          const parsed = parsePages(pages);
          if (!parsed) throw new Error(`"${pages}" is not a page list; write 12, "12-15" or "3, 7, 12-15".`);
          // In page order: `next` names the pages left as ranges, and its offset belongs to the
          // first of them, so the order read must be the order continued (Codex on #211).
          wanted = [...parsed].sort((a, b) => a - b);
        } else {
          throw new Error("Say what to read: pages, label or section.");
        }

        const total = doc.totalPages;
        const outOfRange = total > 0 ? wanted.filter((p) => p > total) : [];
        if (outOfRange.length > 0) wanted = wanted.filter((p) => p <= total);
        if (wanted.length === 0) throw new Error(`"${doc.name}" has ${total} page(s).`);
        R.assertPageInBounds(doc, wanted[0]!);

        const out: ReadPage[] = [];
        const carried: number[] = [];
        let chars = 0;
        let next: { pages: string; offset?: number } | undefined;

        for (let i = 0; i < wanted.length; i += 1) {
          const page = wanted[i]!;
          const rest = (from: number, at = 0) => ({
            pages: R.compressPageRanges(wanted.slice(from)),
            ...(at > 0 ? { offset: at } : {}),
          });
          if (budget.used >= budget.max || chars >= maxChars) {
            next = rest(i);
            break;
          }
          const printedAs = R.printedLabel(doc, page) ?? undefined;
          const read = await R.readPageText(path, page, budget, runGen);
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
          const room = Math.min(maxChars - chars, R.affordableChars(remaining, budget));
          if (room <= 0) {
            next = rest(i, start);
            break;
          }
          const slice = remaining.slice(0, room);
          const complete = slice.length === remaining.length;
          chars += slice.length;
          chargeBudget(runGen, R.estimateTokens(slice));
          carried.push(page);
          out.push({
            page,
            ...(printedAs ? { printedAs } : {}),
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

        return {
          ...(sectionTitle ? { section: sectionTitle } : {}),
          pages: out,
          ...(next ? { next } : {}),
          ...(outOfRange.length > 0 ? { outOfRange: R.compressPageRanges(outOfRange), totalPages: total } : {}),
          budget: R.budgetState(budget),
          ...R.chargedAttachments(doc, path, carried, runGen, chargeBudget),
        };
      },
    ),
  });
}
