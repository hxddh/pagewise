/**
 * The reading layer every document tool shares.
 *
 * 7.4 moved the tools out of `agent.ts` and into one 1,106-line file, which
 * shrank the agent and left the pile intact. What made that a real problem
 * rather than an untidy one: the range reader and the page reader each carried
 * their own idea of what a page ships, two hundred lines apart, and they
 * disagreed — a deduplicated page kept resending its marks. Everything both
 * readers must agree on lives here now, and each tool is its own file.
 */
import { estimateTokens } from "../token-estimate";
import { z } from "zod";
import { throwIfAborted } from "./../abort-utils";
import {
  resolveDocPath,
  type PageWiseDocToolContext,
} from "./../agent-runtime-context";
import { emitAgentProgress } from "./../agent-progress";
import { docCache } from "./../doc-cache";
import { pageRuns } from "./../finding-anchors";
import { waitForDocumentExtraction } from "./../load-document";
import {
  consumeIndexFailure,
  DEFAULT_AGENT_SCAN_PAGES,
  ensurePageIndexed,
  isPoorlyRecognised,
} from "./../../document/index-queue";
import type { LoadedDocument, DocHeading } from "./../types";
import { MIN_INDEX_CHARS } from "./../page-text-merge";
import { getMarks } from "./../mark-store";
import { usableOutline } from "./../outline-nav";
import { getAgentRunAbortSignal } from "./../agent-abort";
import { yieldToUi } from "./../yield-to-ui";
import { labelForPage } from "./../page-labels";
import { describeAnnotations } from "./../pdf-annotations";
import type { ReadAttachments } from "./result";

import { attachmentTokenCost, attachmentsFor } from "./attachments";

/**
 * Estimated tokens a single run may read before it must synthesize. The real
 * cost rail: it caps accumulated tool output so it cannot overflow the provider
 * window, applied uniformly rather than gated on an intent heuristic.
 *
 * In tokens, not characters (18.0). It was 200,000 UTF-16 characters, which is
 * about 50,000 tokens of English — but a CJK character is roughly one token on
 * its own, so a Chinese document hit the same ceiling at three times the tokens.
 * Same allowance, three times the bill; the two scripts now stop in the same
 * place.
 */
export const RUN_TOKEN_BUDGET = 50_000;

export { estimateTokens };

/**
 * Characters of `text` the run's remaining budget can pay for.
 *
 * The budget is in tokens and the room a reader has to be measured in
 * characters, so the conversion is made on the text being read — its own
 * density. A page of English converts to about four characters per token, a
 * page of Chinese to about one, which is the difference the old character
 * budget could not see.
 */
export function affordableChars(text: string, budget: ReadBudget): number {
  const left = budget.max - budget.used;
  if (left <= 0) return 0;
  const tokens = estimateTokens(text);
  if (tokens <= 0) return text.length;
  return Math.floor((text.length * left) / tokens);
}

/**
 * Hits a search returns unless asked for more.
 *
 * Fifty hits at ~240 characters of surrounding text is ~13,000 characters —
 * about 3,300 tokens for one call, which the loop then carries. A model picks
 * where to read from the first handful.
 */
export const DEFAULT_SEARCH_HITS = 12;

export const docToolContextSchema = z.object({
  defaultDocPath: z.string().nullable(),
});

/** Mutable per-run read budget shared between a run's tools and prepareCall. */
export interface ReadBudget {
  /** Estimated tokens this run has spent (see `estimateTokens`). */
  used: number;
  /** Ceiling on those tokens: `RUN_TOKEN_BUDGET` unless a caller says otherwise. */
  max: number;
  /** Vision calls this run has triggered by reading un-indexed pages. */
  scans: number;
  /** Ceiling on those calls (0 = the assistant may not scan at all). */
  maxScans: number;
  /**
   * Run generation, bumped by prepareCall. A tool promise still in flight from
   * an aborted run charges against a stale generation, so it can't eat into the
   * next run's budget after the reset.
   */
  gen: number;
}

