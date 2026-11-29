/**
 * Whether a citation in an answer is on the page it names.
 *
 * The same check the record has run on findings since 10.0 — `locateQuote`
 * against the page's own text runs, fetched once per page through `pageRuns` —
 * now run on every citation in every answer. Local, deterministic, and no
 * model call: the page either carries the words or it does not.
 *
 * THE STATES, AND THE ONE THAT MUST NEVER BE WRONG. `unlocated` tells a reader
 * that the assistant quoted words its page does not have. 12.0 found that
 * sentence being said about every scanned page, because a page with no text
 * layer was searched as an empty list. So it is said only when every named
 * page was read, had text, and lacked the words; a page that could not be
 * read makes the citation `unreadable` instead — unchecked, not doubted.
 *
 * Results are cached per document and page and quote, and cleared with the
 * page runs when the document changes, so a synchronous reader — the note
 * built at send time that tells the model which of its citations failed — can
 * read what the chips already worked out without waiting on IPC.
 */
import { pageRuns } from "./finding-anchors";
import { ocrEnabled } from "./ocr/ocr-service";
import { onOcrTextReplaced } from "./ocr/ocr-events";
import { locateQuoteAll } from "./quote-locate";
import {
  citationKey,
  extractCitations,
  type Citation,
} from "./citations";
import type { PdfRect } from "./types";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { MAX_PAGE_TEXT, pageText, passageAround } from "./passage";
import { elisionDoubts, polarityMismatch } from "./polarity-check";
import { unstatedQuantities } from "./quantities";
import { activeText, locateAcrossOnPages, locateOnPage, struckOutMismatch } from "./strikethrough-check";

/**
 * A located check, read against the sentence it supports: `mismatch` when the
 * sentence states a number the passage around the quote does not (15.0), flips
 * an explicit polarity / comparator / deadline / party pole (26.0), or cites
 * struck-out text as active without disclosing deletion (28.0).
 * When a short quote appears more than once on the cited page, disambiguates
 * across all candidate passages on that page before flagging a mismatch.
 * When multiple citations co-sign the exact same claim span, verified (`located`)
 * sibling quotes/passages pool exclusively for numeric coverage (30.0), struck-out
 * text excepted (30.1).
 */
export function withClaim(
  check: CitationCheck | null,
  claim: string,
  quote?: string | null,
  path?: string,
  siblings?: ReadonlyArray<Pick<Citation, "pages" | "quote">>,
  lookup: typeof cachedCitationCheck = cachedCitationCheck,
): CitationCheck | null {
  if (!check || check.status !== "located" || !claim) return check;
  const docPath = path ?? check.path;
  const candidates =
    check.candidates && check.candidates.length > 0
      ? check.candidates
      : [{ rects: check.rects ?? [], passage: check.passage ?? "", skipped: check.skipped }];

  let siblingNumericContext = "";
  if (docPath && siblings && siblings.length > 0) {
    const parts: string[] = [];
    for (const sib of siblings) {
      if (!sib.quote) continue;
      const sibCheck = lookup(docPath, sib);
      if (
        sibCheck?.status === "located" &&
        struckOutMismatch(docPath, sibCheck.page, sibCheck.rects, sib.quote, claim).length === 0
      ) {
        parts.push(activeText(docPath, sibCheck.page, sibCheck.passage ?? "", claim), sib.quote);
      }
    }
    if (parts.length > 0) siblingNumericContext = `\n${parts.join("\n")}`;
  }

  let firstReasons: string[] | null = null;
  for (const cand of candidates) {
    // What this occurrence's ellipses skipped, read against the sentence (v31 R-04, v31.1).
    const skipped = elisionDoubts(claim, cand.skipped);
    const context = `${activeText(docPath, check.page, cand.passage, claim)}\n${quote ?? ""}`;
    const unstated = unstatedQuantities(claim, `${context}${siblingNumericContext}`).map(
      (q) => q.text,
    );
    const flipped = polarityMismatch(claim, context);
    const struck = [
      ...struckOutMismatch(docPath, check.page, cand.rects, quote, claim),
      ...(check.secondPage
        ? struckOutMismatch(docPath, check.secondPage.page, check.secondPage.rects, quote, claim)
        : []),
    ];
    const reasons = [...unstated, ...flipped, ...struck, ...skipped];
    if (reasons.length === 0) {
      return cand.passage === check.passage && cand.rects === check.rects
        ? check
        : { ...check, rects: cand.rects, passage: cand.passage, skipped: cand.skipped };
    }
    if (firstReasons === null) firstReasons = reasons;
  }
  if (check.doubtful) {
    return { ...check, status: "unconfirmed", ...(check.page && check.passage ? { pageText: { page: check.page, text: check.passage } } : {}) };
  }
  return { ...check, status: "mismatch", unstated: firstReasons ?? [] };
}

