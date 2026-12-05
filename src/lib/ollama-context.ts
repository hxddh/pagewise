import { resolveBaseURL } from "./llm-errors";
import { noteOllamaContext, OLLAMA_MIN_CONTEXT, ollamaContextOf } from "./model-capabilities";
import { modelFetch } from "./model-fetch";
import type { LlmSettings } from "./types";

const PROBE_TIMEOUT_MS = 1_500;

/** Ollama's own API root for an OpenAI-compatible base URL (`…/v1` → `…`). */
export function ollamaApiRoot(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** The running context of `model` in an `/api/ps` reply, if it is loaded. */
export function contextFromPs(body: unknown, model: string): number | undefined {
  const want = model.trim();
  const models = (body as { models?: unknown })?.models;
  if (!Array.isArray(models)) return undefined;
  for (const m of models as Array<Record<string, unknown>>) {
    const names = [m.name, m.model].filter((n): n is string => typeof n === "string");
    const hit = names.some((n) => n === want || n === `${want}:latest` || `${n}:latest` === want);
    if (hit && typeof m.context_length === "number") return m.context_length;
  }
  return undefined;
}

/**
 * Ask Ollama what window it runs the model in, and remember it (39.0). A model
 * that is not loaded yet says nothing; the run it loads it for still sizes for
 * the default, and the next run reads the real number. Never throws.
 */
export async function probeOllamaContext(settings: LlmSettings): Promise<number | undefined> {
  if (settings.provider !== "ollama") return undefined;
  try {
    const url = `${ollamaApiRoot(resolveBaseURL(settings))}/api/ps`;
    const res = await modelFetch(settings)(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!res.ok) return ollamaContextOf(settings.model);
    const tokens = contextFromPs(await res.json(), settings.model);
    if (tokens !== undefined) noteOllamaContext(settings.model, tokens);
  } catch {
    // An older Ollama, or none running: the run reports its own connection error.
  }
  return ollamaContextOf(settings.model);
}

/** One line for the answer's notes when the window is too small to work in, or null. */
export function ollamaContextWarning(model: string, tokens: number | undefined): string | null {
  if (tokens === undefined || tokens >= OLLAMA_MIN_CONTEXT) return null;
  return (
    `context ollama — ${model.trim()} runs with a ${tokens}-token window, too small for the ` +
    `instructions and a page together. Restart Ollama with OLLAMA_CONTEXT_LENGTH=32768.`
  );
}
