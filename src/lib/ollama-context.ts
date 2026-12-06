import { resolveBaseURL } from "./llm-errors";
import { clearOllamaContext, noteOllamaContext, OLLAMA_MIN_CONTEXT, ollamaContextOf } from "./model-capabilities";
import { modelFetch } from "./model-fetch";
import type { LlmSettings } from "./types";

const PROBE_TIMEOUT_MS = 1_500;

/** Ollama's own API root for an OpenAI-compatible base URL (`…/v1` → `…`). */
export function ollamaApiRoot(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

/** The running context of `model` in an `/api/ps` reply, if it is loaded. */
export function contextFromPs(body: unknown, model: string): number | undefined {
  const want = model.trim().toLowerCase();
  const models = (body as { models?: unknown })?.models;
  if (!Array.isArray(models)) return undefined;
  for (const m of models as Array<Record<string, unknown>>) {
    const names = [m.name, m.model]
      .filter((n): n is string => typeof n === "string")
      .map((n) => n.trim().toLowerCase());
    const hit = names.some((n) => n === want || n === `${want}:latest` || `${n}:latest` === want);
    if (hit && typeof m.context_length === "number") return m.context_length;
  }
  return undefined;
}

/** Explicit `num_ctx` configured in a Modelfile (`parameters` string from `/api/show`), if any. */
export function contextFromShow(body: unknown): number | undefined {
  if (!body || typeof body !== "object") return undefined;
  const params = (body as { parameters?: unknown }).parameters;
  if (typeof params === "string") {
    const m = /^\s*num_ctx\s+(\d+)\b/im.exec(params);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/**
 * Ask Ollama what window it runs the model in, and remember it (39.0/40.0).
 * Checks `/api/ps` first; when the model is unloaded (cold start or after an
 * Ollama restart), clears any stale cached value and checks `/api/show` for a
 * Modelfile `num_ctx`. Never throws.
 */
export async function probeOllamaContext(
  settings: LlmSettings,
  abortSignal?: AbortSignal,
): Promise<number | undefined> {
  if (settings.provider !== "ollama" || abortSignal?.aborted) return undefined;
  const root = ollamaApiRoot(resolveBaseURL(settings));
  const fetcher = modelFetch(settings);
  const probeSignal = () =>
    abortSignal ? AbortSignal.any([AbortSignal.timeout(PROBE_TIMEOUT_MS), abortSignal]) : AbortSignal.timeout(PROBE_TIMEOUT_MS);
  try {
    const res = await fetcher(`${root}/api/ps`, { signal: probeSignal() });
    if (!res.ok) return ollamaContextOf(settings.model);
    const tokens = contextFromPs(await res.json(), settings.model);
    if (tokens !== undefined) {
      noteOllamaContext(settings.model, tokens);
      return tokens;
    }
    // Model is not currently loaded (e.g. cold start or Ollama just restarted with a new
    // OLLAMA_CONTEXT_LENGTH): drop any stale cached window before checking `/api/show`.
    clearOllamaContext(settings.model);
    const showRes = await fetcher(`${root}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: settings.model.trim() }),
      signal: probeSignal(),
    });
    if (showRes.ok) {
      const showTokens = contextFromShow(await showRes.json());
      if (showTokens !== undefined) {
        noteOllamaContext(settings.model, showTokens);
        return showTokens;
      }
    }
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
