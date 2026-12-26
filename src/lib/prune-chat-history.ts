import type { UIMessage } from "ai";

function isToolUIPart(
  part: UIMessage["parts"][number],
): part is UIMessage["parts"][number] & {
  toolCallId: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  toolName?: string;
} {
  return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

function getToolName(part: UIMessage["parts"][number] & { toolName?: string }): string {
  return part.type === "dynamic-tool" ? (part.toolName ?? "") : part.type.slice(5);
}
import {
  PRUNE_DOCUMENT_TOOLS,
  type DocumentToolName,
  OUTLINE_TOOL,
  READ_TOOL,
  SEARCH_TOOL,
} from "./document-tool-names";
import { compressPageRanges } from "./page-ranges";
import { extractCitations } from "./citations";
import {
  isRenderedRead,
  isRenderedSearch,
  pagesInRenderedRead,
  textOfRenderedRead,
} from "./agent-tools/model-output";

/** Synthesized output for a tool call that never produced a real result. */
export const CANCELLED_OUTPUT = "[cancelled]";

/** Legacy suffix kept for idempotency across stored/migrated summaries. */
export const COMPACTED_SUFFIX = "— omitted from chat history]";

/** Max chars of tool outputs kept warm on the latest assistant turn for follow-ups. */
export const WARM_TURN_MAX_CHARS = 12_000;

/**
 * Max chars of the pages the latest answer cited, kept word for word past the
 * warm budget (39.0): "and the next clause?" is answered from them instead of
 * by reading — and paying for — the same pages again.
 */
export const CITED_PAGES_MAX_CHARS = 24_000;

/** A read cut down to the pages its answer cited; the summary still names every page it read. */
export const KEPT_READ = "otherPages";

export function isKeptRead(value: unknown): value is { pages: Array<{ page: number; text: string }>; otherPages: string } {
  return !!value && typeof value === "object" && typeof (value as Record<string, unknown>)[KEPT_READ] === "string";
}

export function isCompactedSummary(value: unknown): boolean {
  if (typeof value !== "string" || !value.startsWith("[")) return false;
  return value.endsWith(COMPACTED_SUFFIX) || /— (?:re-)?read [^\]]*to quote verbatim\]$/.test(value);
}

/**
 * Replace bulky tool outputs in prior turns while keeping up to `warmMaxChars`
 * on the latest assistant turn so immediate follow-ups don't pay to re-read.
 */
export function pruneToolOutputsForHistory(
  messages: UIMessage[],
  warmMaxChars: number = WARM_TURN_MAX_CHARS,
): UIMessage[] {
  let lastAssistantIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      lastAssistantIdx = i;
      break;
    }
  }

  let changed = false;

  const next = messages.map((msg, idx) => {
    if (msg.role !== "assistant") return msg;

    const keep =
      idx === lastAssistantIdx && warmMaxChars > 0
        ? { pages: citedPages(msg), left: CITED_PAGES_MAX_CHARS, keptPages: new Set<number>() }
        : undefined;
    const warmIndices = new Set<number>();
    if (idx === lastAssistantIdx && warmMaxChars > 0) {
      let usedWarm = 0;
      for (let pi = msg.parts.length - 1; pi >= 0; pi -= 1) {
        const part = msg.parts[pi];
        if (!part || !isToolUIPart(part) || part.state !== "output-available") continue;
        const name = getToolName(part);
        if (!PRUNE_DOCUMENT_TOOLS.has(name as DocumentToolName)) continue;
        if (isCompactedSummary(part.output) || isKeptRead(part.output) || part.output === CANCELLED_OUTPUT) continue;
        const len = textLength(part.output);
        if (usedWarm + len <= warmMaxChars) {
          warmIndices.add(pi);
          usedWarm += len;
        }
      }
    }

    let msgChanged = false;
    const parts = msg.parts.map((part, pi) => {
      if (warmIndices.has(pi)) return part;
      if (!isToolUIPart(part) || part.state !== "output-available") return part;

      const name = getToolName(part);
      if (!PRUNE_DOCUMENT_TOOLS.has(name as DocumentToolName)) return part;

      const compact = compactToolOutput(name, part.input, part.output, keep);
      if (compact === part.output) return part;

      msgChanged = true;
      changed = true;
      return { ...part, output: compact };
    });

    if (!msgChanged) return msg;
    return { ...msg, parts };
  });

  return changed ? next : messages;
}

