import type { UIMessage } from "ai";
import type { AskedTask } from "./asked-task";
import type { AskedAction } from "./asked-action";
import type { ClosestPassage } from "./closest-passage";
import type { ActiveReaderSelection } from "./active-selection";
import type { ReadOn } from "./read-on";

/** Per agent-loop step usage (debug; persisted with chat sessions). */
export interface StepUsageEntry {
  step: number;
  /** Wall time this step took, in ms. "Stuck" and "reading a big file" look identical without it. */
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Input tokens the provider served from its prompt cache, if it reports it. */
  cachedInputTokens?: number;
  toolNames?: string[];
}

/** Where a question was asked: later ones say "it" and "that clause" of this place. */
export interface AskedAt {
  page: number;
  selection?: Omit<ActiveReaderSelection, "path">;
}

/** Per-assistant-message usage and timing (persisted with chat sessions). */
export interface PageWiseMessageMetadata {
  /** On a question: the page in view when it was asked, and the selection it was asked about (52.0). */
  asked?: AskedAt;
  /** On a question that is a checklist or a memo: what it is called and goes through, in place of the instructions sent (59.0). */
  task?: AskedTask;
  /** Wall-clock when the model run started. */
  startedAt?: number;
  /** Wall-clock when the first text/reasoning token arrived. */
  firstTokenAt?: number;
  /** Wall-clock when the run finished (or was stopped). */
  finishedAt?: number;
  /** Quotes the run put right when it ended (39.0); the check's note says how many. */
  citationFixesApplied?: number;
  /** Statements it took out, having no words for them in the document (56.0). */
  citationRemoved?: number;
  /** The answer quoted nothing and was written again with quotes (56.0). */
  citationRewritten?: boolean;
  /** What the quick model said of the answer's cited sentences, by `readingKey` (50.0): true contradicts its passage. */
  secondReading?: Record<string, boolean>;
  /** Cited sentences that reading did not get to, or got no answer for (55.0). */
  secondReadingLeft?: number;
  /** Pages whose text rode with the question (39.0): read as surely as by `read`, for the trail under the answer. */
  openingPages?: number[];
  /** Agent loop tokens (from provider finish event). */
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Vision / OCR index tokens during this assistant turn. */
  indexInputTokens?: number;
  indexOutputTokens?: number;
  /** Vision (scan) requests this reply triggered — billed per page image. */
  indexCalls?: number;
  /**
   * Input tokens the provider charged at the cached rate.
   *
   * Recorded because the opposite was invisible: the system prompt used to
   * carry the page being viewed, so the cached prefix was thrown away on most
   * turns and nothing in the app could have shown it.
   */
  cachedInputTokens?: number;
  /** Model id at send time (for display only). */
  model?: string;
  /** The model id the provider says answered (`response.modelId`), when it differs or is all there is. */
  respondedModel?: string;
  /** The answer's own output tokens spent on reasoning (`outputTokenDetails.reasoningTokens`). */
  reasoningTokens?: number;
  /** The answer's own input tokens read from the prompt cache (`inputTokenDetails.cacheReadTokens`), not the scans'. */
  cacheReadTokens?: number;
  /** Settings the provider said it ignored (`unsupported` warnings), one line each: "reasoning — …". */
  unsupported?: string[];
  /** True when input includes tool-loop context, not just the user turn. */
  includesToolContext?: boolean;
  /** Provider-specific metadata from the final model response (AI SDK). */
  providerMetadata?: Record<string, unknown>;
  /** Tool names invoked on the agent loop's final step. */
  finalStepTools?: string[];
  /** Per-step token usage from agent onStepEnd (debug). */
  stepUsage?: StepUsageEntry[];
  /**
   * Why the last step ended, and why the loop did (v35, from the SDK's `finish`
   * part). `"length"` means the answer was cut at the output-token ceiling —
   * until v35 nothing said so, and a cut answer read as a finished one.
   */
  finishReason?: string;
  /** The passage nearest to the question, where the answer says the document does not have it (58.0). */
  closest?: ClosestPassage;
  /** What the reader asked to have done and was not (58.0): said under the answer, whatever the answer says. */
  notDone?: AskedAction | AskedAction[];
  /** For a question about the whole document, how many of its pages were read, when not all were (59.0). */
  coverage?: { read: number; of: number; /** It was asked to read them all (61.0), and there is no more it can read. */ asked?: boolean };
  /** What reading the pages left would take, and what was read for the question already (62.0). */
  readOn?: ReadOn;
  stoppedBy?: string;
  /**
   * What the provider SDK said it changed or could not do (v36), one line each:
   * "compatibility reasoning — …". gpt-5.6 had its reasoning set to "none" with
   * only such a warning, and nothing in the app read it.
   */
  warnings?: string[];
}

export type PageWiseUIMessage = UIMessage<PageWiseMessageMetadata>;

/** The usage fields a step reports, across SDK versions. */
export type StepUsageInput = {
  inputTokens?: number;
  outputTokens?: number;
  /** AI SDK 5/6. Kept so a recorded step from then still reads. */
  cachedInputTokens?: number;
  /** AI SDK 7: where cache reads are actually reported. */
  inputTokenDetails?: { cacheReadTokens?: number };
};

/**
 * Prompt tokens served from the provider's cache on this step.
 *
 * AI SDK 7 moved this to `inputTokenDetails.cacheReadTokens`, and this file
 * kept reading `cachedInputTokens`, which v7 never sets. The whole point of
 * keeping the system prompt byte-identical between turns
 * (`agent-view-context.ts`) is this number.
 */
export function cachedTokensOf(usage: StepUsageInput | undefined): number | undefined {
  return usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens ?? undefined;
}

export function getPageWiseMetadata(
  message: UIMessage,
): PageWiseMessageMetadata | undefined {
  const raw = (message as PageWiseUIMessage).metadata;
  if (!raw || typeof raw !== "object") return undefined;
  return raw;
}

/**
 * Stamp `finishedAt` on any message that started but never got one (an aborted
 * run whose onFinish setMessages hadn't flushed to the ref before a switch
 * snapshotted it). Without this the persisted message reads as still running
 * on reopen. Returns the same array reference when nothing changed. `now` is
 * injected for testability.
 */
export function stampMissingFinishedAt<T extends UIMessage>(messages: T[], now: number): T[] {
  let changed = false;
  const next = messages.map((m) => {
    if (m.role !== "assistant") return m;
    const meta = getPageWiseMetadata(m);
    if (!meta || meta.startedAt == null || meta.finishedAt != null) return m;
    changed = true;
    return { ...m, metadata: { ...meta, finishedAt: now } };
  });
  return changed ? next : messages;
}

/** Whether the answer reached its own end: not cut at a limit, filtered, or broken off on the way (58.0). */
export function reachedItsEnd(message: UIMessage): boolean {
  return !["length", "interrupted", "stopped", "content-filter", "error"].includes(getPageWiseMetadata(message)?.finishReason ?? "");
}

export function formatDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Whether an assistant message gets its footer: a live run, or a settled one
 * with run metadata. The answer's provenance (steps, pages read, the citation
 * stepper) moves into that footer only when there is one (46.0).
 */
export function assistantFooterShown(message: UIMessage, live = false): boolean {
  return live || getPageWiseMetadata(message)?.startedAt != null;
}
