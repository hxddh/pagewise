/**
 * Findings, placed on the page.
 *
 * `locateQuote` does the finding; this decides where the work happens and who
 * pays for it. Two surfaces need the same answer — the layer that draws a
 * finding on the page, and the record panel that says whether its evidence
 * checks out — and if each resolved its own, they would fetch the same page's
 * runs twice and could disagree about the same claim. `chargedAttachments` is
 * the same lesson: assembly lives in one place so two readers cannot each grow
 * their own idea of what a page holds.
 *
 * RESOLVED, NEVER STORED. A located rectangle is not written back into the
 * finding. A stored rectangle goes stale silently: the file changes, the quote
 * is now on a different page or gone, and a persisted anchor keeps pointing
 * confidently at whatever now occupies those coordinates. Re-deriving it costs
 * one already-cached IPC call per page and is correct by construction.
 *
 * FOUR OUTCOMES, NOT THREE, since 12.0. Until then a page whose runs could not
 * be read — a scan with no text layer, or an IPC failure — was folded into an
 * empty list, and an empty list made every quote "absent". The record panel
 * then said *this wording is not on the page it cites* about a citation the
 * app had never been able to check. That is the one sentence in the product
 * that must never be wrong, and it was wrong for every scanned page.
 * `unreadable` is the honest fourth answer: nothing was confirmed, nothing was
 * doubted, and the reader can still turn to the page and look.
 *
 * The cache is keyed on path and page and cleared when the document does, so a
 * document reopened after an edit resolves against the file that is actually
 * open. The most recent placement of each finding is also kept, by id, so a
 * synchronous caller — the record note built at send time — can read what the
 * panel already worked out without an IPC call of its own.
 */
import { pageTextItems } from "./pdf";
import { ocrEnabled, ocrPage } from "./ocr/ocr-service";
import {
  anchorKey,
  itemCache,
  judgedPlacement,
  storePlacement,
  type FindingAnchor,
  type FindingPlacement,
  type PageRuns,
} from "./finding-anchor-cache";
import { figureRuns } from "./ocr/figure-text";
import { OCR_TRUSTED_CONFIDENCE } from "./ocr/ocr-result";
import { docCache } from "./doc-cache";
import { ocrStandsInForTextLayer } from "./doc-text";
import { MIN_INDEX_CHARS } from "./page-text-merge";
import { locateQuoteAll, unionRect } from "./quote-locate";
import { passageAround, tableSliceAround } from "./passage";
import { claimReasons, type ClaimReasons } from "./citation-check";
import { locateAcrossOnPagesWithItems, locateOnPage } from "./struck-runs";
import type { Finding } from "./finding-store";
import type { TextItemRect } from "./types";

// The caches (and the types they hold) live in `finding-anchor-cache.ts`, so
// the app shell can clear and read them without loading the locator.
export {
  cachedPlacement,
  clearFindingAnchors,
  placementsRevision,
  subscribePlacements,
  type FindingAnchor,
  type FindingPlacement,
  type PageRuns,
} from "./finding-anchor-cache";

/**
 * A scanned page's recognised words, when there is no text layer. Only a PDF
 * page has somewhere to put them — an image document's OCR is text only.
 */
async function recognisedRuns(path: string, page: number): Promise<PageRuns | null> {
  const doc = docCache.get(path);
  if (!ocrEnabled() || (doc?.kind !== "pdf" && doc?.kind !== "image")) return null;
  const entry = Array.isArray(doc.pages) ? doc.pages[page - 1] : undefined;
  if (entry?.source === "native" && entry.text.trim().length >= MIN_INDEX_CHARS) {
    return null;
  }
  const read = await ocrPage(path, page);
  if (!read || read.items.length === 0) return null;
  return { items: read.items, reason: "ok", source: "ocr", ...(read.confidence < OCR_TRUSTED_CONFIDENCE ? { doubtful: true } : {}) };
}

