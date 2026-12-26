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
const FIXED_PROMPT_TOKENS = 4_000;

/**
 * An answer's share of the window at most (53.0). Every request asked for room for 8,000 tokens; in a
 * 16k window that and three pages were more than it holds, and a strict server refused the request.
 */
export function outputRoom(contextTokens: number): number {
  return Math.max(1_000, Math.floor(contextTokens / 4));
}

/** What is left for pages beside the answer and the instructions. */
function roomToRead(contextTokens: number): number {
  return Math.max(1_000, contextTokens - outputRoom(contextTokens) - FIXED_PROMPT_TOKENS);
}

/**
 * Tool results a run keeps whole, in estimated tokens: two fifths of the
 * model's context. Pages read in a run stay quotable until the context is
 * genuinely filling.
 */
export function runKeepRecentTokens(contextTokens: number): number {
  // Less in a small window, where the conversation before it needs its share too (history-window.ts).
  return Math.min(Math.floor(contextTokens * 0.4), Math.max(1_000, roomToRead(contextTokens) - Math.floor(contextTokens * 0.2)));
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
