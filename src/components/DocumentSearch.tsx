import type { ReactNode, RefObject } from "react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useI18n } from "../i18n";
import { MAX_SEARCH_HITS, SNIPPET_RADIUS, searchDocumentPages, type SearchHit } from "../lib/document-search";
import { rankPages, type RankedHit } from "../lib/ranked-search";
import type { UIMessage } from "ai";
import { taskLine, taskOfMessage } from "../lib/asked-task";
import { searchMessages } from "../lib/conversation-search";
import { buildKnowledgeGraph, definitionFor, type DefinedTermEntry } from "../document/knowledge-graph";
import { useSearchScope } from "./SearchScope";
import { docCache } from "../lib/doc-cache";
import { noteFindQuery } from "../lib/find-query";
import { MIN_INDEX_CHARS } from "../lib/page-text-merge";
import { OPEN_DOC_SEARCH_EVENT, type OpenDocSearchDetail } from "../lib/events";
import type { LoadedDocument } from "../lib/types";
import { isOverlayOpen } from "../lib/overlay-state";
import { Button } from "./ui/Button";
import { Input } from "./ui/Field";
import { Panel } from "./ui/Panel";
import { ListRow } from "./ui/ListRow";
import { Modal } from "./ui/Modal";
import { EmptyState } from "./EmptyState";
import { isCommandKey } from "../lib/shortcut-display";

/**
 * While background reading lands page after page, the search and the knowledge
 * graph run again at most this often (v47 review §3.3-5): each run is the whole
 * document, and once per landed page was most of the main thread on a long scan.
 * The run after the last page lands still happens, so the results end complete.
 */
export const BACKGROUND_RESEARCH_MS = 750;

/** What is being looked for, and the match the reader is on: where Enter goes first. */
export interface LiveFind {
  query: string;
  page?: number;
  /** As `SearchHit.matchOnPage`. */
  matchOnPage: number;
}

interface DocumentSearchProps {
  /** The page being read: a new search starts from it, not from page 1 (52.0). */
  page?: number;
  /** What is being looked for while the bar is open, to be lit on the pages as it is typed; null when it is not. */
  onLiveQuery?: (live: LiveFind | null) => void;
  doc: LoadedDocument;
  onJumpToPage: (page: number, query?: string, matchOnPage?: number) => void;
  onClearHighlight?: () => void;
  containerRef?: RefObject<HTMLElement | null>;
}

