import { useEffect, useState } from "react";
import { buildKnowledgeGraph, type DocumentKnowledgeGraph } from "../document/knowledge-graph";
import type { PageText } from "../lib/types";

const SETTLE_MS = 400;

/**
 * The document's knowledge graph for the reader's surfaces (47.0): Contents'
 * tables and definitions, and the margin's override chips.
 *
 * Built when the page text settles, in idle time, never during a render:
 * background reading replaces the page array once per page it reads, and a
 * rebuild per page of a long document would be work on every frame of it.
 * Until the next one is built the last one for this document stands, so a
 * page landing never blanks Contents. `outline` must be a stable array (the
 * document's own), or every render restarts the wait.
 */
export function useKnowledgeGraph(
  path: string,
  pages: readonly PageText[],
  outline: ReadonlyArray<{ title: string; page: number }> | undefined,
  enabled: boolean,
): DocumentKnowledgeGraph | null {
  const [built, setBuilt] = useState<{ path: string; graph: DocumentKnowledgeGraph } | null>(null);
  useEffect(() => {
    if (!enabled || pages.length === 0) return;
    let idle: number | undefined;
    const timer = window.setTimeout(() => {
      const run = () => setBuilt({ path, graph: buildKnowledgeGraph(pages, outline ?? []) });
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: 1000 });
      else run();
    }, SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, [path, pages, outline, enabled]);
  return enabled && built?.path === path ? built.graph : null;
}
