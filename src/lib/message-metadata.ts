import { tokenUsage, type LanguageModelUsage, type UIMessage } from "ai";
import { getIndexUsageSnapshot, resetIndexUsageTracker } from "./usage-tracker";
import { createAnswerUsageCollector, type UsageLike } from "../model/usage";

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

/** Per-assistant-message usage and timing (persisted with chat sessions). */
export interface PageWiseMessageMetadata {
  /** Wall-clock when the model run started. */
  startedAt?: number;
  /** Wall-clock when the first text/reasoning token arrived. */
  firstTokenAt?: number;
  /** Wall-clock when the run finished (or was stopped). */
  finishedAt?: number;
  /** Citation corrections placed on their sentences when the run ended (39.0); the check's note says how many. */
  citationFixesApplied?: number;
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
type StepUsageInput = {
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

/** The answer was cut at the output-token ceiling (v35). */
export function wasTruncated(message: UIMessage): boolean {
  return getPageWiseMetadata(message)?.finishReason === "length";
}

export function formatDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function sumStepTokens(steps: StepUsageEntry[]): {
  input: number;
  output: number;
  cached: number;
} {
  return steps.reduce(
    (acc, step) => ({
      input: acc.input + (step.inputTokens ?? 0),
      output: acc.output + (step.outputTokens ?? 0),
      cached: acc.cached + (step.cachedInputTokens ?? 0),
    }),
    { input: 0, output: 0, cached: 0 },
  );
}

type StepEndEvent = {
  stepNumber: number;
  usage?: StepUsageInput;
  response?: { modelId?: string };
  toolCalls?: Array<{ toolName: string }>;
  warnings?: ReadonlyArray<{ type?: string; feature?: string; details?: string; message?: string }>;
};

/** One line per SDK warning: its kind, what it concerns, and what it says. */
export function warningLine(w: { type?: string; feature?: string; details?: string; message?: string }): string {
  const head = [w.type, w.feature].filter(Boolean).join(" ");
  const said = w.details ?? w.message;
  return said ? `${head} — ${said}` : head;
}

/** The pages the current run's question carried (`buildOpeningText`), set as the run is prepared. */
let runOpeningPages: number[] = [];
export function noteOpeningPages(pages: readonly number[]): void {
  runOpeningPages = [...pages];
}

/** Notes the app itself has about this run (39.0), shown with the SDK's warnings. */
let runNotes: string[] = [];
export function noteRunWarnings(lines: readonly string[]): void {
  runNotes = [...lines];
}

/** One more note about this run (a failed step, a fallback taken), kept with the others. Local only. */
export function appendRunWarning(line: string): void {
  if (line && !runNotes.includes(line)) runNotes = [...runNotes, line];
}

/**
 * What the provider really counted for this run's requests (`tokenUsage()`,
 * AI SDK 7.1.3), step by step. `estimateTokens` is a character heuristic —
 * coarse for CJK and OCR text — so the agent sizes its read budget and its
 * compaction from these numbers once a run has some (agent.ts).
 */
const runUsage = tokenUsage();

/** The provider's input tokens for each recorded step of the current run, in order. */
export function runInputTokens(): ReadonlyArray<{ stepNumber?: number; inputTokens: number }> {
  return runUsage.records;
}

/** Input tokens of the run's latest step, as the provider counted them; undefined before any. */
export function lastStepInputTokens(): number | undefined {
  const n = runUsage.last?.inputTokens;
  return n !== undefined && n > 0 ? n : undefined;
}

/** Build a usage metadata callback for `toUIMessageStream`. */
export function createUsageMetadataTracker(model: string): {
  reset: () => void;
  onStepEnd: (event: StepEndEvent) => void;
  messageMetadata: (options: {
    part: {
      type: string;
      totalUsage?: UsageLike;
      usage?: StepUsageInput;
      response?: { modelId?: string };
      warnings?: ReadonlyArray<{ type?: string; feature?: string; details?: string; message?: string }>;
      finishReason?: string;
      stoppedBy?: string;
    };
  }) => PageWiseMessageMetadata | undefined;
} {
  let firstTokenAt: number | undefined;
  const stepUsage: StepUsageEntry[] = [];
  const warnings = new Set<string>();
  const answer = createAnswerUsageCollector();
  // Number of `finish-step` chunks seen so far; the Nth chunk (0-based) is the
  // downstream signal for real step index N. `onStepEnd` fires BEFORE the
  // matching `finish-step` chunk, so both populate the SAME entry — we upsert
  // by real step index to keep exactly one entry per step (no double counting).
  let finishedSteps = 0;

  // When the step before it ended, so each step's own duration can be measured.
  let lastStepAt: number | undefined;

  const upsertStepEntry = (
    step: number,
    usage: StepUsageInput | undefined,
    toolNames: string[] | undefined,
  ): void => {
    const cached = cachedTokensOf(usage);
    const entry = stepUsage.find((s) => s.step === step);
    if (entry) {
      if (usage?.inputTokens != null) entry.inputTokens = usage.inputTokens;
      if (usage?.outputTokens != null) entry.outputTokens = usage.outputTokens;
      if (cached != null) entry.cachedInputTokens = cached;
      if (toolNames && toolNames.length > 0) entry.toolNames = toolNames;
      return;
    }
    stepUsage.push({
      step,
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      ...(cached != null ? { cachedInputTokens: cached } : {}),
      ...(toolNames && toolNames.length > 0 ? { toolNames } : {}),
    });
  };

  return {
    reset: () => {
      firstTokenAt = undefined;
      lastStepAt = undefined;
      stepUsage.length = 0;
      warnings.clear();
      answer.reset();
      finishedSteps = 0;
      runNotes = [];
      runOpeningPages = [];
      runUsage.reset();
      resetIndexUsageTracker();
    },
    onStepEnd: (event) => {
      answer.step(event);
      for (const w of event.warnings ?? []) {
        const line = warningLine(w);
        if (line) warnings.add(line);
      }
      const toolNames = event.toolCalls
        ?.map((call) => call.toolName)
        .filter((name): name is string => Boolean(name));
      upsertStepEntry(event.stepNumber, event.usage, toolNames);
      // A provider that reports no usage leaves no record: the agent keeps its estimates.
      if (event.usage?.inputTokens != null && event.usage.inputTokens > 0) {
        runUsage.record(event.usage as LanguageModelUsage, { stepNumber: event.stepNumber });
      }
      const now = Date.now();
      const entry = stepUsage.find((s) => s.step === event.stepNumber);
      if (entry) entry.durationMs = Math.max(0, now - (lastStepAt ?? now));
      lastStepAt = now;
    },
    messageMetadata: ({ part }) => {
      if (part.type === "start") {
        firstTokenAt = undefined;
        lastStepAt = Date.now();
        return { startedAt: lastStepAt, model };
      }

      if (
        (part.type === "text-delta" || part.type === "reasoning-delta") &&
        firstTokenAt === undefined
      ) {
        firstTokenAt = Date.now();
        return { firstTokenAt };
      }

      if (part.type === "finish-step") {
        // Each `finish-step` chunk maps to the next real step index; upsert so
        // it dedupes against the `onStepEnd` entry for the same step instead of
        // blindly appending (which double-counted tokens and step count).
        const step = finishedSteps;
        finishedSteps += 1;
        answer.step(part);
        upsertStepEntry(step, part.usage, undefined);
        const totals = sumStepTokens(stepUsage);
        return {
          includesToolContext: true,
          inputTokens: totals.input,
          outputTokens: totals.output,
          ...(totals.cached > 0 ? { cachedInputTokens: totals.cached } : {}),
          stepUsage: [...stepUsage],
        };
      }

      if (part.type === "finish") {
        const usage = part.totalUsage;
        const index = getIndexUsageSnapshot();
        const agentIn = usage?.inputTokens ?? 0;
        const agentOut = usage?.outputTokens ?? 0;
        const lastStep = stepUsage[stepUsage.length - 1];
        const own = answer.finish({ totalUsage: usage, finishReason: part.finishReason });
        const providerMetadata =
          "providerMetadata" in part && part.providerMetadata
            ? (part.providerMetadata as Record<string, unknown>)
            : undefined;
        return {
          finishedAt: Date.now(),
          ...(firstTokenAt !== undefined ? { firstTokenAt } : {}),
          inputTokens: agentIn + index.inputTokens,
          outputTokens: agentOut + index.outputTokens,
          totalTokens:
            (usage?.totalTokens ?? agentIn + agentOut) + index.inputTokens + index.outputTokens,
          indexInputTokens: index.inputTokens,
          indexOutputTokens: index.outputTokens,
          ...(index.calls > 0 ? { indexCalls: index.calls } : {}),
          includesToolContext: true,
          ...(providerMetadata ? { providerMetadata } : {}),
          ...(lastStep?.toolNames?.length ? { finalStepTools: [...lastStep.toolNames] } : {}),
          ...(stepUsage.length > 0 ? { stepUsage: [...stepUsage] } : {}),
          ...(part.finishReason ? { finishReason: part.finishReason } : {}),
          ...(part.stoppedBy ? { stoppedBy: part.stoppedBy } : {}),
          ...(own.modelId ? { respondedModel: own.modelId } : {}),
          ...(own.reasoningTokens ? { reasoningTokens: own.reasoningTokens } : {}),
          ...(own.cacheReadTokens ? { cacheReadTokens: own.cacheReadTokens } : {}),
          ...(own.unsupported?.length ? { unsupported: own.unsupported } : {}),
          ...(warnings.size + runNotes.length > 0 ? { warnings: [...runNotes, ...warnings] } : {}),
          ...(runOpeningPages.length > 0 ? { openingPages: [...runOpeningPages] } : {}),
        };
      }

      return undefined;
    },
  };
}
