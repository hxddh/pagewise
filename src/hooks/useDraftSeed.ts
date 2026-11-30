import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { seedDraft } from "../lib/active-selection";

/**
 * "Ask about this": seed the draft with a quote, replacing the one it seeded last while that is unsent. Once
 * the draft empties (sent, cleared, another document) it is forgotten: a later seed never rewrites the
 * reader's own sentence that happens to hold it (D6).
 */
export function useDraftSeed(draft: string, setDraft: Dispatch<SetStateAction<string>>): (seed: string) => void {
  const last = useRef<string | null>(null);
  useEffect(() => { if (!draft.trim()) last.current = null; }, [draft]);
  return useCallback((seed: string) => {
    const previous = last.current;
    last.current = seed;
    setDraft((prev) => seedDraft(prev, previous, seed));
  }, [setDraft]);
}
