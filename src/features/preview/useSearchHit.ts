import { useEffect, useEffectEvent, useState } from "react";

/** Where the reader landed from a search, and what they were looking for. */
export interface SearchHit {
  page: number;
  query: string;
  /** 0-based match ordinal on `page`, so stepping highlights and scrolls to that exact match. */
  matchOnPage?: number;
  nonce?: number;
}

/**
 * The search hit currently worth marking on the page — remembered only while
 * the reader is still on the page they jumped to.
 *
 * `PreviewPane` held this as plain state and said in a comment that it was
 * "cleared as soon as they navigate away from it". Nothing cleared it. The
 * highlight draws only on its own page, so it was invisible while the reader
 * was elsewhere and looked harmless — and then painted itself again every time
 * they scrolled back past that page, for the rest of the session, with no
 * search running and nothing on screen to explain it.
 *
 * The forgetting lives here rather than in the component because it is the
 * whole of the rule: a component holding `useState` plus an effect somewhere
 * further down is a rule anyone can drop by accident, and — as the marks bug
 * in 9.2.3 showed — a mis-wiring that type-checks is one nothing catches.
 */
export function useSearchHit(page: number, docPath?: string, liveQuery: string | null = null) {
  const [hit, setHit] = useState<SearchHit | null>(null);

  // Another document: the words of the last one's search are not on it, even
  // when it opens on the same page number (16.0, B20).
  useEffect(() => {
    setHit(null);
  }, [docPath]);

  useEffect(() => {
    // Functional update, and `page` as the only dependency: this must run when
    // the READER moves, never when the hit itself is set. A jump sets the page
    // and the hit together, and this has to not eat the highlight it was just
    // handed.
    setHit((current) => (current && current.page !== page ? null : current));
  }, [page]);

  // Other words typed since: they are what is looked for now, on this page too (52.0).
  useEffect(() => {
    if (liveQuery) setHit((current) => (current && current.query.trim() !== liveQuery ? null : current));
  }, [liveQuery]);

  return [hit, setHit] as const;
}

/**
 * The same rule for a citation followed from an answer: lit while the reader is
 * on the page it named, forgotten the moment they leave it.
 */
export function useRevealedCitation<
  T extends { page: number; secondPage?: { page: number }; nonce: number },
>(page: number, incoming: T | null) {
  const [shown, setShown] = useState<T | null>(incoming);
  // A new click — including a second click on the same citation — replaces it.
  // Keyed on the click's nonce, not the object: a parent re-render that hands
  // down an equal citation must not bring back one the reader scrolled away from.
  const adopt = useEffectEvent(() => setShown(incoming));
  useEffect(() => {
    adopt();
  }, [incoming?.nonce]);
  useEffect(() => {
    setShown((current) =>
      current && current.page !== page && current.secondPage?.page !== page ? null : current,
    );
  }, [page]);
  return shown;
}