/**
 * An answer that failed part-way, cut back to its last finished tool result: what it read is kept, and
 * the words begun after it are written anew (53.0). Null when nothing was read.
 */
export function resumableAnswer<M extends UIMessage>(message: M | undefined): M | null {
  if (message?.role !== "assistant") return null;
  let end = message.parts.length;
  while (end > 0 && !(isToolUIPart(message.parts[end - 1]!) && (message.parts[end - 1] as { state?: string }).state === "output-available")) end -= 1;
  if (end === 0) return null;
  // What the reader said meanwhile stays said.
  return { ...message, parts: message.parts.filter((p, i) => i < end || (p.type as string) === "steering-message") };
}

/**
 * Strip or repair non-terminal tool parts so a Stop-mid-stream or a reload
 * can't leave dangling tool_use parts that break tool_use/tool_result pairing.
 */
export function sanitizeDanglingToolParts(messages: UIMessage[]): UIMessage[] {
  let changed = false;

  const next = messages.map((msg) => {
    if (msg.role !== "assistant") return msg;

    let msgChanged = false;
    const parts: typeof msg.parts = [];
    for (const part of msg.parts) {
      if (!isToolUIPart(part)) {
        parts.push(part);
        continue;
      }
      if (part.state === "input-streaming") {
        msgChanged = true;
        changed = true;
        continue;
      }
      if (part.state !== "input-available") {
        parts.push(part);
        continue;
      }

      msgChanged = true;
      changed = true;
      parts.push({
        ...part,
        state: "output-available",
        input: part.input ?? {},
        output: CANCELLED_OUTPUT,
      } as (typeof msg.parts)[number]);
    }

    if (!msgChanged) return msg;
    return { ...msg, parts };
  });

  return changed ? next : messages;
}