export type CitationStatus =
  /** The quoted words are on a page the citation names. */
  | "located"
  /** Every named page has text, and none of them has these words. */
  | "unlocated"
  /**
   * The quoted words are on the page, but a number in the sentence they
   * support is not in the passage they were found in (15.0). Found and
   * doubted at once: the reader is told which number.
   */
  | "mismatch"
  /** A named page has no text layer, or could not be read. Unchecked, not doubted. */
  | "unreadable"
  /**
   * Not among the words OCR recognised on a named scanned page (14.0). OCR
   * misreads, so this is not `unlocated`: the reader is asked to look, and the
   * model is not told its citation failed.
   */
  | "unconfirmed"
  /** No quote: a page to turn to, not a claim to check. */
  | "unchecked"
  /**
   * A quote too short to mean anything (20.0): under `MIN_QUOTE_CHARS`, four
   * characters occur on almost every page, so both "found" and "not found"
   * would be noise. Its own state, so the reader is told the quote is too
   * short rather than being shown nothing at all.
   */
  | "tooShort"
  /** Names a page the document does not have. */
  | "outOfRange";

export interface CitationCheck {
  status: CitationStatus;
  /** Document path the check was resolved against (for strikethrough lookup). */
  path?: string;
  /** Where the words were found. Only for `located`. */
  page?: number;
  /** One rectangle per text run the quote spans, bottom-left origin. Only for `located`. */
  rects?: PdfRect[];
  /** Continuation rectangles on `page + 1` when a located quote spans a page break (28.0). */
  secondPage?: { page: number; rects: PdfRect[] };
  /** The paragraph the quote was found in, as page text. Only for `located`. */
  passage?: string;
  /** For an elided quote: the page's words each ellipsis stands for (v31 R-04). */
  skipped?: string[];
  /** Additional occurrences of the same quote on `page`, for disambiguating repeated cells/phrases. */
  candidates?: Array<{ rects: PdfRect[]; passage: string; skipped?: string[] }>;
  /** For `mismatch`: the sentence's numbers or polarity poles the passage contradicts, as written. */
  unstated?: string[];
  /**
   * Located in words OCR read poorly (v31 A7): a disagreement with the claim
   * is reported `unconfirmed`, since the disagreeing word may be a misreading.
   */
  doubtful?: boolean;
  /**
   * For `unlocated` and `unconfirmed`: the first named page that has text, as
   * text (22.0). The words were not found, so there is no paragraph; this is
   * what the model is asked about when the reader sends the citation to it.
   * Absent when that page is longer than `MAX_PAGE_TEXT`.
   */
  pageText?: { page: number; text: string };
}

const results = new Map<string, CitationCheck>();
/** Checks that came back `unreadable` because a read failed rather than because the page has no text. */
const transient = new Set<string>();
/** Unreadable because a page had no words while OCR was off (16.0). */
const readWithoutOcr = new Set<string>();
const pending = new Map<string, Promise<CitationCheck>>();

/**
 * Told when a check lands (20.0), so a reader can re-read what it says.
 *
 * The chips each own their own result, but the margin column draws a
 * *sentence's* state — several checks at once — and has no chip to re-render
 * it. The same shape `claim-review.ts` uses for the model's verdicts: a
 * revision the subscribers watch, bumped whenever a result is stored or
 * cleared.
 */
const listeners = new Set<() => void>();
let revision = 0;

export function subscribeChecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function checksRevision(): number {
  return revision;
}

let notifyScheduled = false;

function notifyChecks(immediate = false): void {
  revision += 1;
  if (immediate) {
    notifyScheduled = false;
    for (const listener of [...listeners]) listener();
    return;
  }
  if (notifyScheduled || listeners.size === 0) return;
  notifyScheduled = true;
  queueMicrotask(() => {
    notifyScheduled = false;
    for (const listener of [...listeners]) listener();
  });
}

function key(path: string, c: Pick<Citation, "pages" | "quote">): string {
  return `${path}\n${citationKey(c)}`;
}

/**
 * Bumped when checks are forgotten, not when one lands: a chip holding a check
 * of its own runs it again then (22.0), and only then.
 */
let epoch = 0;

export function checksEpoch(): number {
  return epoch;
}

