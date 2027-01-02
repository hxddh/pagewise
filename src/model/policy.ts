/**
 * What each call sends, per role (docs/MODEL-CONFIG.md, "Call options"):
 * the reasoning level, the output limit and the provider options. Sampling is
 * never sent. Retries and timeouts stay with the callers (`streamRetries: 1`
 * and `AGENT_TIMEOUT` for the assistant; the SDK's `maxRetries` and a 60 s
 * `timeout` for vision and quick calls, `SIDE_CALL_TIMEOUT_MS`).
 */
import type { SharedV4ProviderOptions } from "@ai-sdk/provider";
import {
  supportsCacheRetention,
  supportsPromptCacheOptions,
  supportsReasoningSummary,
  usesResponsesApi,
} from "./capabilities";
import { outputRoom } from "./context";
import { providerOptionsKey, reasoningSummaryWasRefused } from "./registry";
import { REASONING_ORDER, type ReasoningChoice, type ReasoningEffort, type ResolvedRole, type Verbosity } from "./types";

export const ASSISTANT_MAX_OUTPUT_TOKENS = 8_000;
/**
 * The same with room to think (54.0): a model's thinking counts against the limit, and at a high level can
 * be four fifths of it. Only where the model's own limit is known to allow it: a larger one is refused.
 */
export const ASSISTANT_MAX_OUTPUT_TOKENS_THINKING = 32_000;
/**
 * A scanned page is transcribed whole: a dense page, CJK above all, can run to
 * a few thousand tokens before any reasoning, so it gets the assistant's room.
 */
export const VISION_MAX_OUTPUT_TOKENS = 8_000;
export const QUICK_MAX_OUTPUT_TOKENS = 300;
export const QUICK_MAX_OUTPUT_TOKENS_REASONING = 1_200;
/** The deadline of one vision or quick call. */
export const SIDE_CALL_TIMEOUT_MS = 60_000;

/** The options one call sends. */
export interface CallOptions {
  reasoning?: ReasoningEffort;
  maxOutputTokens: number;
  providerOptions?: SharedV4ProviderOptions;
}

const rank = (e: ReasoningEffort) => REASONING_ORDER.indexOf(e);

/**
 * `want`, clamped to what the model accepts (`efforts`, weakest first);
 * undefined when it accepts no reasoning setting. "none" is only given for
 * "none"; any other wish takes the strongest listed level at or below it,
 * else the weakest above it.
 */
export function clampEffort(want: ReasoningEffort, efforts: readonly ReasoningEffort[]): ReasoningEffort | undefined {
  if (efforts.length === 0) return undefined;
  if (efforts.includes(want)) return want;
  if (want === "none") return efforts[0];
  const levels = efforts.filter((e) => e !== "none");
  if (levels.length === 0) return efforts[0];
  const below = levels.filter((e) => rank(e) <= rank(want));
  return below.length > 0 ? below[below.length - 1] : levels[0];
}

/** The weakest level the model takes, optionally skipping "none". */
function weakest(efforts: readonly ReasoningEffort[], skipNone: boolean): ReasoningEffort | undefined {
  return (skipNone ? efforts.filter((e) => e !== "none") : efforts)[0];
}

/** Where the assistant's run is, for the `auto` reasoning choice. */
export interface StepState {
  /** The run's last step, where it must answer. */
  finalStep: boolean;
  /** The run has document content in hand (an attached page, a read, a look, a steer). */
  hasEvidence: boolean;
}

/**
 * The assistant's reasoning for one step. `auto`: `low` on blind early steps
 * (search and outline before anything was read), the model's strongest level
 * up to `high` once evidence exists or on the last step. A chosen level is
 * sent on every step. Always clamped; undefined when the model takes none.
 */
export function assistantReasoning(
  role: Pick<ResolvedRole, "capabilities">,
  choice: ReasoningChoice,
  step: StepState,
): ReasoningEffort | undefined {
  const efforts = role.capabilities.reasoningEfforts;
  if (efforts.length === 0) return undefined;
  if (choice !== "auto") return clampEffort(choice, efforts);
  return clampEffort(step.finalStep || step.hasEvidence ? "high" : "low", efforts);
}

/** Whether a call thinks: a level other than "none", or nothing sent to a model that thinks by default. */
function thinks(role: Pick<ResolvedRole, "capabilities">, reasoning: ReasoningEffort | undefined): boolean {
  return reasoning === undefined ? role.capabilities.reasoningDefaultOn : reasoning !== "none";
}

/**
 * Provider options by kind:
 * - OpenAI Responses: `store: false` (OpenAI keeps nothing), a reasoning
 *   summary for the assistant where the model gives one (`null` otherwise, as
 *   the SDK asks for a detailed one by default), the document's prompt-cache key
 *   (24-hour retention where the catalog lists it), `textVerbosity`.
 * - DeepSeek: `thinking: { type: "disabled" }` when the reasoning is "none".
 * - OpenAI-compatible family: `textVerbosity` where the model takes it.
 */
