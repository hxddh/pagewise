/**
 * The citation checks already worked out, and who to tell when one lands.
 *
 * Split out of `citation-check.ts` (42.x) so that what the app shell needs at
 * boot — forget the checks when the document changes, read a cached result,
 * subscribe to new ones — costs a few hundred bytes instead of the whole
 * verification engine. That engine (`citation-check.ts` with `quantities.ts`,
 * `struck-runs.ts`, `passage.ts` and `answer-tables.ts`) only runs once an
 * answer cites something, so it loads with the chat, not with the window.
 * Nothing here may import it back: `scripts/check-bundle.mjs` measures the
 * cold-boot closure, and one static import from this file would put the
 * engine back in it.
 *
 * Results are cached per document and page and quote, and cleared with the
 * page runs when the document changes, so a synchronous reader — the note
 * built at send time that tells the model which of its citations failed — can
 * read what the chips already worked out without waiting on IPC.
 */
import { citationKey, type Citation } from "./citations";
import { onOcrTextReplaced } from "./ocr/ocr-events";
import type { TableSlice } from "./passage";
import type { QuoteRect } from "./types";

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
  /** Document path the check was resolved against (for struck-out words on its page). */
  path?: string;
  /** Where the words were found. Only for `located`. */
  page?: number;
  /** One rectangle per text run the quote spans, bottom-left origin. Only for `located`. */
  rects?: QuoteRect[];
  /** Continuation rectangles on `page + 1` when a located quote spans a page break (28.0). */
  secondPage?: { page: number; rects: QuoteRect[] };
  /** The paragraph the quote was found in, as page text. Only for `located`. */
  passage?: string;
  /** Original words skipped by ellipses (`…`) in an elided quote (41.0). */
  skipped?: string[];
  /** Column-aligned table header + cell slice when the quote lands in a table row (42.0). */
  tableSlice?: TableSlice;
  /** True when the quote matched only in struck-out / deleted redline runs (42.0). */
  struckOnly?: boolean;
  /** Struck-out spans the quote's own characters cover, on a quote found with them in (v43). */
  struckWords?: string[];
  /** Additional occurrences of the same quote on `page`, for disambiguating repeated cells/phrases. */
  candidates?: Array<{ rects: QuoteRect[]; passage: string; skipped?: string[]; tableSlice?: TableSlice }>;
  /** For `mismatch`: the sentence's numbers/conditions the passage does not support, as written. */
  unstated?: string[];
  /** For `mismatch`: read from words alone, and no model has confirmed it (57.0): for the reader to look at, never corrected. */
  wordingOnly?: boolean;
  /** For `located`: figures the passage does not state but one step could yield (v48). Said in the details, never flagged. */
  unsettled?: string[];
  /**
   * Located in words OCR read poorly (v31 A7): a disagreement with the claim
   * is reported `unconfirmed`, since the disagreeing word may be a misreading.
   */
  doubtful?: boolean;
}

/** Finished checks, by `checkKey`. Written only by `citation-check.ts`. */
export const results = new Map<string, CitationCheck>();
/** Checks that came back `unreadable` because a read failed rather than because the page has no text. */
export const transient = new Set<string>();
/** Unreadable because a page had no words while OCR was off (16.0). */
export const readWithoutOcr = new Set<string>();
export const pending = new Map<string, Promise<CitationCheck>>();

/**
 * Told when a check lands (20.0), so a reader can re-read what it says.
 *
 * The chips each own their own result, but the margin column draws a
 * *sentence's* state — several checks at once — and has no chip to re-render
 * it: a revision the subscribers watch, bumped whenever a result is stored or
 * cleared. `src/hooks/useCitationChecks.ts` fans it out by key, so a reader is
 * re-rendered only by its own citations' checks.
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

export function notifyChecks(immediate = false): void {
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

export function checkKey(path: string, c: Pick<Citation, "pages" | "quote">): string {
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
  return results.get(checkKey(path, c)) ?? null;
}