/** Deterministic ~175-char digest of headings, table headers, and key figures/clauses. */
export function extractPageDigest(raw: string, maxChars = 175): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/^--- Page \d+[^\n]*---\n?/gm, "")
    .replace(/^\[already returned[^\]]*\]$/gm, "")
    .trim();
  if (!cleaned || /^(.)\1{19,}$/.test(cleaned)) return "";

  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && !/^(.)\1{19,}$/.test(l));
  if (lines.length === 0) return "";

  const picks: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const t = s.slice(0, 90).trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    picks.push(t);
  };

  for (const l of lines) {
    const h = l.match(/^#{1,6}\s+(.+)/);
    if (h) add(h[1]!);
    if (picks.length >= 3) break;
  }
  for (const l of lines) {
    if (/^\|.+\|$/.test(l) && !/^\|[\s:|-]+\|$/.test(l)) {
      add(l);
      break;
    }
  }
  for (const l of lines) {
    if (/\d|[%$€£¥￥元万亿]|第[一二三四五六七八九十百\d]+[条章节]|Section\s+\d/i.test(l)) {
      add(l);
      if (picks.length >= 4) break;
    }
  }
  if (picks.length === 0) add(lines[0]!);

  const joined = picks.join(" · ");
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

/** The pages an answer's citations name. */
function citedPages(msg: UIMessage): Set<number> {
  const pages = new Set<number>();
  for (const part of msg.parts) {
    if (part.type !== "text" || !part.text) continue;
    for (const c of extractCitations(part.text)) for (const p of c.pages) pages.add(p);
  }
  return pages;
}

export function compactToolOutput(
  name: string,
  input: unknown,
  output: unknown,
  keep?: { pages: ReadonlySet<number>; left: number; keptPages?: Set<number> },
): string | Record<string, unknown> {
  if (isCompactedSummary(output)) return output as string;
  // Kept for the answer after it only: older, it is the summary like any read.
  if (isKeptRead(output)) return keep ? (output as Record<string, unknown>) : output.otherPages;
  if (output === CANCELLED_OUTPUT) return output;
  const inp = input && typeof input === "object" ? (input as Record<string, unknown>) : {};

  // Inside a run the model's copy is the plain-text rendering (agent-tools/model-output.ts):
  // its page headers say what was read, as the object's `pages` would.
  if (name === READ_TOOL && typeof output === "string") {
    if (!isRenderedRead(output)) return output;
    const read = pagesInRenderedRead(output).filter((p) => p.chars > 0);
    if (read.length === 0) return output;
    const text = textOfRenderedRead(output);
    const digest = extractPageDigest(text);
    const which = read.length === 1 ? `page ${read[0]!.page}` : `pages ${compressPageRanges(read.map((p) => p.page), "–")}`;
    return `[Read ${which}, ${text.length} chars${digest ? `: ${digest}` : ""} — read again to quote verbatim]`;
  }
  if (name === SEARCH_TOOL && typeof output === "string") {
    if (!isRenderedSearch(output)) return output;
    const q = typeof inp.query === "string" ? inp.query : Array.isArray(inp.queries) ? String(inp.queries[0] ?? "") : "query";
    const hits = Number(/(\d+) hits?\b/.exec(output)?.[1] ?? 0);
    return `[Search "${q.slice(0, 40)}", ${hits} hits ${COMPACTED_SUFFIX}`;
  }

  if (name === READ_TOOL) {
    const pages = (output as { pages?: unknown } | null)?.pages;
    if (!Array.isArray(pages)) return output as Record<string, unknown>;
    type ReadPageEntry = {
      page: number;
      text: string;
      source?: unknown;
      struck?: unknown;
      printedAs?: unknown;
      hiddenTextChars?: unknown;
      continuesTable?: unknown;
      complete?: unknown;
    };
    const read = (pages as Array<Record<string, unknown>>).filter(
      (p): p is ReadPageEntry => typeof p.page === "number" && typeof p.text === "string" && p.text.length > 0,
    );
    if (read.length === 0) return output as Record<string, unknown>;
    const text = read.map((p) => p.text).join("\n");
    const digest = extractPageDigest(text);
    const which = read.length === 1 ? `page ${read[0]!.page}` : `pages ${compressPageRanges(read.map((p) => p.page), "–")}`;
    const summary = `[Read ${which}, ${text.length} chars${digest ? `: ${digest}` : ""} — read again to quote verbatim]`;
    // The pages the answer cited stay word for word, while they fit (deduplicated across reads).
    const kept = keep
      ? read.filter((p) => {
          if (!keep.pages.has(p.page) || keep.keptPages?.has(p.page) || p.text.length > keep.left) return false;
          keep.left -= p.text.length;
          keep.keptPages?.add(p.page);
          return true;
        })
      : [];
    if (kept.length === 0) return summary;
    if (kept.length === read.length) return output as Record<string, unknown>;
    return {
      pages: kept.map((p) => ({
        page: p.page,
        text: p.text,
        ...(p.source !== undefined ? { source: p.source } : {}),
        ...(p.struck !== undefined ? { struck: p.struck } : {}),
        ...(p.printedAs !== undefined ? { printedAs: p.printedAs } : {}),
        ...(p.hiddenTextChars !== undefined ? { hiddenTextChars: p.hiddenTextChars } : {}),
        // v47: a continued table keeps its header, and a page read in part still says so.
        ...(p.continuesTable !== undefined ? { continuesTable: p.continuesTable } : {}),
        ...(p.complete !== undefined ? { complete: p.complete } : {}),
      })),
      // Where a kept page that stops short resumes.
      ...(kept.some((p) => p.complete === false) && (output as { next?: unknown }).next !== undefined
        ? { next: (output as { next?: unknown }).next }
        : {}),
      [KEPT_READ]: summary,
    };
  }

  if (name === SEARCH_TOOL) {
    const q = typeof inp.query === "string" ? inp.query : Array.isArray(inp.queries) ? String(inp.queries[0] ?? "") : "query";
    const hits = Array.isArray((output as { hits?: unknown } | null)?.hits) ? (output as { hits: unknown[] }).hits.length : 0;
    return `[Search "${q.slice(0, 40)}", ${hits} hits ${COMPACTED_SUFFIX}`;
  }

  if (name === OUTLINE_TOOL) {
    return `[Document index, ${textLength(output)} chars ${COMPACTED_SUFFIX}`;
  }

  return output as string | Record<string, unknown>;
}

function textLength(output: unknown): number {
  if (typeof output === "string") return output.length;
  if (output && typeof output === "object") {
    const obj = output as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text.length;
    if (typeof obj.charCount === "number") return obj.charCount;
    try {
      return JSON.stringify(output).length;
    } catch {
      return 0;
    }
  }
  return 0;
}
