/**
 * What each answer's footer reports about the call (docs/MODEL-CONFIG.md,
 * "What the reader sees"): the model that answered, tokens in and out with
 * cache reads and reasoning tokens apart, why it finished, and the settings the
 * provider said it ignored. Pure extraction from the SDK's own results
 * (`totalUsage`, `finishReason`, `warnings`, `response.modelId`);
 * `message-metadata.ts` stores it on the message.
 */

/** The SDK's usage shape, as far as PageWise reads it (AI SDK 7 `LanguageModelUsage`). */
export interface UsageLike {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  outputTokenDetails?: { reasoningTokens?: number };
}

/** A warning as the SDK reports it (`CallWarning`). */
export interface WarningLike {
  type?: string;
  feature?: string;
  details?: string;
  message?: string;
}

/** One answer's usage, for the footer. Absent fields were not reported. */
export interface AnswerUsage {
  /** The model id the provider says answered (`response.modelId`). */
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Input tokens served from the provider's prompt cache. */
  cacheReadTokens?: number;
  /** Output tokens spent on reasoning. */
  reasoningTokens?: number;
  /** `"length"`: the answer was cut at the output limit. */
  finishReason?: string;
  /** Settings the provider ignored, one line each ("reasoning — …"). */
  unsupported?: string[];
}

const count = (n: unknown): number | undefined => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined);

/** The token fields of a `totalUsage`. */
export function tokensOf(usage: UsageLike | undefined): Pick<AnswerUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "reasoningTokens"> {
  if (!usage) return {};
  const out: Pick<AnswerUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "reasoningTokens"> = {};
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  const cache = count(usage.inputTokenDetails?.cacheReadTokens);
  const reasoning = count(usage.outputTokenDetails?.reasoningTokens);
  if (input !== undefined) out.inputTokens = input;
  if (output !== undefined) out.outputTokens = output;
  if (cache !== undefined && cache > 0) out.cacheReadTokens = cache;
  if (reasoning !== undefined && reasoning > 0) out.reasoningTokens = reasoning;
  return out;
}

/** One line per `unsupported` warning: what was ignored, and what the provider said. */
export function unsupportedLines(warnings: readonly WarningLike[] | undefined): string[] {
  const lines: string[] = [];
  for (const w of warnings ?? []) {
    if (w?.type !== "unsupported") continue;
    const head = w.feature ?? "setting";
    const said = w.details ?? w.message;
    const line = said ? `${head} — ${said}` : head;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

/**
 * Collects one answer's usage across its steps: warnings from every step,
 * the last step's model id, and the run's totals and finish reason at the end.
 */
export function createAnswerUsageCollector(): {
  reset(): void;
  /** A step ended (`onStepEnd`, or a `finish-step` stream part). */
  step(event: { warnings?: readonly WarningLike[]; response?: { modelId?: string } }): void;
  /** The run ended (the `finish` stream part). */
  finish(event: { totalUsage?: UsageLike; finishReason?: string }): AnswerUsage;
  /** What is known so far. */
  snapshot(): AnswerUsage;
} {
  let modelId: string | undefined;
  let unsupported: string[] = [];
  let last: AnswerUsage = {};
  const snapshot = (): AnswerUsage => ({
    ...last,
    ...(modelId ? { modelId } : {}),
    ...(unsupported.length > 0 ? { unsupported: [...unsupported] } : {}),
  });
  return {
    reset() {
      modelId = undefined;
      unsupported = [];
      last = {};
    },
    step(event) {
      const id = event.response?.modelId;
      if (typeof id === "string" && id.trim()) modelId = id.trim();
      for (const line of unsupportedLines(event.warnings)) if (!unsupported.includes(line)) unsupported.push(line);
    },
    finish(event) {
      last = {
        ...tokensOf(event.totalUsage),
        ...(event.finishReason ? { finishReason: event.finishReason } : {}),
      };
      return snapshot();
    },
    snapshot,
  };
}
