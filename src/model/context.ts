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
  return Math.min(50_000, Math.floor(contextTokens * 0.55));
}

/**
 * Tool results a run keeps whole, in estimated tokens: two fifths of the
 * model's context. Pages read in a run stay quotable until the context is
 * genuinely filling.
 */
export function runKeepRecentTokens(contextTokens: number): number {
  return Math.floor(contextTokens * 0.4);
}

/** One line for the answer's notes when an Ollama window is too small to work in, or null. */
export function ollamaContextWarning(model: string, tokens: number | undefined): string | null {
  if (tokens === undefined || tokens >= OLLAMA_MIN_CONTEXT) return null;
  return (
    `context ollama — ${model.trim()} runs with a ${tokens}-token window, too small for the ` +
    `instructions and a page together. Restart Ollama with OLLAMA_CONTEXT_LENGTH=32768.`
  );
}