export function providerOptionsFor(
  role: Pick<ResolvedRole, "role" | "connection" | "model" | "capabilities">,
  reasoning: ReasoningEffort | undefined,
  extra: { promptCacheKey?: string; verbosity?: Verbosity } = {},
): SharedV4ProviderOptions | undefined {
  const { connection, model, capabilities } = role;
  const verbosity = extra.verbosity && extra.verbosity !== "auto" && capabilities.verbosity ? extra.verbosity : undefined;
  if (connection.kind === "openai") {
    if (!usesResponsesApi(connection, model)) return undefined;
    const openai: Record<string, string | boolean | null> = { store: false };
    if (reasoning !== undefined && reasoning !== "none") {
      openai.reasoningSummary =
        role.role === "assistant" && !reasoningSummaryWasRefused() && supportsReasoningSummary(connection, model) ? "auto" : null;
    }
    if (extra.promptCacheKey) {
      openai.promptCacheKey = extra.promptCacheKey;
      if (supportsCacheRetention(connection, model)) openai.promptCacheRetention = "24h";
    }
    if (verbosity) openai.textVerbosity = verbosity;
    return { openai };
  }
  if (connection.kind === "deepseek") {
    return reasoning === "none" ? { deepseek: { thinking: { type: "disabled" } } } : undefined;
  }
  return verbosity ? { [providerOptionsKey(connection)]: { textVerbosity: verbosity } } : undefined;
}

/** The assistant's options for one step (or the whole call, with `step` at its end). */
export function assistantCallOptions(
  role: ResolvedRole,
  choice: ReasoningChoice,
  verbosity: Verbosity,
  step: StepState,
  extra: { promptCacheKey?: string } = {},
): CallOptions {
  const reasoning = assistantReasoning(role, choice, step);
  const roomy = thinks(role, reasoning) && (role.capabilities.maxOutputTokens !== null || role.connection.kind === "ollama");
  const max = roomy ? ASSISTANT_MAX_OUTPUT_TOKENS_THINKING : ASSISTANT_MAX_OUTPUT_TOKENS;
  return {
    ...(reasoning !== undefined ? { reasoning } : {}),
    maxOutputTokens: Math.min(cappedOutput(role, max), outputRoom(role.capabilities.contextTokens)),
    providerOptions: providerOptionsFor(role, reasoning, { ...extra, verbosity }),
  };
}

/**
 * What a run sets aside of the window for the answer (56.0): what it asks for. It was a quarter of the window
 * whatever was asked, so at 128k a review gave up 24,000 tokens of pages for an answer of 8,000 at most.
 * A model that thinks keeps the larger share: not every server counts its thinking in what was asked for.
 */
export function outputReserve(role: ResolvedRole, call: Pick<CallOptions, "maxOutputTokens" | "reasoning">): number {
  const asked = Math.min(call.maxOutputTokens, outputRoom(role.capabilities.contextTokens));
  if (!thinks(role, call.reasoning)) return asked;
  return Math.max(asked, Math.min(ASSISTANT_MAX_OUTPUT_TOKENS_THINKING, outputRoom(role.capabilities.contextTokens)));
}

/** `max`, or the model's own output limit when that is lower. */
function cappedOutput(role: ResolvedRole, max: number): number {
  const limit = role.capabilities.maxOutputTokens;
  return limit !== null && limit > 0 ? Math.min(limit, max) : max;
}

/** A scan or a figure read: the weakest non-"none" level, or nothing. */
export function visionCallOptions(role: ResolvedRole): CallOptions {
  const reasoning = weakest(role.capabilities.reasoningEfforts, true);
  return {
    ...(reasoning !== undefined ? { reasoning } : {}),
    maxOutputTokens: cappedOutput(role, VISION_MAX_OUTPUT_TOKENS),
    providerOptions: providerOptionsFor(role, reasoning),
  };
}

/**
 * A short side call (a section summary): the weakest level, "none" when offered. `room`: what a longer one asks for, and
 * what it does of a model that thinks, as far as the model's own limit and window go (62.0).
 */
export function quickCallOptions(role: ResolvedRole, room?: { plain: number; thinking: number }): CallOptions {
  const reasoning = weakest(role.capabilities.reasoningEfforts, false);
  // A few local models think whatever they are asked, and need the room to get to their answer.
  const mayThink = thinks(role, reasoning) || (role.connection.kind === "ollama" && reasoning !== undefined);
  return {
    ...(reasoning !== undefined ? { reasoning } : {}),
    maxOutputTokens: room
      ? Math.min(cappedOutput(role, mayThink ? room.thinking : room.plain), outputRoom(role.capabilities.contextTokens))
      : mayThink
        ? QUICK_MAX_OUTPUT_TOKENS_REASONING
        : QUICK_MAX_OUTPUT_TOKENS,
    providerOptions: providerOptionsFor(role, reasoning),
  };
}

/**
 * The system prompt's explicit cache breakpoint, an OpenAI Chat Completions
 * option for models whose catalog entry takes prompt-cache options. On the
 * Responses API the prefix is cached without one.
 */
export function systemCacheOptions(role: Pick<ResolvedRole, "connection" | "model">): SharedV4ProviderOptions | undefined {
  const { connection, model } = role;
  if (connection.kind !== "openai" || usesResponsesApi(connection, model)) return undefined;
  return supportsPromptCacheOptions(connection, model) ? { openai: { promptCacheBreakpoint: { mode: "explicit" } } } : undefined;
}

/**
 * A prompt-cache key for one document: a local hash of the document's content
 * fingerprint (`file-identity.ts`), so every conversation about the same file
 * lands on the same cache shard. Never the path or the name — the key leaves
 * the machine. Undefined when the document has no fingerprint.
 */
export function promptCacheKeyFor(identity: string | null | undefined): string | undefined {
  if (!identity) return undefined;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < identity.length; i += 1) {
    const c = identity.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    h2 = (h2 ^ (h2 >>> 15)) >>> 0;
  }
  return `pw-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
