import type { UIMessage } from "ai";
import { compressPageRanges } from "./page-ranges";
import { collectVisitedPages } from "./read-pages";
import { getToolName, isToolUIPart } from "./tool-part";
import {
  EXPORT_TOOL,
  LOOK_TOOL,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  SEARCH_TOOL,
  SHOW_TOOL,
} from "./document-tool-names";

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;
type MessagePart = UIMessage["parts"][number];
type ToolPart = Extract<MessagePart, { type: string }> & Record<string, unknown>;

export type ToolStepBucket = "search" | "read" | "index" | "other";

export interface ToolStepInfo {
  toolName: string;
  bucket: ToolStepBucket;
  label: string;
  key: string;
  running: boolean;
  failed?: boolean;
  /**
   * The page this step went to, when it went to one. The step list used to be
   * plain text while the "pages read" trail beside it was clickable — the same
   * information, one of the two navigable.
   */
  page?: number;
  /** The pages a finished `read` or `look` had. */
  pages?: number[];
  /** A finished `show` that marked words, or was asked to and found none. */
  marked?: boolean;
}

function numArg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/** What a `read` call asked for, as a label: a page, a span, a section or a printed page. */
function readLabel(args: Record<string, unknown>, t: TranslateFn): { label: string; key: string; page?: number } {
  if (typeof args.section === "string" && args.section) {
    return { label: t("agent.activityReadSection", { title: args.section }), key: `section:${args.section}` };
  }
  if (typeof args.label === "string" && args.label) {
    return { label: t("agent.toolReadPage", { page: args.label }), key: `label:${args.label}` };
  }
  const pages = Array.isArray(args.pages) ? args.pages.join(",") : String(args.pages ?? "").trim();
  const single = numArg(pages);
  if (single !== undefined) return { label: t("agent.toolReadPage", { page: single }), key: `read:${single}`, page: single };
  const span = /^(\d+)\s*[-–—~]\s*(\d+)$/.exec(pages);
  if (span) {
    const start = Number(span[1]);
    return { label: t("agent.toolReadRange", { start, end: Number(span[2]) }), key: `range:${pages}`, page: start };
  }
  const first = numArg(pages.split(/[,\s]+/)[0]);
  return { label: t("agent.activityReadRange"), key: `read:${pages}`, ...(first !== undefined ? { page: first } : {}) };
}

/** The marks a settled answer made, by id (56.0): what its Undo takes away, and only that. */
export function marksMade(parts: UIMessage["parts"]): string[] {
  return parts.flatMap((part) => {
    if (!isToolUIPart(part) || getToolName(part) !== SHOW_TOOL) return [];
    const ids = ((part as { output?: unknown }).output as { markIds?: unknown } | null | undefined)?.markIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  });
}

/** The pages a `show` marks, as its sentence names them ("3, 9, 14"); one from before 52.0 marked its own page. */
function marksOf(args: Record<string, unknown>, output?: unknown): number | string | undefined {
  if (args.mark === true) return numArg(args.page);
  if (!Array.isArray(args.marks) || args.unmark) return undefined;
  const { marked, notFound } = (output ?? {}) as { marked?: unknown; notFound?: unknown };
  // Not the pages whose words were not found (56.0): with none marked, all it was asked for.
  const missing = marked && Array.isArray(notFound) ? (notFound as Array<{ page?: unknown; quote?: unknown }>) : [];
  const pages = args.marks.flatMap((m: { page?: unknown; quote?: unknown } | null) =>
    missing.some((n) => numArg(n.page) === numArg(m?.page) && String(m?.quote ?? "").startsWith(String(n.quote))) ? [] : (numArg(m?.page) ?? []),
  );
  return pages.length > 0 ? compressPageRanges(pages) : undefined;
}