/**
 * Where the run stands, as numbers the model can plan with (v33): what it has
 * read, what it may still read, and how many pages without text it may still
 * have scanned. Every reading result carries it, in place of the prose notes
 * that told the model what to do once it ran out.
 */
export function budgetState(budget: ReadBudget): { usedTokens: number; maxTokens: number; scansLeft: number } {
  return {
    usedTokens: Math.round(budget.used),
    maxTokens: budget.max,
    scansLeft: Math.max(0, budget.maxScans - budget.scans),
  };
}

export const DENSEST_PAGE_COUNT = 5;

export function densest(stats: ReadonlyArray<{ page: number; chars: number }>): string {
  const ranked = [...stats].sort((a, b) => b.chars - a.chars).slice(0, DENSEST_PAGE_COUNT);
  return compressPageRanges(ranked.map((s) => s.page).sort((a, b) => a - b));
}

export function newReadBudget(tokenBudget: number = RUN_TOKEN_BUDGET): ReadBudget {
  return {
    used: 0,
    max: tokenBudget,
    scans: 0,
    maxScans: DEFAULT_AGENT_SCAN_PAGES,
    gen: 0,
  };
}

/** Reject any model-supplied path that is not a currently-loaded document. */
/**
 * Why a page list cannot be written against this document, or null when it can.
 *
 * Both writing tools call this before the store does anything. The refusal
 * names the real range so the model can correct itself rather than retry
 * blindly; a document whose page count is unknown (a fixture, an image with
 * no count yet) is not checked, because refusing on a guess would be worse
 * than accepting on none.
 */
export function pagesOutOfRange(
  pages: readonly number[],
  doc: Pick<LoadedDocument, "totalPages">,
): string | null {
  const total = doc.totalPages;
  if (!Number.isInteger(total) || total < 1) return null;
  const bad = pages.filter((p) => !Number.isInteger(p) || p < 1 || p > total);
  if (bad.length === 0) return null;
  return `not recorded: page${bad.length === 1 ? "" : "s"} ${bad.join(", ")} ${
    bad.length === 1 ? "is" : "are"
  } outside this document (pages 1–${total})`;
}

export function requireLoadedDoc(path: string): LoadedDocument {
  const doc = docCache.get(path);
  if (!doc) {
    throw new Error(
      `path not in loaded documents: "${path}". Open the document first.`,
    );
  }
  return doc;
}

/**
 * What this page is printed as, when that differs from where it sits.
 *
 * Returned alongside a read so a citation can quote the number the reader can
 * actually see on the paper. Absent on the great majority of documents.
 */
export function printedLabel(doc: LoadedDocument, page: number): string | null {
  return labelForPage(doc.pageLabels ?? null, page);
}

/**
 * The notes already on the document, for the survey's output.
 *
 * Bounded like everything that reaches a request: a heavily reviewed PDF can
 * carry hundreds of comments, and sending them all would cost more than the
 * pages the question is about. What is left out is said, so the model knows the
 * list is partial rather than assuming it is all there is.
 */
export function documentNotes(doc: LoadedDocument): {
  notesInDocument?: string[];
  notesOmitted?: number;
} {
  const notes = doc.annotations ?? [];
  if (notes.length === 0) return {};
  const { lines, omitted } = describeAnnotations(notes);
  if (lines.length === 0) return {};
  return { notesInDocument: lines, ...(omitted > 0 ? { notesOmitted: omitted } : {}) };
}

/** Validate a 1-based page against the document's page count. */
export function assertPageInBounds(doc: LoadedDocument, page: number): void {
  if (page < 1) {
    throw new Error(`page ${page} is invalid.`);
  }
  if (doc.totalPages === 0) {
    throw new Error(
      `Cannot read page ${page}: "${doc.name}" has no known page count.`,
    );
  }
  if (page > doc.totalPages) {
    throw new Error(
      `page ${page} is out of range: "${doc.name}" has ${doc.totalPages} page(s).`,
    );
  }
}