export function DocumentSearch({ doc, page, onJumpToPage, onClearHighlight, onLiveQuery, containerRef }: DocumentSearchProps) {
  const { t } = useI18n();
  const scope = useSearchScope();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  /** Every match in the document; `hits` are the ones listed. */
  const [total, setTotal] = useState(0);
  const [relatedHits, setRelatedHits] = useState<RankedHit[]>([]);
  const [definition, setDefinition] = useState<DefinedTermEntry | null>(null);
  const [messageMatches, setMessageMatches] = useState<ReturnType<typeof searchMessages>>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  // The definition card is navigation item 0 when there is one (v47 review §3.1-9).
  const [onDefinition, setOnDefinition] = useState(false);
  const [resultsCollapsed, setResultsCollapsed] = useState(false);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const searchGenRef = useRef(0);
  const hasJumpedRef = useRef(false);

  const close = useCallback(() => {
    setOpen(false);
    setResultsCollapsed(false);
    hasJumpedRef.current = false;
    onClearHighlight?.();
  }, [onClearHighlight]);

  const dismissBar = useCallback(() => {
    setOpen(false);
    setResultsCollapsed(false);
  }, []);

  const [cacheRevision, setCacheRevision] = useState(0);
  /** When the search last ran, and for which query: what a re-run for landed pages is spaced from. */
  const lastRunRef = useRef<{ at: number; key: string }>({ at: 0, key: "" });
  /** The search the results on screen answer, and the hit the reader is on (v31 R-11). */
  const shownRef = useRef<{ key: string }>({ key: "" });
  // The hit on screen when a search lands, read then (47.0: not copied into a ref during render).
  /** A checklist is found by its name and items, not by the instructions sent for it (59.0). */
  const shownTask = useEffectEvent((m: UIMessage) => {
    const task = taskOfMessage(m, t);
    return task && [taskLine(task, t), ...task.items.map((i) => `${i.key}: ${i.label}`)].join("\n");
  });
  const shownHit = useEffectEvent((): SearchHit | null => hits[activeIndex] ?? null);
  const onDefinitionNow = useEffectEvent(() => onDefinition);
  /** The first match on the page being read or after it; past the last one, the document's first. */
  const nearestHit = useEffectEvent((found: readonly SearchHit[]) => Math.max(0, found.findIndex((h) => h.page >= (page ?? 1))));
  const live = open && !searching && hits.length > 0 ? query.trim() : "";
  const clearLit = useEffectEvent(() => onClearHighlight?.());
  // One letter is on every line: nothing to see until there are two, or one character of Chinese.
  const lit = live.length > 1 || /\p{Script=Han}/u.test(live) ? live : null;
  useEffect(() => {
    noteFindQuery(doc.path, lit);
    return () => noteFindQuery(doc.path, null);
  }, [lit, doc.path]);
  // The element the bar is placed in, once it is there: a ref read during render kept the compiler off.
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setContainer(containerRef?.current ?? null);
  }, [containerRef, open]);

  useEffect(() => {
    setQuery("");
    setHits([]);
    setRelatedHits([]);
    setMessageMatches([]);
    setActiveIndex(0);
    hasJumpedRef.current = false;
  }, [doc.path]);

  useEffect(() => {
    return docCache.subscribe((path) => {
      if (path === doc.path) setCacheRevision((r) => r + 1);
    });
  }, [doc.path]);

  useEffect(() => {
    if (!query.trim()) {
      lastRunRef.current = { at: 0, key: "" };
      setOnDefinition(false);
      setHits([]);
      setRelatedHits([]);
      setDefinition(null);
      setMessageMatches([]);
      setActiveIndex(0);
      hasJumpedRef.current = false;
      setSearching(false);
      return;
    }
    const gen = ++searchGenRef.current;
    const runKey = `${doc.path}\u0000${query}`;
    // Same query, new page text: background reading. Spaced out, and the results
    // on screen stay up meanwhile rather than flashing "Searching…".
    const rerun = lastRunRef.current.key === runKey;
    const delay = rerun ? Math.max(100, lastRunRef.current.at + BACKGROUND_RESEARCH_MS - performance.now()) : 100;
    if (!rerun) {
      setSearching(true);
      setResultsCollapsed(false);
    }
    const id = window.setTimeout(() => {
      lastRunRef.current = { at: performance.now(), key: runKey };
      const pages = docCache.getPages(doc.path);
      const tally = { total: 0 };
      const results = searchDocumentPages(pages, query, MAX_SEARCH_HITS, false, radiusFor(query), tally);
      const related = results.length === 0 && query.trim().length >= 2 ? rankPages(pages, query, 5) : [];
      const convHits = scope ? searchMessages(scope.messages, query, (m) => shownTask(m)) : [];
      // Cached per page array, so this builds once per document state, not per keystroke.
      const defined = pages.length > 0 ? definitionFor(buildKnowledgeGraph(pages, doc.outline), query) : null;
      if (gen !== searchGenRef.current) return;
      setHits(results);
      setTotal(tally.total);
      setDefinition(defined);
      setRelatedHits(related);
      setMessageMatches(convHits);
      // Nothing of what is looked for now: the match of the last words is not left lit (59.0).
      if (!rerun && results.length === 0) clearLit();
      // Background reading changes a page and the search runs again: the
      // reader stays on the hit they were on, and is not moved (v31 R-11).
      const key = runKey;
      const sameSearch = shownRef.current.key === key;
      const stayOnDefinition = sameSearch && onDefinitionNow();
      const prev = sameSearch && !stayOnDefinition ? shownHit() : null;
      shownRef.current.key = key;
      const kept = prev
        ? results.findIndex((h) => h.page === prev.page && h.snippet === prev.snippet)
        : -1;
      const samePage = prev && kept < 0 ? results.findIndex((h) => h.page === prev.page) : -1;
      if (stayOnDefinition && defined) {
        setOnDefinition(true);
      } else if (prev && (kept >= 0 || samePage >= 0)) {
        setOnDefinition(false);
        setActiveIndex(kept >= 0 ? kept : samePage);
      } else {
        // A new search starts on its definition when it has one.
        setOnDefinition(defined !== null);
        setActiveIndex(nearestHit(results));
        hasJumpedRef.current = false;
      }
      setSearching(false);
    }, delay);
    return () => {
      window.clearTimeout(id);
    };
  }, [query, doc.path, doc.outline, cacheRevision, scope]);

  const rows = useMemo(() => hitRows(hits, radiusFor(query)), [hits, query]);
  const totalNavItems = useMemo(
    () => hits.length + (scope && scope.messages.length > 0 ? messageMatches.length : 0),
    [hits.length, messageMatches.length, scope],
  );

  useEffect(() => {
    const activeRow = resultsRef.current?.querySelector<HTMLElement>(".doc-search-hit.active");
    activeRow?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, onDefinition]);

  const ordinalOnPage = useCallback(
    (idx: number) => {
      const target = hits[idx];
      if (!target) return 0;
      let ord = 0;
      for (let i = 0; i < idx; i += 1) {
        if (hits[i]?.page === target.page) ord += 1;
      }
      return ord;
    },
    [hits],
  );

  // The match the reader is on is told apart as soon as there is one (61.0), not after the first Enter.
  const onPage = onDefinition ? definition?.page : hits[activeIndex]?.page;
  const matchOnPage = onDefinition ? 0 : ordinalOnPage(activeIndex);
  const lightUp = useEffectEvent((to: LiveFind | null) => onLiveQuery?.(to));
  useEffect(() => lightUp(lit ? { query: lit, page: onPage, matchOnPage } : null), [lit, onPage, matchOnPage, doc.path]);

  const jumpToMatch = useCallback(
    (page: number, term: string, ord: number) => {
      if (ord > 0) onJumpToPage(page, term, ord);
      else onJumpToPage(page, term);
    },
    [onJumpToPage],
  );

  const stepHit = useCallback(
    (delta: 1 | -1) => {
      if (hits.length === 0) return;
      hasJumpedRef.current = true;
      const from = onDefinition ? (delta === 1 ? -1 : 0) : activeIndex;
      const next = (from + delta + hits.length) % hits.length;
      // Stepping is reading on the page: the list gets out of its way (52.0).
      setResultsCollapsed(true);
      setOnDefinition(false);
      setActiveIndex(next);
      const hit = hits[next]!;
      jumpToMatch(hit.page, query, ordinalOnPage(next));
    },
    [activeIndex, hits, jumpToMatch, ordinalOnPage, onDefinition, query],
  );

  const goToDefinition = useCallback(() => {
    if (!definition) return;
    hasJumpedRef.current = true;
    setOnDefinition(true);
    onJumpToPage(definition.page, definition.term);
  }, [definition, onJumpToPage]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isCommandKey(e) && !e.shiftKey && e.key.toLowerCase() === "f") {
        if (!open && isOverlayOpen()) return;
        e.preventDefault();
        // A short single-line selection is what to look for (P6).
        const picked = window.getSelection()?.toString().trim() ?? "";
        if (picked && picked.length <= 80 && !/\n/.test(picked)) setQuery(picked);
        setOpen(true);
        setResultsCollapsed(false);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
        return;
      }
      // Escape hides the bar but leaves the hits lit while the query stands,
      // so the chord goes on stepping through them (v31.1).
      const live = open || (query.trim() !== "" && !isOverlayOpen());
      if (live && isCommandKey(e) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        stepHit(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, query, stepHit]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const nextQuery = (e as CustomEvent<OpenDocSearchDetail | null>).detail?.query;
      if (nextQuery) setQuery(nextQuery);
      setOpen(true);
      setResultsCollapsed(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener(OPEN_DOC_SEARCH_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DOC_SEARCH_EVENT, onOpen);
  }, []);

  const conversation = scope && scope.messages.length > 0 ? scope : null;

  return (
    <Modal
      open={open}
      modal={false}
      onClose={dismissBar}
      overlayClassName="doc-search-overlay"
      className="float doc-search-panel"
      container={container}
      ariaLabel={t("preview.search")}
      initialFocus={inputRef}
    >
      <Input
        ref={inputRef}
        size="sm"
        className="doc-search-input"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setResultsCollapsed(false)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          const defOffset = definition ? 1 : 0;
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && totalNavItems + defOffset > 0) {
            e.preventDefault();
            setResultsCollapsed(false);
            const delta = e.key === "ArrowDown" ? 1 : -1;
            const total = totalNavItems + defOffset;
            const at = onDefinition && definition ? 0 : activeIndex + defOffset;
            const nav = (at + delta + total) % total;
            if (definition && nav === 0) {
              goToDefinition();
              return;
            }
            const next = nav - defOffset;
            setOnDefinition(false);
            setActiveIndex(next);
            if (next < hits.length) {
              const target = hits[next]!;
              hasJumpedRef.current = true;
              jumpToMatch(target.page, query, ordinalOnPage(next));
            }
            return;
          }
          if (e.key === "Enter") {
            if (onDefinition && definition && !e.shiftKey) {
              e.preventDefault();
              if (!hasJumpedRef.current || hits.length === 0) {
                goToDefinition();
              } else {
                // From the definition, Enter goes on to the first use.
                const at = nearestHit(hits);
                setOnDefinition(false);
                setActiveIndex(at);
                jumpToMatch(hits[at]!.page, query, ordinalOnPage(at));
              }
              return;
            }
            if (activeIndex >= hits.length && conversation) {
              const msgMatch = messageMatches[activeIndex - hits.length];
              if (msgMatch) {
                e.preventDefault();
                conversation.gotoMessage(msgMatch.id);
                setResultsCollapsed(true);
                return;
              }
            }
            if (hits.length > 0) {
              e.preventDefault();
              if (e.shiftKey) {
                stepHit(-1);
              } else if (!hasJumpedRef.current) {
                const idx = hits[activeIndex] ? activeIndex : 0;
                const target = hits[idx]!;
                hasJumpedRef.current = true;
                setResultsCollapsed(true);
                setActiveIndex(idx);
                jumpToMatch(target.page, query, ordinalOnPage(idx));
              } else {
                stepHit(1);
              }
            }
          }
        }}
        placeholder={t("preview.searchPlaceholder")}
      />
      {hits.length > 0 && (
        <span className="doc-search-step-count" aria-live="polite">
          {hits[Math.min(activeIndex, hits.length - 1)]!.nth} / {total}
        </span>
      )}
      {hits.length > 1 && (
        <>
          <Button
            variant="ghost"
            size="sm"
            icon
            onClick={() => stepHit(-1)}
            aria-label={t("preview.previousMatch")}
            title={t("preview.previousMatch")}
          >
            <ChevronUp size={14} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon
            onClick={() => stepHit(1)}
            aria-label={t("preview.nextMatch")}
            title={t("preview.nextMatch")}
          >
            <ChevronDown size={14} />
          </Button>
        </>
      )}
      <Button
        variant="ghost"
        size="md"
        icon
        onClick={() => {
          setQuery("");
          close();
        }}
        aria-label={t("preview.closeSearch")}
      >
        <X size={14} aria-hidden />
      </Button>
      {query.trim() && !resultsCollapsed && (
        <Panel ref={resultsRef} tone="elevated" className="doc-search-results">
          {searching ? (
            <EmptyState variant="inline" className="doc-search-empty" live="polite">
              {t("preview.searching")}
            </EmptyState>
          ) : (
            <>
              {definition && (
                <section className="doc-search-section doc-search-definition">
                  <p className="doc-search-count">{t("preview.searchDefinitionHeading")}</p>
                  <ListRow
                    className={`doc-search-hit${onDefinition ? " active" : ""}`}
                    onClick={() => {
                      goToDefinition();
                      setResultsCollapsed(true);
                    }}
                    label={<span className="hit-page">{t("preview.pageHit", { page: definition.page })}</span>}
                    meta={<span className="hit-snippet">{highlightTerms(definition.snippet, definition.term)}</span>}
                  />
                </section>
              )}
              <section className="doc-search-section">
                <p className="doc-search-count">
                  {t("preview.searchDocHeading")}
                  {hits.length > 0 && (
                    <span className="doc-search-section-count">
                      {t("preview.matchCount", { count: total })}
                    </span>
                  )}
                </p>
                {hits.length === 0 ? (
                  relatedHits.length > 0 ? (
                    <>
                      <p className="doc-search-count">{t("preview.searchRelatedHeading")}</p>
                      <ul>
                        {relatedHits.map((hit) => (
                          <li key={`rel-${hit.page}`}>
                            <ListRow
                              className="doc-search-hit"
                              onClick={() => {
                                onJumpToPage(hit.page, hit.terms[0] ?? query);
                                setResultsCollapsed(true);
                              }}
                              label={<span className="hit-page">{t("preview.pageHit", { page: hit.page })}</span>}
                              meta={<span className="hit-snippet">{highlightTerms(hit.snippet, hit.terms.join(" "))}</span>}
                            />
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <EmptyState variant="inline" className="doc-search-empty" live="polite">
                      {docCache
                        .getPages(doc.path)
                        .some((p) => p.text.trim().length < MIN_INDEX_CHARS)
                        ? t("preview.searchIndexing")
                        : t("preview.noMatches")}
                    </EmptyState>
                  )
                ) : (
                  <ul>
                    {rows.map(({ hit, from: i, to, first }) => (
                      <li key={`${hit.page}-${hit.index}-${i}`}>
                        <ListRow
                          className={`doc-search-hit${activeIndex >= i && activeIndex < to && !onDefinition ? " active" : ""}`}
                          title={first ? undefined : t("preview.pageHit", { page: hit.page })}
                          onClick={() => {
                            hasJumpedRef.current = true;
                            setOnDefinition(false);
                            setActiveIndex(i);
                            jumpToMatch(hit.page, query, ordinalOnPage(i));
                            setResultsCollapsed(true);
                          }}
                          label={first && <span className="hit-page">{t("preview.pageHit", { page: hit.page })}</span>}
                          meta={<span className="hit-snippet">{highlightTerms(hit.snippet, query)}</span>}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {conversation && (
                <section className="doc-search-section">
                  <p className="doc-search-count">
                    {t("preview.searchConversationHeading")}
                    {messageMatches.length > 0 && (
                      <span className="doc-search-section-count">
                        {t("preview.matchCount", { count: messageMatches.length })}
                      </span>
                    )}
                  </p>
                  {messageMatches.length === 0 ? (
                    <EmptyState variant="inline" className="doc-search-empty" live="polite">
                      {t("preview.noMatches")}
                    </EmptyState>
                  ) : (
                    <ul>
                      {messageMatches.map((match, mIdx) => {
                        const navIdx = hits.length + mIdx;
                        return (
                          <li key={match.id}>
                            <ListRow
                              className="doc-search-hit"
                              active={navIdx === activeIndex && !onDefinition}
                              onClick={() => {
                                setOnDefinition(false);
                                setActiveIndex(navIdx);
                                conversation.gotoMessage(match.id);
                                setResultsCollapsed(true);
                              }}
                              label={<span className="hit-snippet">{highlightTerms(match.excerpt, query)}</span>}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              )}
            </>
          )}
        </Panel>
      )}
    </Modal>
  );
}

/** A Chinese character takes two letters' room, and says as much. */
const radiusFor = (query: string) => (/\p{Script=Han}/u.test(query) ? SNIPPET_RADIUS / 2 : SNIPPET_RADIUS);

export interface HitRow {
  hit: SearchHit;
  /** The hits the row stands for: `from` up to, not including, `to`. */
  from: number;
  to: number;
  /** The page's first row, which names it. */
  first: boolean;
}

/**
 * One row per passage, not per match (51.0): a word three times in a sentence gave three rows
 * of nearly the same words. A match the row's snippet already shows is in that row.
 */
export function hitRows(hits: readonly SearchHit[], radius = SNIPPET_RADIUS): HitRow[] {
  const rows: HitRow[] = [];
  hits.forEach((hit, i) => {
    const row = rows.at(-1);
    const shown = row && row.hit.page === hit.page && hit.index + hit.match.length <= row.hit.index + row.hit.match.length + radius;
    if (row && shown) row.to = i + 1;
    else rows.push({ hit, from: i, to: i + 1, first: row?.hit.page !== hit.page });
  });
  return rows;
}

let cachedHighlightQuery = "";
let cachedHighlightPhrase: RegExp | null = null;
let cachedHighlightRegex: RegExp | null = null;

export function highlightTerms(snippet: string, query: string): ReactNode {
  if (query !== cachedHighlightQuery) {
    cachedHighlightQuery = query;
    const terms = query.trim().split(/\s+/).filter((w) => w.length > 0).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    cachedHighlightPhrase = terms.length > 0 ? new RegExp(`(${terms.join("\\s+")})`, "gi") : null;
    // From the start of a word: the "a" of "a year" was marked inside every word that has one.
    const words = [...new Set(terms)].sort((a, b) => b.length - a.length).map((w) =>
      /^[a-z0-9]/i.test(w) ? `(?<![\\p{Script=Latin}\\p{N}])${w}${w.length < 3 ? "(?![\\p{Script=Latin}\\p{N}])" : ""}` : w,
    );
    cachedHighlightRegex = terms.length > 0 ? new RegExp(`(${words.join("|")})`, "giu") : null;
  }
  if (!cachedHighlightRegex || !cachedHighlightPhrase) return snippet;
  // The words as they were typed when the passage has them so, each on its own only when not (54.0).
  const whole = snippet.split(cachedHighlightPhrase);
  const parts = whole.length > 1 ? whole : snippet.split(cachedHighlightRegex);
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="hit-term">{part}</mark> : part));
}