export function toolActivityLabel(toolName: string, t: TranslateFn, input?: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>;
  switch (toolName) {
    case READ_TOOL:
      return typeof args.section === "string" && args.section
        ? t("agent.activityReadSection", { title: args.section })
        : t("agent.activityReadRange");
    case OUTLINE_TOOL:
      return args.sections === true ? t("agent.activitySectionMap") : t("agent.activityIndex");
    case SEARCH_TOOL:
      return t("agent.activitySearch");
    case LOOK_TOOL:
    case SHOW_TOOL: {
      // Its sentence names the page; while the input is still streaming there is none to name yet.
      const marks = marksOf(args);
      const page = marks ?? numArg(args.page);
      if (toolName === SHOW_TOOL && page === undefined && (args.zoom || args.panel || args.unmark)) return t("agent.activityView");
      if (page === undefined) return t("agent.activityWorking");
      if (toolName === SHOW_TOOL && marks !== undefined) return t("agent.activityMark", { page });
      return t(toolName === LOOK_TOOL ? "agent.activityFigure" : "agent.activityShow", { page });
    }
    case RECORD_TOOL:
      return t(args.op === "withdraw" ? "agent.activityWithdrawFinding" : "agent.activityNoteFinding");
    case EXPORT_TOOL:
      return t("agent.activityExport");
    default:
      return t("agent.activityWorking");
  }
}

function toolBucket(toolName: string): ToolStepBucket {
  switch (toolName) {
    case SEARCH_TOOL:
      return "search";
    case READ_TOOL:
      return "read";
    case OUTLINE_TOOL:
      return "index";
    default:
      return "other";
  }
}

export function toolStepLabel(
  toolName: string,
  input: unknown,
  t: TranslateFn,
  output?: unknown,
): { label: string; key: string; bucket: ToolStepBucket; page?: number } {
  const args = (input ?? {}) as Record<string, unknown>;
  const bucket = toolBucket(toolName);

  switch (toolName) {
    case READ_TOOL:
      return { ...readLabel(args, t), bucket };
    case SEARCH_TOOL: {
      const query = typeof args.query === "string" ? args.query : Array.isArray(args.queries) ? String(args.queries[0] ?? "") : "";
      const listed = !query && Array.isArray(args.in) && args.in.includes("record");
      const label = query ? t("agent.toolSearch", { query }) : t(listed ? "agent.toolListRecord" : "agent.activitySearch");
      return { label, key: `search:${query}`, bucket };
    }
    case OUTLINE_TOOL:
      return args.sections === true
        ? { label: t("agent.toolSectionMap"), key: "index:sections", bucket }
        : { label: t("agent.toolIndex"), key: "index", bucket };
    case LOOK_TOOL:
    case SHOW_TOOL: {
      const marks = marksOf(args, output);
      const page = marks ?? numArg(args.page);
      const none = (output as { marked?: unknown } | null | undefined)?.marked === 0;
      const label =
        page !== undefined
          ? t(
              toolName === LOOK_TOOL ? "agent.activityFigure" : marks === undefined ? "agent.activityShow" : none ? "agent.activityMarkNone" : "agent.activityMark",
              { page },
            )
          : toolName === SHOW_TOOL && (args.zoom || args.panel || args.unmark)
            ? t("agent.activityView")
            : t("agent.toolWorking");
      return { label, key: `${toolName}:${page ?? "?"}:${numArg(args.figure) ?? ""}`, bucket, page: typeof page === "string" ? parseInt(page, 10) : page };
    }
    case RECORD_TOOL:
      return args.op === "withdraw"
        ? { label: t("agent.activityWithdrawFinding"), key: `withdraw:${String(args.id)}`, bucket }
        : { label: t("agent.activityNoteFinding"), key: `record:${String(args.claim ?? "")}`, bucket };
    case EXPORT_TOOL:
      return {
        label: t(args.what === "annotated_pdf" ? "agent.toolExportPdf" : "agent.toolExportReport"),
        key: `export:${String(args.what)}`,
        bucket,
      };
    default:
      return { label: t("agent.toolWorking"), key: `other:${toolName}`, bucket: "other" };
  }
}

/**
 * The outline's section summaries, said as what they are (46.0): a model call
 * per section, made by the quick model. They showed as "Scanned the document",
 * the same step as the free survey, so the reader never saw the calls; the
 * step now counts them while they run and after.
 */
function sectionMapStep(
  toolName: string,
  part: ToolPart,
  running: boolean,
  t: TranslateFn,
): { label: string; key: string; bucket: ToolStepBucket; page?: undefined } | null {
  if (toolName !== OUTLINE_TOOL) return null;
  const output = (part as { output?: unknown }).output as
    | { status?: string; done?: number; total?: number; sectionMapCalls?: number }
    | undefined;
  const id = (part as { toolCallId?: string }).toolCallId ?? "running";
  if (running && output?.status === "building" && typeof output.total === "number") {
    return {
      label: t("agent.activitySectionMapProgress", { done: output.done ?? 0, total: output.total }),
      key: `${toolName}:${id}`,
      bucket: "index",
    };
  }
  if (!running && typeof output?.sectionMapCalls === "number" && output.sectionMapCalls > 0) {
    return {
      label: t("agent.toolSectionMapBuilt", { count: output.sectionMapCalls }),
      key: "index:sections:built",
      bucket: "index",
    };
  }
  return null;
}