// Checks of words OCR has since replaced (22.0); the anchors clear their runs.
onOcrTextReplaced((path) => clearCitationChecks(path));

/** Forget every check. Called with `clearFindingAnchors`, when the open document changes. */
export function clearCitationChecks(path?: string): void {
  epoch += 1;
  if (path === undefined) {
    results.clear();
    pending.clear();
    transient.clear();
    readWithoutOcr.clear();
    notifyChecks(true);
    return;
  }
  const prefix = `${path}\n`;
  for (const k of [...results.keys()]) if (k.startsWith(prefix)) results.delete(k);
  for (const k of [...transient]) if (k.startsWith(prefix)) transient.delete(k);
  for (const k of [...readWithoutOcr]) if (k.startsWith(prefix)) readWithoutOcr.delete(k);
  for (const k of [...pending.keys()]) if (k.startsWith(prefix)) pending.delete(k);
  notifyChecks(true);
}

/** The check already worked out for this citation, or null if nobody has asked yet. */
export function cachedCitationCheck(
  path: string,
  c: Pick<Citation, "pages" | "quote">,
): CitationCheck | null {
  return results.get(key(path, c)) ?? null;
}

/** Check one citation against the document at `path`, which has `totalPages` pages. */
export function checkCitation(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
): Promise<CitationCheck> {
  const k = key(path, c);
  const done = results.get(k);
  // Unreadable while OCR was off: turning it on is what could make it readable.
  const stale = readWithoutOcr.has(k) && ocrEnabled();
  if (done && !transient.has(k) && !stale) return Promise.resolve(done);
  const inFlight = pending.get(k);
  if (inFlight) return inFlight;
  const job: Promise<CitationCheck> = resolve(path, totalPages, c).then(({ check, failedRead, emptyPage }) => {
    if (pending.get(k) === job) {
      pending.delete(k);
      results.set(k, check);
      // A failed read may succeed next time; asking again re-checks it. So
      // may a page with no words yet while OCR is on — it has not been read,
      // or its reading timed out (16.0, B10).
      if (failedRead || (emptyPage && ocrEnabled())) transient.add(k);
      else transient.delete(k);
      if (emptyPage && !ocrEnabled()) readWithoutOcr.add(k);
      else readWithoutOcr.delete(k);
      // The margin column draws whole sentences, several checks at once, and
      // has no chip to re-render it (20.0).
      notifyChecks();
    }
    return check;
  });
  pending.set(k, job);
  return job;
}

async function resolve(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
): Promise<{ check: CitationCheck; failedRead: boolean; emptyPage?: boolean }> {
  const settled = (check: CitationCheck) => ({ check, failedRead: false });
  if (totalPages > 0 && c.pages.some((p) => p > totalPages)) return settled({ status: "outOfRange" });
  if (!c.quote) return settled({ status: "unchecked" });

  let sawAbsent = false;
  let sawUnreadable = false;
  let sawRecognised = false;
  let failedRead = false;
  let emptyPage = false;
  const readablePages: Array<{ page: number; text: string }> = [];
  let pageTextOverflowed = false;
  for (const page of c.pages) {
    const runs = await pageRuns(path, page);
    if (runs.reason === "failed") {
      sawUnreadable = true;
      failedRead = true;
      continue;
    }
    if (runs.items.length === 0) emptyPage = true;
    else if (!pageTextOverflowed) {
      const text = pageText(runs.items);
      if (text === null) pageTextOverflowed = true;
      else readablePages.push({ page, text });
    }
    // Among the runs as they are, or with the page's struck-out words taken out (v31 R-02).
    const { outcome, items } = locateOnPage(path, page, runs.items, c.quote);
    if (outcome.status === "located") {
      const all = locateQuoteAll(items, c.quote);
      const candidates = all.map((m) => ({ rects: m.rects, passage: passageAround(items, m.rects), skipped: m.skipped }));
      const passage = candidates[0]?.passage ?? passageAround(items, outcome.rects);
      return settled({
        status: "located",
        path,
        page,
        rects: outcome.rects,
        passage,
        ...(candidates.length > 1 ? { candidates } : {}),
        ...(outcome.skipped ? { skipped: outcome.skipped } : {}),
        ...(runs.doubtful ? { doubtful: true } : {}),
      });
    }
    if (outcome.status === "uncheckable") return settled({ status: "tooShort" });
    if (outcome.status === "unreadable") sawUnreadable = true;
    if (outcome.status === "absent") {
      sawAbsent = true;
      if (runs.source === "ocr") sawRecognised = true;
    }
  }
  for (let idx = 0; idx + 1 < c.pages.length; idx += 1) {
    const pA = c.pages[idx]!;
    const pB = c.pages[idx + 1]!;
    if (pB !== pA + 1) continue;
    const runsA = await pageRuns(path, pA);
    const runsB = await pageRuns(path, pB);
    if (runsA.items.length === 0 || runsB.items.length === 0) continue;
    const cross = locateAcrossOnPages(path, pA, runsA.items, runsB.items, c.quote);
    if (cross) {
      const passage = `${passageAround(runsA.items, cross.first.rects)}\n${passageAround(runsB.items, cross.second.rects)}`;
      return settled({
        status: "located",
        path,
        page: pA,
        rects: cross.first.rects,
        secondPage: { page: pB, rects: cross.second.rects },
        passage,
        ...(runsA.doubtful || runsB.doubtful ? { doubtful: true } : {}),
      });
    }
  }
  if (sawUnreadable) return { check: { status: "unreadable" }, failedRead, emptyPage };
  // Join all readable cited pages when under `MAX_PAGE_TEXT` so model review of
  // a multi-page citation (`〔p12-13 "..."〕`) sees page 13 too, falling back to
  // the first readable page when the combined span would exceed `MAX_PAGE_TEXT`.
  let text: { page: number; text: string } | undefined;
  if (!pageTextOverflowed && readablePages.length > 0) {
    if (readablePages.length === 1) {
      text = readablePages[0];
    } else {
      const joined = readablePages.map((p) => `[Page ${p.page}]\n${p.text}`).join("\n\n");
      text =
        joined.length <= MAX_PAGE_TEXT
          ? { page: readablePages[0]!.page, text: joined }
          : readablePages[0];
    }
  } else if (readablePages.length > 0) {
    text = readablePages[0];
  }
  // So is one page whose only words are OCR's reading of it.
  if (sawRecognised) return settled({ status: "unconfirmed", pageText: text });
  return settled(sawAbsent ? { status: "unlocated", pageText: text } : { status: "unchecked" });
}

