/**
 * What `finding-anchors.ts` has already resolved: page runs and placements,
 * kept per open document.
 *
 * Split out (42.x) for the same reason as `citation-check-store.ts`: the app
 * shell clears these when the document changes, and the record note reads a
 * placement synchronously at send time, and neither should cost the cold boot
 * the locator that fills them (`finding-anchors.ts` → `quote-locate.ts`,
 * `struck-runs.ts`, `passage.ts`, `citation-check.ts`). Nothing here may import
 * that locator statically; `loadPageRuns` and `loadPrewarmPlacements` reach it
 * through `import()`, for callers on the boot path that only ever await it.
 *
 * The cache is keyed on path and page and cleared when the document does, so a
 * document reopened after an edit resolves against the file that is actually
 * open. The most recent placement of each finding is also kept, by id, so a
 * synchronous caller — the record note built at send time — can read what the
 * panel already worked out without an IPC call of its own.
 */
import { onOcrTextReplaced } from "./ocr/ocr-events";
import type { PdfRect, QuoteRect, TextItemRect } from "./types";

export interface FindingAnchor {
  /** The page the quote was found on — always one of the finding's own pages. */
  page: number;
  /** One rectangle per text run the quote spans. */
  rects: QuoteRect[];
  /** All of them as one, for placing a margin note beside the passage. */
  bounds: PdfRect;
  /** Continuation rectangles on `page + 1` when the evidence spans a page break (28.0). */
  secondPage?: { page: number; rects: QuoteRect[] };
}

export type FindingPlacement =
  /** The evidence was found, on the page it was attributed to. */
  | { status: "located"; anchor: FindingAnchor }
  /**
   * The evidence was found, but the claim states a number the passage around
   * it does not (15.0). Placeable — the words are there — and doubted.
   */
  /** `wordingOnly`: read from words alone; the passage it was read against, for the model to confirm (57.0). */
  | { status: "mismatch"; anchor: FindingAnchor; unstated: string[]; passage?: string; wordingOnly?: boolean }
  /** Every cited page has text, and the wording is on none of them. */
  | { status: "absent" }
  /**
   * Not in the words OCR recognised on a scanned page (14.0). Recognition can
   * misread, so this is not "absent": the reader is told to look, not that
   * the evidence is wrong.
   */
  | { status: "unconfirmed" }
  /** No evidence to check, or too little of it to mean anything. */
  | { status: "uncheckable" }
  /** No cited page could be read: no text layer, or the runs failed to load. */
  | { status: "unreadable" };

/** A page's runs, and why they might be empty. */
export interface PageRuns {
  items: TextItemRect[];
  /** `ok` may still carry an empty list: a page with no text layer. */
  reason: "ok" | "failed";
  /**
   * `ocr` when the runs are words local OCR recognised on a scan, not the
   * page's own text layer. A quote absent from them may be a misreading.
   */
  source?: "text" | "ocr";
  /** OCR read the page poorly: a disagreement with the claim may be a misread word (v31 A7). */
  doubtful?: boolean;
}

/** Page runs in flight or fetched, by `anchorKey(path, page)`. Filled by `pageRuns`. */
export const itemCache = new Map<string, Promise<PageRuns>>();
const placementCache = new Map<string, { placement: FindingPlacement; judged: readonly unknown[] }>();
const placementListeners = new Set<() => void>();
let placementRev = 0;

/** How long placements are gathered for before the panel is told: one at a time, 500 had it work out 500 entries 500 times (61.0). */
const GATHER_MS = 100;
let gathering: ReturnType<typeof setTimeout> | undefined;

function emitPlacementChange(): void {
  clearTimeout(gathering);
  gathering = undefined;
  placementRev += 1;
  for (const fn of placementListeners) fn();
}

/** Subscribe to finding placement cache updates (for `useSyncExternalStore`). */
export function subscribePlacements(listener: () => void): () => void {
  placementListeners.add(listener);
  return () => {
    placementListeners.delete(listener);
  };
}

/** Monotonic revision bumped whenever a finding placement resolves or clears. */
export function placementsRevision(): number {
  return placementRev;
}

export function anchorKey(path: string, page: number | string): string {
  return `${path} ${page}`;
}

/** Record the placement `placeFinding` resolved, with what it was judged on, and tell the subscribers. */
export function storePlacement(path: string, findingId: string, placement: FindingPlacement, judged: readonly unknown[]): void {
  placementCache.set(anchorKey(path, findingId), { placement, judged });
  gathering ??= setTimeout(emitPlacementChange, GATHER_MS);
}

/** The last placement with what it was judged on, for `placeFinding` to say whether it still holds. */
export function judgedPlacement(path: string, findingId: string) {
  return placementCache.get(anchorKey(path, findingId));
}

/** Drop cached runs and placements. Called when the open document changes. */
export function clearFindingAnchors(path?: string): void {
  if (path === undefined) {
    itemCache.clear();
    if (placementCache.size > 0) {
      placementCache.clear();
      emitPlacementChange();
    }
    return;
  }
  const prefix = `${path} `;
  for (const k of [...itemCache.keys()]) if (k.startsWith(prefix)) itemCache.delete(k);
  let removed = false;
  for (const k of [...placementCache.keys()]) {
    if (k.startsWith(prefix)) {
      placementCache.delete(k);
      removed = true;
    }
  }
  if (removed) emitPlacementChange();
}

// Runs and placements built from words OCR has since replaced (22.0).
onOcrTextReplaced((path) => clearFindingAnchors(path));

/**
 * The last placement resolved for this finding, if any surface has asked.
 *
 * Synchronous on purpose: the record note is assembled inside `prepareCall`,
 * which cannot wait on IPC. `null` means "not looked yet", and the caller
 * treats that as unverified rather than as anything stronger.
 */
export function cachedPlacement(path: string, findingId: string, asOf?: unknown): FindingPlacement | null {
  void asOf; // `placementsRevision()` as a memoized caller read it (`getFindings`)
  return placementCache.get(anchorKey(path, findingId))?.placement ?? null;
}

/** `pageRuns`, loading the locator on first use. For modules the app shell imports. */
export async function loadPageRuns(path: string, page: number): Promise<PageRuns> {
  const { pageRuns } = await import("./finding-anchors");
  return pageRuns(path, page);
}

/** `prewarmPlacements`, loading the locator on first use. Best-effort, like it. */
export async function loadPrewarmPlacements(
  path: string,
  findings: Parameters<typeof import("./finding-anchors").prewarmPlacements>[1],
): Promise<void> {
  if (findings.length === 0) return;
  const { prewarmPlacements } = await import("./finding-anchors");
  return prewarmPlacements(path, findings);
}