export async function readPageText(path: string, page: number, budget?: ReadBudget, runGen?: number) {
  const signal = getAgentRunAbortSignal();
  throwIfAborted(signal);
  await waitForDocumentExtraction(path);
  throwIfAborted(signal);

  const cached = docCache.getPages(path).find((p) => p.page === page);
  const settled = cached && cached.text.trim().length >= MIN_INDEX_CHARS;
  if (settled && !(cached.source === "ocr" && isPoorlyRecognised(path, page))) {
    // Prewarm quote-location text runs in background so streamed citations verify in 0ms (29.0).
    void pageRuns(path, page).catch(() => {});
    return { page, text: cached.text, source: cached.source === "ocr" ? ("ocr" as const) : ("cache" as const) };
  }

  // Opening the document extracted every page it could, so a page still empty
  // here has no text layer to re-read. Local OCR reads it for nothing; only
  // what OCR cannot read — or reads poorly — goes to a (billed) vision call.
  emitAgentProgress(`Indexing page ${page}…`, "index", {
    key: "agent.activityIndexPage",
    params: { page },
  });

  // The run's scan allowance is spent at the vision call and only there, so a
  // page OCR reads well costs none of it. Refused once it's gone: without
  // this, a question about a large scan walks the document one billed page at
  // a time.
  let refused = false;
  const takeVision = () => {
    if (!budget) return true;
    // A stopped run's read spends nothing of the run that replaced it (B13).
    if (runGen !== undefined && budget.gen !== runGen) {
      refused = true;
      return false;
    }
    if (budget.scans >= budget.maxScans) {
      refused = true;
      return false;
    }
    budget.scans += 1;
    return true;
  };

  // Agent tool read: attribute this vision indexing to the current run's usage.
  await ensurePageIndexed(path, page, signal, "run", { takeVision });
  throwIfAborted(signal);
  const after = docCache.getPages(path).find((p) => p.page === page);
  const text = after?.text ?? "";
  const source = after?.source === "ocr" ? ("ocr" as const) : ("vision" as const);
  if (text.trim().length < MIN_INDEX_CHARS && refused) {
    return { page, text: "", source, indexFailure: null, scanLimit: true };
  }
  // Distinguish a genuinely empty page from an index FAILURE (missing key,
  // vision error, timeout): without this the model sees "" and concludes the
  // page has no content, and may re-read it (each read re-triggers a billed,
  // up-to-60s vision call).
  const indexFailure =
    text.trim().length < MIN_INDEX_CHARS ? consumeIndexFailure(path, page) : null;
  if (text.trim().length > 0) {
    void pageRuns(path, page).catch(() => {});
  }
  return { page, text, source, indexFailure };
}

/** Whether page text carries struck-out words, as `<s>…</s>` or `~~…~~` (v31 R-02). */
export function hasStruckMarkup(text: string): boolean {
  return /<(?:s|del|strike)\b[^>]*>|~~[^\n~]+~~/i.test(text);
}

type ToolExecuteOptions = { context?: PageWiseDocToolContext; toolCallId?: string };

/** Progress line for a tool call: English fallback plus an i18n key for the UI. */
interface ToolProgressSpec {
  message: string;
  key: string;
  params?: Record<string, string | number>;
}