/** A page's text runs, fetched once per open document. */
export function pageRuns(path: string, page: number): Promise<PageRuns> {
  const cacheKey = anchorKey(path, page);
  const hit = itemCache.get(cacheKey);
  if (hit) return hit;
  // A standalone image has no text layer to ask for, only what OCR reads (v31.1).
  const textItems = docCache.get(path)?.kind === "image" ? Promise.resolve([]) : pageTextItems(path, page);
  const pending = textItems.then(
    async (items): Promise<PageRuns> => {
      // Words read inside the page's figures are the page's too (v31 A4).
      if (items.length > 0) {
        // A scan whose only layer is a stamp: its index is what OCR read, so
        // the citation is judged against those words, not the stamp.
        const stub = ocrStandsInForTextLayer(path, page) ? await recognisedRuns(path, page) : null;
        if (stub) return stub;
        return { items: [...items, ...figureRuns(path, page)], reason: "ok", source: "text" };
      }
      // No text layer: a scan. Its recognised words stand in, so a citation
      // on it can be checked and highlighted (14.0).
      const recognised = await recognisedRuns(path, page);
      if (recognised) return recognised;
      // Never cached as empty: the page may be read later — once OCR gets to
      // it, or once the reader turns OCR on (16.0, B10).
      itemCache.delete(cacheKey);
      return { items, reason: "ok", source: "text" };
    },
    () => {
      // Dropped from the cache so a transient failure is not permanent — and
      // reported as a failure, not as an empty page. See the file comment.
      itemCache.delete(cacheKey);
      return { items: [] as TextItemRect[], reason: "failed" as const };
    },
  );
  itemCache.set(cacheKey, pending);
  return pending;
}

/**
 * Place one finding.
 *
 * Only the pages the finding itself cites are searched, in the order it listed
 * them. Widening the search to the whole document would convert the single most
 * useful failure — a claim attributed to the wrong page — into a confident
 * highlight somewhere else.
 *
 * "absent" needs every cited page to have been searched and come back with
 * text and no match; "uncheckable" wins over both when there was nothing to
 * look for; "unreadable" is what is left when no page could be searched at
 * all. A quote that is absent from one readable page and unreadable on another
 * is reported as unreadable: one page that could not be checked is enough to
 * withhold the accusation.
 */
export async function placeFinding(path: string, finding: Finding): Promise<FindingPlacement> {
  const kept = judgedPlacement(path, finding.id);
  if (kept && (await stillHolds(path, finding, kept.judged))) return kept.placement;
  const judged: unknown[] = wordingOf(finding);
  const placement = await resolvePlacement(path, finding, judged);
  storePlacement(path, finding.id, placement, judged);
  return placement;
}

/** What a placement was worked out from: the finding's words, then for each page read, its runs and the text that says what is struck. */
const wordingOf = (f: Finding): unknown[] => [f.claim, f.evidence, f.value, f.pages.join()];
const pageAsRead = (path: string, page: number, runs: PageRuns): unknown[] => {
  const doc = docCache.get(path);
  return [page, runs, doc?.pages?.find((p) => p.page === page)?.text, doc?.annotations];
};

/**
 * Whether all of that is still so (60.0). Opening a record of 500 findings worked every placement
 * out again, in one task of over a second. The runs are compared by identity: a page read again —
 * by OCR, after a reload, or because it gave no words — has new ones, and its findings are judged anew.
 */
async function stillHolds(path: string, finding: Finding, judged: readonly unknown[]): Promise<boolean> {
  const now = wordingOf(finding);
  if (now.some((v, i) => v !== judged[i])) return false;
  for (let i = now.length; i < judged.length; i += 4) {
    const page = judged[i] as number;
    if (pageAsRead(path, page, await pageRuns(path, page)).some((v, k) => v !== judged[i + k])) return false;
  }
  return true;
}

/** How long findings are judged for before the window gets its turn. */
const SLICE_MS = 12;
let sliceStart = 0;
let turn: Promise<void> = Promise.resolve();

