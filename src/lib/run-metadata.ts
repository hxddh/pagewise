/**
 * The current agent run's bookkeeping: the provider's own token counts per
 * step (the AI SDK's `tokenUsage()`), the pages and notes the run carries, and
 * the metadata callback the chat transport stamps on each answer. Split from
 * `message-metadata.ts` (44.x) so that file, which the chat UI reads at boot,
 * does not pull the AI SDK into the cold-boot bundle; this one is reached only
 * from the agent and its transport, which load on first use.
 */
import { tokenUsage, type LanguageModelUsage } from "ai";
import { createAnswerUsageCollector, type UsageLike } from "../model/usage";
import {
  cachedTokensOf,
  type PageWiseMessageMetadata,
  type StepUsageEntry,
  type StepUsageInput,
} from "./message-metadata";
import type { AskedAction } from "./asked-action";
import type { ClosestPassage } from "./closest-passage";
import { getIndexUsageSnapshot, resetIndexUsageTracker } from "./usage-tracker";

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
export function openingPages(): readonly number[] {
  return runOpeningPages;
}

/** Notes the app itself has about this run (39.0), shown with the SDK's warnings. */
let runNotes: string[] = [];
export function noteRunWarnings(lines: readonly string[]): void {
  runNotes = [...lines];
}

/** What the reader asked this run to do and no call of it has done (58.0). */
let runNotDone: readonly AskedAction[] = [];
export function noteNotDone(actions: readonly AskedAction[]): void {
  runNotDone = actions;
}

/** How much of the document was read by an answer that says something is not in it, when that was not all (59.0, 60.0). */
let runCoverage: PageWiseMessageMetadata["coverage"] | null = null;
export function noteCoverage(coverage: typeof runCoverage): void {
  runCoverage = coverage;
}

/** The passage nearest to what this run's answer says the document does not have (58.0). */
let runClosest: ClosestPassage | null = null;
export function noteClosestPassage(passage: ClosestPassage | null): void {
  runClosest = passage;
}

/** What going on to the pages left would take, under an answer that had not read them (62.0). */
let runReadOn: PageWiseMessageMetadata["readOn"] | null = null;
export function noteReadOn(readOn: typeof runReadOn): void {
  runReadOn = readOn;
}

/** The assistant model's own calls beside the steps (62.0: the pages read before the first): the answer's cost has them. */
let side = { input: 0, output: 0 };
export function noteSideUsage(usage: { inputTokens?: number; outputTokens?: number } | undefined): void {
  side = { input: side.input + (usage?.inputTokens ?? 0), output: side.output + (usage?.outputTokens ?? 0) };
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
      side = { input: 0, output: 0 };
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
        const agentIn = (usage?.inputTokens ?? 0) + side.input;
        const agentOut = (usage?.outputTokens ?? 0) + side.output;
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
            (usage?.totalTokens !== undefined ? usage.totalTokens + side.input + side.output : agentIn + agentOut) + index.inputTokens + index.outputTokens,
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
          ...(runClosest ? { closest: runClosest } : {}),
          ...(runNotDone.length > 0 ? { notDone: [...runNotDone] } : {}),
          ...(runCoverage ? { coverage: runCoverage } : {}),
          ...(runCoverage && runReadOn ? { readOn: runReadOn } : {}),
          ...(runOpeningPages.length > 0 ? { openingPages: [...runOpeningPages] } : {}),
        };
      }

      return undefined;
    },
  };
}