/** Wrap tool execution so WebKit can paint streaming UI between agent steps. */
export function bindToolExecute<T, R>(
  progress: (input: T) => ToolProgressSpec,
  phase: "tool" | "index" | "search" | "read",
  getRunGen: () => number,
  fn: (input: T, options: ToolExecuteOptions, runGen: number) => Promise<R>,
): (input: T, options?: ToolExecuteOptions) => Promise<R> {
  return async (input, options) => {
    const spec = progress(input);
    // Capture the run generation SYNCHRONOUSLY at dispatch: a tool parked on
    // the yieldToUi macrotask below while the next run's prepareCall bumps the
    // generation would otherwise capture the new one and charge the wrong
    // run's budget.
    const runGen = getRunGen();
    emitAgentProgress(spec.message, phase, { key: spec.key, params: spec.params });
    await yieldToUi();
    try {
      return await fn(input, options ?? {}, runGen);
    } finally {
      await yieldToUi();
    }
  };
}

/**
 * The document a tool reads: the one the app has active.
 *
 * There is no per-call path any more. Every tool schema carried an optional
 * `path` argument "defaults to the active document", and the model spent tokens
 * on it on every request of every run to describe a choice it never had — the
 * app holds one document at a time, and the runtime context already says which.
 * Dropping the argument is what makes that structural rather than a rule in the
 * prompt.
 */
export function activeDocPath(options: ToolExecuteOptions): string {
  return resolveDocPath(undefined, options.context?.defaultDocPath ?? null);
}

/**
 * Compress a list of page numbers into compact ranges for a terse tool result,
 * e.g. [51,52,53,80] -> "51-53, 80". Returns "" for an empty list.
 */
export function compressPageRanges(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts: string[] = [];
  let start = sorted[0]!;
  let prev = sorted[0]!;
  for (let i = 1; i <= sorted.length; i++) {
    const n = sorted[i];
    if (n !== undefined && n === prev + 1) {
      prev = n;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    if (n !== undefined) {
      start = n;
      prev = n;
    }
  }
  return parts.join(", ");
}

/**
 * Cap on per-page stat entries in a outline result. Each entry is
 * ~200 chars of JSON, so an uncapped 1,000-page document would emit a single
 * tool result larger than the whole run budget.
 */
export const MAX_OUTLINE_PAGE_STATS = 200;

/** Preview length when previews are asked for. Enough to name a page's subject. */
export const OUTLINE_PREVIEW_CHARS = 60;

/**
 * The section list the model is shown, and the one it is answered against.
 *
 * `outline` prefers a PDF's authored bookmarks and falls back to the
 * headings recovered from the page text. `read` has to resolve titles
 * against the same list: a model quoting a bookmark title would otherwise be
 * told no such section exists, on exactly the well-structured documents where
 * bookmarks are present.
 */
export function resolveOutline(doc: LoadedDocument): DocHeading[] {
  return usableOutline(doc.outline, doc.totalPages);
}

/** Marks listed in the document index, or null when there are too many. */
export const MAX_OUTLINE_MARKS = 100;
/** The index is for locating a mark; the page read gives the whole passage. */
export const MAX_OUTLINE_MARK_CHARS = 120;

export function outlineMarkList(
  path: string,
): { page: number; text: string; note?: string }[] | null {
  const marks = getMarks(path);
  if (marks.length === 0 || marks.length > MAX_OUTLINE_MARKS) return null;
  return marks.map((m) => ({
    page: m.page,
    text:
      m.text.length > MAX_OUTLINE_MARK_CHARS
        ? `${m.text.slice(0, MAX_OUTLINE_MARK_CHARS)}…`
        : m.text,
    ...(m.note ? { note: m.note } : {}),
  }));
}

/**
 * Attachments for the pages a result carried, charged to the run's budget.
 *
 * Assembly lives in ./attachments so both readers cannot each grow their own
 * idea of what a page ships — which is exactly what happened, and how a
 * deduplicated page came to resend all of its marks.
 */
export function chargedAttachments(
  doc: LoadedDocument,
  path: string,
  deliveredPages: readonly number[],
  runGen: number,
  chargeBudget: (runGen: number, chars: number) => void,
): ReadAttachments {
  const attachments = attachmentsFor(doc, path, deliveredPages);
  chargeBudget(runGen, attachmentTokenCost(attachments));
  return attachments;
}