/** One finding after another, and a pause once a slice is used up: with the runs in memory nothing else would break them up (60.0). */
function myTurn(): Promise<void> {
  turn = turn.then(async () => {
    if (performance.now() - sliceStart < SLICE_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    sliceStart = performance.now();
  });
  return turn;
}

/** The placement of a claim its passage disagrees with, or null when nothing was found against it. */
function mismatchOf(anchor: FindingAnchor, passage: string, { hard, wording }: ClaimReasons): FindingPlacement | null {
  if (hard.length + wording.length === 0) return null;
  return { status: "mismatch", anchor, passage, unstated: [...new Set([...hard, ...wording])], ...(hard.length === 0 ? { wordingOnly: true } : {}) };
}

/**
 * Where a finding would be placed, without caching it (v44): the record gate
 * checks a draft that may never be written, and storing it left a
 * `draft-…` entry per call and woke every placement subscriber.
 */
export async function resolvePlacement(path: string, finding: Finding, judged: unknown[] = []): Promise<FindingPlacement> {
  const quote = finding.evidence.trim();
  if (!quote) return { status: "uncheckable" };

  let sawAbsent = false;
  let sawUnreadable = false;
  let sawRecognised = false;
  for (const page of finding.pages) {
    const runs = await pageRuns(path, page);
    await myTurn();
    judged.push(...pageAsRead(path, page, runs));
    // Among active (unstruck) runs first on revised pages, falling back to raw runs flagged `struckOnly` (42.0).
    const { outcome, items, matched, struckOnly, struckWords } = locateOnPage(path, page, runs.items, quote);
    if (outcome.status === "located") {
      // Occurrences among the runs the quote was found in (raw ones when only
      // the struck wording has it, v43), passages from the live ones.
      const all = locateQuoteAll(matched, quote);
      const candidates = all.length > 0 ? all : [outcome];
      let firstMismatch: FindingPlacement | null = null;
      for (const cand of candidates) {
        const bounds = unionRect(cand.rects);
        if (!bounds) continue;
        const anchor: FindingAnchor = { page, rects: cand.rects, bounds };
        const passage = passageAround(items, cand.rects);
        const tableSlice = tableSliceAround(items, cand.rects);
        const reasons = claimReasons(finding.claim, passage, quote, {
          skipped: cand.skipped,
          tableSlice,
          struckOnly,
          struckWords,
          value: finding.value,
        });
        const mismatch = mismatchOf(anchor, passage, reasons);
        if (!mismatch) return { status: "located", anchor };
        firstMismatch ??= mismatch;
      }
      // A number that disagrees on a page OCR read poorly may be misread: look, not wrong.
      if (firstMismatch && runs.doubtful) {
        sawRecognised = true;
        continue;
      }
      if (firstMismatch) return firstMismatch;
    }
    if (outcome.status === "uncheckable") return { status: "uncheckable" };
    if (outcome.status === "absent") {
      sawAbsent = true;
      if (runs.source === "ocr") sawRecognised = true;
    }
    if (outcome.status === "unreadable") sawUnreadable = true;
  }
  for (let idx = 0; idx + 1 < finding.pages.length; idx += 1) {
    const pA = finding.pages[idx]!;
    const pB = finding.pages[idx + 1]!;
    if (pB !== pA + 1) continue;
    const runsA = await pageRuns(path, pA);
    const runsB = await pageRuns(path, pB);
    if (runsA.items.length === 0 || runsB.items.length === 0) continue;
    const cross = locateAcrossOnPagesWithItems(path, pA, runsA.items, runsB.items, quote);
    if (cross) {
      const bounds = unionRect(cross.located.first.rects);
      if (bounds) {
        const anchor: FindingAnchor = {
          page: pA,
          rects: cross.located.first.rects,
          bounds,
          secondPage: { page: pB, rects: cross.located.second.rects },
        };
        const passage = `${passageAround(cross.itemsA, cross.located.first.rects)}\n${passageAround(cross.itemsB, cross.located.second.rects)}`;
        const reasons = claimReasons(finding.claim, passage, quote, {
          struckOnly: cross.struckOnly,
          struckWords: cross.struckWords,
          value: finding.value,
        });
        // Either page read poorly: the disagreement may be a misreading (v31 A7).
        const mismatch = mismatchOf(anchor, passage, reasons);
        if (mismatch && (runsA.doubtful || runsB.doubtful)) return { status: "unconfirmed" };
        return mismatch ?? { status: "located", anchor };
      }
    }
  }
  if (sawUnreadable) return { status: "unreadable" };
  // One page searched only through recognised words is enough to withhold
  // the accusation, as one unreadable page is.
  if (sawRecognised) return { status: "unconfirmed" };
  return sawAbsent ? { status: "absent" } : { status: "uncheckable" };
}

/**
 * Resolve every active finding of a document once, so the record note has
 * placements to read on the first question after opening. Best-effort and
 * unawaited by its caller: a placement that has not come back yet is simply
 * unverified for that one turn.
 */
const PREWARM_CONCURRENCY = 6;

export async function prewarmPlacements(path: string, findings: readonly Finding[]): Promise<void> {
  if (findings.length === 0) return;
  let next = 0;
  const worker = async () => {
    while (next < findings.length) {
      const f = findings[next++]!;
      await placeFinding(path, f).catch(() => undefined);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PREWARM_CONCURRENCY, findings.length) }, worker),
  );
}