export interface CitationTally {
  total: number;
  located: number;
  unlocated: number;
  unreadable: number;
  unconfirmed: number;
  mismatch: number;
  unchecked: number;
  tooShort: number;
  outOfRange: number;
  /** Not resolved yet. */
  pending: number;
}

export function emptyTally(): CitationTally {
  return {
    total: 0,
    located: 0,
    unlocated: 0,
    unreadable: 0,
    unconfirmed: 0,
    mismatch: 0,
    unchecked: 0,
    tooShort: 0,
    outOfRange: 0,
    pending: 0,
  };
}

/**
 * A citation in an answer, read against the sentence it supports: its cached
 * check through `withClaim`, with the sentence and co-citations cut as the
 * chips cut them. Null while the check has not come back.
 *
 * v31 R-19: the model's review is keyed by the passage it read, and that
 * passage is the one `withClaim` picked — for a quote found twice on a page,
 * the occurrence that agrees with the sentence. Reading the raw check instead
 * asked about, and looked up, the first occurrence: a review of the wrong
 * paragraph could turn a green chip red. `reviewBasis(readCitation(…))` is the
 * one basis every caller sends and looks up.
 */
export function readCitation(
  path: string,
  markdown: string,
  c: Citation,
): CitationCheck | null {
  return withClaim(
    cachedCitationCheck(path, c),
    claimBefore(markdown, c.index),
    c.quote,
    path,
    coCitationsBefore(markdown, c.index),
  );
}

/** Count one answer's citations by what is known about them right now. */
export function tallyCitations(path: string, markdown: string): CitationTally {
  const tally = emptyTally();
  const seen = new Set<string>();
  for (const c of extractCitations(markdown)) {
    // v31 R-20: one per citation *and sentence*. Keyed by the citation alone,
    // a quote cited for two sentences was counted under the first, and a
    // second sentence it does not support never reached the tally.
    const k = `${citationKey(c)}\n${claimBefore(markdown, c.index)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    tally.total += 1;
    const check = readCitation(path, markdown, c);
    if (!check) tally.pending += 1;
    else tally[check.status] += 1;
  }
  return tally;
}

/** Check every citation in an answer; resolves when all are known. */
export async function checkAnswer(path: string, totalPages: number, markdown: string): Promise<CitationTally> {
  await Promise.all(
    extractCitations(markdown).map((c) => checkCitation(path, totalPages, c).catch(() => null)),
  );
  return tallyCitations(path, markdown);
}