export function toolStepFromPart(part: ToolPart, t: TranslateFn): ToolStepInfo {
  const toolName = getToolName(part as Parameters<typeof getToolName>[0]);
  const { state, preliminary } = part as { state?: string; preliminary?: boolean };
  const isError = state === "output-error";
  // A preliminary output is a running tool's progress (the outline streams
  // `{ status: "building", done, total }`), not its result.
  const running = (state !== "output-available" || preliminary === true) && state !== "output-error";
  if (isError) {
    const { label, key, bucket, page } = toolStepLabel(
      toolName,
      (part as { input?: unknown }).input,
      t,
    );
    return {
      toolName,
      bucket,
      label: `${label} — ${t("agent.toolFailed")}`,
      key: `${key}:err`,
      running: false,
      failed: true,
      ...(page !== undefined ? { page } : {}),
    };
  }
  const resolved = running
    ? {
        label: toolActivityLabel(toolName, t, (part as { input?: unknown }).input),
        key: `${toolName}:${(part as { toolCallId?: string }).toolCallId ?? "running"}`,
        bucket: toolBucket(toolName),
        page: undefined as number | undefined,
      }
    : toolStepLabel(toolName, (part as { input?: unknown }).input, t, (part as { output?: unknown }).output);
  const { label, key, bucket, page } = sectionMapStep(toolName, part, running, t) ?? resolved;
  const marked = !running && toolName === SHOW_TOOL && marksOf(((part as { input?: unknown }).input ?? {}) as Record<string, unknown>) !== undefined;
  const pages = running ? [] : collectVisitedPages([part]);
  // A list of pages has no label of its own.
  const said = key === `read:${(part as { input?: { pages?: unknown } }).input?.pages}` && pages.length > 1 ? readPhrase(pages, t) : label;
  return { toolName, bucket, label: said, key, running, ...(pages.length > 0 ? { pages } : {}), ...(page !== undefined ? { page } : {}), ...(marked ? { marked } : {}) };
}

export interface ToolStepsSummary {
  /** Use compact fold when true (2+ steps). */
  aggregate: boolean;
  summary: string;
  details: Array<{ label: string; count: number; page?: number; failed?: boolean }>;
  anyRunning: boolean;
}

/** More runs of pages than this are not a line a reader takes in. */
const MAX_RANGES = 4;

/** "Read pages 1–3 and 6". */
function readPhrase(pages: number[], t: TranslateFn): string {
  const runs = compressPageRanges(pages, "–").split(", ");
  const last = runs.length > 1 && runs.length <= MAX_RANGES ? runs.pop() : undefined;
  const list = runs.slice(0, MAX_RANGES).join(t("agent.toolsSummaryComma")) + (runs.length > MAX_RANGES ? "…" : "");
  return t("agent.toolsSummaryRead", { count: pages.length, pages: last ? t("agent.toolsSummaryAnd", { list, last }) : list });
}

/** What a run did, as one would say it (58.0): "Searched, then read pages 1–3 and 6", not how often each tool ran. */
function completedSummary(steps: ToolStepInfo[], t: TranslateFn): string {
  const pages = [...new Set(steps.flatMap((s) => s.pages ?? []))].sort((a, b) => a - b);
  const said = steps.flatMap((step) => {
    if (step.failed) return [];
    if (step.bucket === "search") return [t("agent.toolsSummarySearch")];
    if (step.bucket === "index") return [t("agent.toolIndex")];
    if (step.pages) return [readPhrase(pages, t)];
    // What was marked is said (56.0): it is the one step that changes the reader's page.
    if (step.marked || step.toolName === EXPORT_TOOL) return [step.label];
    return step.toolName === RECORD_TOOL ? [t("agent.toolsSummaryNoted")] : [];
  });
  const phrases = [...new Set(said)].map((phrase, i) => (i === 0 ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1)));
  if (phrases.length === 0) return t("agent.toolWorking");
  const last = phrases.pop()!;
  return phrases.length > 0 ? t("agent.toolsSummaryThen", { list: phrases.join(t("agent.toolsSummaryComma")), last }) : last;
}

