/**
 * How much of a model's context window a run spends, from
 * `ModelCapabilities.contextTokens` (capabilities.ts).
 */
import { OLLAMA_MIN_CONTEXT } from "./capabilities";

/**
 * Per-run page-text token budget, scaled by the context the model runs in:
 * at most a little over half of it for a small window, so what was read is
 * still there when the model answers.
 */
export function runTokenBudget(contextTokens: number): number {
  if (contextTokens >= 500_000) return 240_000;
  if (contextTokens >= 128_000) return 120_000;
  return Math.min(50_000, Math.floor(contextTokens * 0.55), roomToRead(contextTokens));
}

/** The instructions, the tools and what is said of the document, in tokens, rounded up. */
export const FIXED_PROMPT_TOKENS = 4_000;

/**
 * An answer's share of the window at most (53.0). Every request asked for room for 8,000 tokens; in a
 * 16k window that and three pages were more than it holds, and a strict server refused the request.
 */
export function outputRoom(contextTokens: number): number {
  return Math.max(1_000, Math.floor(contextTokens / 4));
}

/** What is left for pages beside the answer and the instructions. */
function roomToRead(contextTokens: number, reserve = outputRoom(contextTokens)): number {
  return Math.max(1_000, contextTokens - reserve - FIXED_PROMPT_TOKENS);
}

/** Until the provider's counts say how far the estimate is off: a page of figures is a third more than it says. */
const UNMEASURED_SHARE = 0.75;
/** After that, short of the share of the window past which the run cuts twice as deep (`keepTokensFor`). */
const MEASURED_SHARE = 0.95;

/**
 * Tool results a run keeps whole, in tokens (55.0): what is left of the window once the answer, the
 * instructions and `otherTokens` — the conversation, the question, what the run itself said — have theirs.
 * It was two fifths of the window at most: reviewing a whole document, a model with room for ninety
 * thousand tokens of its pages had half of them taken away before it wrote the answer.
 *
 * `reserve`: what is set aside for the answer (`outputReserve`), a quarter of the window unless it is known to be less.
 * `fixedTokens`: the instructions and tools as the provider counted them, where that is more than is set aside.
 */
export function runKeepRecentTokens(
  contextTokens: number,
  otherTokens: number,
  { fixedTokens = 0, measured = false, reserve }: { fixedTokens?: number; measured?: boolean; reserve?: number } = {},
): number {
  const room = roomToRead(contextTokens, reserve) - Math.max(0, fixedTokens - FIXED_PROMPT_TOKENS);
  // The conversation is an estimate as the pages are, so its error comes out of the same share.
  return Math.max(1_000, Math.floor(room * (measured ? MEASURED_SHARE : UNMEASURED_SHARE) - otherTokens));
}

/**
 * One line for the answer's notes when an Ollama window is too small to work in, or null. Since 54.0 a
 * model runs the window it is asked for, so what is left is its own limit or its Modelfile's.
 */
export function ollamaContextWarning(model: string, tokens: number): string | null {
  if (tokens >= OLLAMA_MIN_CONTEXT) return null;
  return (
    `context ollama — ${model.trim()} takes at most ${tokens} tokens at once, too few for the ` +
    `instructions and a page together. Choose a model with a larger window.`
  );
}
