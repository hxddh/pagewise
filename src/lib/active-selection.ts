import type { PdfRect } from "./types";

export interface ActiveReaderSelection {
  path: string;
  page: number;
  text: string;
  kind: "text" | "region";
  /** Top-left `Frame::View` coordinates in PDF points (as `clientRectToPageRect` produces). */
  pdfRect?: PdfRect;
  /** True when the user clicked "Ask about this" to seed the composer draft. */
  pinnedForDraft?: boolean;
}

/** As much of a passage as `quote-cut.ts` lets go with a question. */
const MAX_TEXT = 4_000;

let currentSelection: ActiveReaderSelection | null = null;
let pinnedDraftSelection: ActiveReaderSelection | null = null;
let activeRunSelection: ActiveReaderSelection | null = null;

export function setActiveReaderSelection(sel: ActiveReaderSelection | null): void {
  if (!sel || (!sel.text.trim() && sel.kind !== "region")) {
    currentSelection = null;
    return;
  }
  // A passage quoted in the draft stays that question's (55.0), whatever is selected since: words to look up, or to copy.
  if (pinnedDraftSelection?.path === sel.path && pinnedDraftSelection.kind === "region") {
    pinnedDraftSelection = null;
  }
  currentSelection = {
    ...sel,
    text: sel.text.trim().slice(0, MAX_TEXT),
  };
}

/** A one-shot snapshot of the selection "Ask about this" seeded the draft with: taken by its question (30.0). */
export function pinActiveReaderSelectionForDraft(sel: ActiveReaderSelection): void {
  if (!sel.text.trim() && sel.kind !== "region") return;
  pinnedDraftSelection = {
    ...sel,
    text: sel.text.trim().slice(0, MAX_TEXT),
    pinnedForDraft: true,
  };
}

/** The draft after "Ask about this" seeds `seed`: an earlier seed still unsent is replaced in place (v31.1). */
export function seedDraft(draft: string, previousSeed: string | null, seed: string): string {
  if (previousSeed && draft.includes(previousSeed)) return draft.replace(previousSeed, () => seed);
  return draft.trim() ? `${draft.trim()} ${seed} ` : `${seed} `;
}

export function consumePinnedDraftSelection(path: string | null): ActiveReaderSelection | null {
  if (!path || !pinnedDraftSelection || pinnedDraftSelection.path !== path) return null;
  const taken = pinnedDraftSelection;
  pinnedDraftSelection = null;
  return taken;
}

/** Live selection currently visible on screen (never returns an unconsumed draft pin). */
export function getActiveReaderSelection(path: string | null): ActiveReaderSelection | null {
  if (!path) return null;
  if (currentSelection && currentSelection.path === path) return currentSelection;
  return null;
}

/** Live selection or the run-scoped selection captured for the active question (`look`). */
export function getRunOrActiveReaderSelection(path: string | null): ActiveReaderSelection | null {
  if (!path) return null;
  if (currentSelection && currentSelection.path === path) return currentSelection;
  if (activeRunSelection && activeRunSelection.path === path) return activeRunSelection;
  return null;
}

export function setRunReaderSelection(sel: ActiveReaderSelection | null): void {
  activeRunSelection = sel;
}

export function clearRunReaderSelection(onlyPath?: string): void {
  if (onlyPath === undefined || activeRunSelection?.path === onlyPath) {
    activeRunSelection = null;
  }
}

/**
 * Whether `question` quotes the passage. The draft holds it as a Markdown quote, a word broken at a line's
 * end mended (`quoted-draft.ts`).
 */
export function quotesPassage(question: string, passage: string): boolean {
  const fold = (t: string) => t.replace(/^> ?/gm, "").replace(/[\s\-\u2010]+/g, "");
  return fold(question).includes(fold(passage).slice(0, 24));
}

/**
 * A new question's selection: a live one on `viewingPage`, else the one-shot pin, into `activeRunSelection`.
 * `quotedOnly`: a live passage counts only where the question quotes it (55.0) — one selected earlier and
 * forgotten told the model what the question was about, and nothing told the reader.
 */
export function takeReaderSelectionForTurn(path: string | null, viewingPage: number, question?: string, quotedOnly = false): ActiveReaderSelection | null {
  if (!path) {
    activeRunSelection = null;
    return null;
  }
  const quoted = (sel: ActiveReaderSelection) => question === undefined || quotesPassage(question, sel.text);
  const live = getActiveReaderSelection(path);
  const pin = pinnedDraftSelection?.path === path ? pinnedDraftSelection : null;
  const pinQuoted = pin?.kind === "text" && live?.kind === "text" && question !== undefined && quoted(pin);
  if (live && !pinQuoted && (viewingPage <= 0 || live.page === viewingPage) && (live.kind === "region" || !quotedOnly || quoted(live))) {
    if (pin) pinnedDraftSelection = null;
    activeRunSelection = live;
    return live;
  }
  // A quoted passage goes with the question that still quotes it, not one whose quote was deleted (v31.2);
  // a boxed region, asked about by its page, goes with the next question as before.
  const pinned = consumePinnedDraftSelection(path);
  const own = pinned?.kind !== "text" || quoted(pinned);
  activeRunSelection = own ? pinned : null;
  return activeRunSelection;
}

export function clearActiveReaderSelection(onlyPath?: string): void {
  if (onlyPath === undefined || currentSelection?.path === onlyPath) {
    currentSelection = null;
  }
  if (onlyPath === undefined || pinnedDraftSelection?.path === onlyPath) {
    pinnedDraftSelection = null;
  }
  if (onlyPath === undefined || activeRunSelection?.path === onlyPath) {
    activeRunSelection = null;
  }
}