export function summarizeToolSteps(steps: ToolStepInfo[], t: TranslateFn): ToolStepsSummary {
  const detailsMap = new Map<
    string,
    { label: string; count: number; page?: number; failed?: boolean }
  >();

  for (const step of steps) {
    const existing = detailsMap.get(step.key);
    if (existing) existing.count += 1;
    else {
      detailsMap.set(step.key, {
        label: step.label,
        count: 1,
        ...(step.page !== undefined ? { page: step.page } : {}),
        ...(step.failed ? { failed: true } : {}),
      });
    }
  }

  const details = [...detailsMap.values()];
  const anyRunning = steps.some((s) => s.running);
  const doneSteps = steps.filter((s) => !s.running);
  const runningStep = steps.find((s) => s.running);

  if (anyRunning) {
    const doneSummary = doneSteps.length > 0 ? completedSummary(doneSteps, t) : null;
    // The step's own label, which saw its input: a figure names its page.
    const runningLabel = runningStep ? runningStep.label : t("agent.activityWorking");
    return {
      aggregate: true,
      summary: doneSummary ? `${doneSummary} · ${runningLabel}` : runningLabel,
      details,
      anyRunning: true,
    };
  }

  if (steps.length <= 1) {
    const only = steps[0];
    return {
      aggregate: false,
      summary: only?.label ?? "",
      details,
      anyRunning: false,
    };
  }

  return {
    aggregate: true,
    summary: completedSummary(steps, t),
    details,
    anyRunning: false,
  };
}

/** Agent loop inserts step-start / reasoning between tool rounds — batch tools across them. */
function isStructuralPart(part: MessagePart): boolean {
  return part.type === "step-start";
}

function isIgnorableBetweenTools(part: MessagePart): boolean {
  if (isStructuralPart(part)) return true;
  if (part.type === "text" && !part.text?.trim()) return true;
  return false;
}

export type MessageRenderSegment =
  | { kind: "part"; part: MessagePart; index: number }
  | { kind: "tools"; parts: Array<{ part: ToolPart; index: number }> };

export function segmentMessageParts(parts: UIMessage["parts"]): MessageRenderSegment[] {
  const segments: MessageRenderSegment[] = [];
  let toolBatch: Array<{ part: ToolPart; index: number }> = [];
  let deferredReasoning: Array<{ part: MessagePart; index: number }> = [];

  const flushTools = () => {
    if (toolBatch.length === 0 && deferredReasoning.length === 0) return;
    if (toolBatch.length > 0) {
      segments.push({ kind: "tools", parts: toolBatch });
      toolBatch = [];
    }
    for (const item of deferredReasoning) {
      segments.push({ kind: "part", part: item.part, index: item.index });
    }
    deferredReasoning = [];
  };

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (isToolUIPart(part)) {
      toolBatch.push({ part: part as ToolPart, index });
      continue;
    }
    if (isIgnorableBetweenTools(part)) continue;
    if (part.type === "reasoning" && toolBatch.length > 0) {
      deferredReasoning.push({ part, index });
      continue;
    }
    flushTools();
    segments.push({ kind: "part", part, index });
  }

  flushTools();
  return segments;
}

/**
 * What a run is doing now, read from the answer being written: the step in
 * flight, or null while the model thinks or writes (v33). The tool parts are
 * the one record of a run's work; this is that record's newest line, for
 * places that show one line (the margin, the chat's waiting row).
 */
export function liveActivity(message: UIMessage | undefined, t: TranslateFn): string | null {
  if (!message || message.role !== "assistant") return null;
  for (let i = message.parts.length - 1; i >= 0; i -= 1) {
    const part = message.parts[i]!;
    if (!isToolUIPart(part)) continue;
    const { state, preliminary } = part as { state?: string; preliminary?: boolean };
    // A step's tools run together: a finished one does not mean none is still running (Codex on #213).
    // A preliminary output is progress, not the result: that tool is still running.
    if ((state === "output-available" && preliminary !== true) || state === "output-error") continue;
    return toolActivityLabel(getToolName(part as Parameters<typeof getToolName>[0]), t, (part as { input?: unknown }).input);
  }
  return null;
}
