import { useCallback, useSyncExternalStore } from "react";
import { cachedCitationCheck, subscribeChecks, type CitationCheck } from "../lib/citation-check-store";
import { citationKey, type Citation } from "../lib/citations";

/**
 * Citation checks, subscribed to by key (42.x).
 *
 * `citation-check.ts` tells its subscribers that *a* check landed, with one
 * revision number for all of them. Everything that read it — every claim span
 * and every verification strip of every answer, and `App` for the margin —
 * re-rendered on every check and re-read its whole answer, so a long chat
 * did O(answers × citations) work per check, O(N²) over the chat as it filled.
 *
 * Here one listener on that store fans each notification out by key: a
 * subscriber names the citations it reads, and is told only when one of *those*
 * checks changed (a new result object in the store; results are never mutated
 * in place). Its snapshot is the store's own data — the check objects — so what
 * it draws is derived from results, not from another component's DOM.
 */

type Cited = Pick<Citation, "pages" | "quote">;

interface KeyEntry {
  path: string;
  cited: Cited;
  last: CitationCheck | null;
  listeners: Set<() => void>;
}

const entries = new Map<string, KeyEntry>();
let detach: (() => void) | null = null;

function entryKey(path: string, c: Cited): string {
  return `${path}\n${citationKey(c)}`;
}

function dispatch(): void {
  const changed: Array<() => void> = [];
  for (const entry of entries.values()) {
    const now = cachedCitationCheck(entry.path, entry.cited);
    if (now === entry.last) continue;
    entry.last = now;
    for (const listener of entry.listeners) changed.push(listener);
  }
  // A subscriber reading several keys is told once.
  for (const listener of new Set(changed)) listener();
}

/** Be told when the check of any of `cited` (on `path`) changes. */
export function subscribeCitationChecks(
  path: string,
  cited: readonly Cited[],
  listener: () => void,
): () => void {
  const keys: string[] = [];
  for (const c of cited) {
    const k = entryKey(path, c);
    let entry = entries.get(k);
    if (!entry) {
      entry = { path, cited: { pages: c.pages, quote: c.quote }, last: cachedCitationCheck(path, c), listeners: new Set() };
      entries.set(k, entry);
    }
    entry.listeners.add(listener);
    keys.push(k);
  }
  if (keys.length > 0 && !detach) detach = subscribeChecks(dispatch);
  return () => {
    for (const k of keys) {
      const entry = entries.get(k);
      if (!entry) continue;
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) entries.delete(k);
    }
    if (entries.size === 0 && detach) {
      detach();
      detach = null;
    }
  };
}

/**
 * Per distinct list of citations (its signature): one interned array, so an
 * answer re-parsed into a new but equal array keeps its subscription instead
 * of resubscribing on every render, and the last snapshot, so the value read
 * is the same object until one of the checks changes.
 *
 * Entries are counted by live subscriptions. The cap evicts only entries no
 * one is subscribed to: evicting a live one would hand its readers a new
 * snapshot for unchanged checks, and with enough answers mounted that turns
 * into a render loop.
 */
interface SigEntry {
  cited: readonly Cited[];
  tuple: Array<CitationCheck | null> | null;
  readers: number;
}

const sigs = new Map<string, SigEntry>();
const SIG_CAP = 500;

function sigEntry(signature: string, cited: readonly Cited[]): SigEntry {
  let entry = sigs.get(signature);
  if (entry) return entry;
  if (sigs.size >= SIG_CAP) {
    for (const [k, e] of sigs) if (e.readers === 0) sigs.delete(k);
  }
  entry = { cited, tuple: null, readers: 0 };
  sigs.set(signature, entry);
  return entry;
}

function checksTuple(path: string, entry: SigEntry): readonly (CitationCheck | null)[] {
  const prev = entry.tuple;
  let same = prev !== null && prev.length === entry.cited.length;
  const next = entry.cited.map((c, i) => {
    const check = cachedCitationCheck(path, c);
    if (same && prev![i] !== check) same = false;
    return check;
  });
  if (same) return prev!;
  entry.tuple = next;
  return next;
}

const NONE: readonly (CitationCheck | null)[] = [];

function signatureOf(path: string | null, cited: readonly Cited[]): string {
  return path ? `${path}\n${cited.map(citationKey).join("\n")}` : "";
}

function useKeyedSubscription(path: string | null, cited: readonly Cited[]) {
  const signature = signatureOf(path, cited);
  const entry = sigEntry(signature, cited);
  const stable = entry.cited;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!path) return () => {};
      const held = sigEntry(signature, stable);
      held.readers += 1;
      const off = subscribeCitationChecks(path, held.cited, listener);
      return () => {
        held.readers -= 1;
        off();
      };
    },
    [path, stable, signature],
  );
  return { signature, stable, subscribe };
}

/**
 * The cached checks of `cited` on `path`, re-rendering only when one of them
 * changes. `null` per citation not checked yet; empty with no `path`.
 */
export function useCitationChecks(
  path: string | null,
  cited: readonly Cited[],
): readonly (CitationCheck | null)[] {
  const { signature, stable, subscribe } = useKeyedSubscription(path, cited);
  const snapshot = useCallback(
    () => (path ? checksTuple(path, sigEntry(signature, stable)) : NONE),
    [path, stable, signature],
  );
  return useSyncExternalStore(subscribe, snapshot);
}

/**
 * A value derived from the checks of `cited`, re-rendering only when it
 * changes. `select` must return a primitive (or a value that is the same
 * object while the checks are), as with any `useSyncExternalStore` snapshot.
 */
export function useCitationCheckSelector<T>(
  path: string | null,
  cited: readonly Cited[],
  select: () => T,
): T {
  const { subscribe } = useKeyedSubscription(path, cited);
  return useSyncExternalStore(subscribe, select);
}

export function __resetCitationCheckSubscriptionsForTests(): void {
  entries.clear();
  sigs.clear();
  detach?.();
  detach = null;
}
