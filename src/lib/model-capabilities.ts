import type { ProviderId } from "./types";

export interface ModelCapabilities {
  vision: boolean;
  /** Supports OpenAI-style tool / function calling (required for PageWise agent). */
  tools: boolean;
}

function cap(vision: boolean, tools: boolean): ModelCapabilities {
  return { vision, tools };
}

/** Preset model capabilities (custom models: vision=false, tools=assumed true). */
/**
 * What a provider's own model catalog says about a model (v36): `undefined` for
 * anything it does not know. Registered by llm.ts, which already loads the
 * provider SDK; this module stays on the cold-boot path without it, and falls
 * back to the table and the name rules below until the catalog is there.
 */
export type ModelCatalog = (
  provider: ProviderId,
  model: string,
) => { vision?: boolean; tools?: boolean; reasoning?: boolean } | undefined;

let catalog: ModelCatalog | null = null;

export function registerModelCatalog(next: ModelCatalog | null): void {
  catalog = next;
}

function fromCatalog(provider: ProviderId, model: string) {
  return catalog?.(provider, model.trim()) ?? undefined;
}

export const MODEL_CAPABILITIES: Record<string, ModelCapabilities> = {
  "gpt-4o-mini": cap(true, true),
  "gpt-4o": cap(true, true),
  "gpt-4.1-mini": cap(true, true),
  "gpt-4.1": cap(true, true),
  "gpt-3.5-turbo": cap(false, true),
  "o1-mini": cap(false, true),
  "o3-mini": cap(false, true),
  "o4-mini": cap(true, true),
  "openai/o1-mini": cap(false, true),
  "openai/o3-mini": cap(false, true),
  "openai/o4-mini": cap(true, true),

  "deepseek-v4-flash": cap(false, true),
  "deepseek-v4-pro": cap(false, true),
  /** OpenRouter routes for DeepSeek V4 often lack tool-use endpoints. */
  "deepseek/deepseek-v4-flash": cap(false, false),
  "deepseek/deepseek-v4-pro": cap(false, false),

  "openai/gpt-4o-mini": cap(true, true),
  "openai/gpt-4o": cap(true, true),
  /** OpenRouter VL routes support vision but not reliable tool calling. */
  "qwen/qwen2.5-vl-72b-instruct": cap(true, false),
  "qwen/qwen2.5-vl-7b-instruct": cap(true, false),
  "google/gemini-2.5-flash-lite": cap(true, true),
  "google/gemini-2.5-flash": cap(true, true),
  "google/gemma-3-4b-it": cap(true, false),
  "google/gemma-4-31b-it": cap(true, true),
  "google/gemma-4": cap(true, true),
  "gemma-4": cap(true, true),
  gemma4: cap(true, true),
  "qwen/qwen3-vl-8b-instruct": cap(true, false),
  "anthropic/claude-3.5-sonnet": cap(true, true),

  // Tool-capable Ollama families (modern Ollama exposes OpenAI-style tool calling).
  "llama3.1": cap(false, true),
  "llama3.2": cap(false, true),
  "llama3.3": cap(false, true),
  "qwen2.5": cap(false, true),
  "qwen3": cap(false, true),
  mistral: cap(false, true),
  mixtral: cap(false, true),
  // Multimodal members of the families above (21.1.2): without their own
  // entry they matched "qwen3" / "mistral" by prefix and read as text-only.
  "qwen3-vl": cap(true, true),
  "mistral-small3.1": cap(true, true),
  "mistral-small3.2": cap(true, true),
  // Vision-first local families (no reliable tool calling).
  "llama3.2-vision": cap(true, false),
  "qwen2.5vl": cap(true, false),
  llava: cap(true, false),
  bakllava: cap(true, false),
  "minicpm-v": cap(true, false),
};

/** Strip an Ollama/OpenRouter tag suffix (":latest", ":7b", ":free") and lowercase. */
function normalizeModelId(model: string): string {
  const colon = model.indexOf(":");
  return (colon >= 0 ? model.slice(0, colon) : model).trim().toLowerCase();
}

/**
 * Resolve capabilities for a model id, tolerating tag suffixes and family variants.
 * Tries an exact match, then a tag-stripped match, then the longest known family whose
 * name prefixes the id (e.g. "qwen2.5-coder" -> "qwen2.5"). Returns undefined if unknown.
 */
function lookupCapabilities(model: string): ModelCapabilities | undefined {
  if (MODEL_CAPABILITIES[model]) return MODEL_CAPABILITIES[model];

  const normalized = normalizeModelId(model);
  if (MODEL_CAPABILITIES[normalized]) return MODEL_CAPABILITIES[normalized];

  let best: ModelCapabilities | undefined;
  let bestLen = -1;
  for (const key of Object.keys(MODEL_CAPABILITIES)) {
    if (normalized === key || normalized.startsWith(`${key}-`)) {
      if (key.length > bestLen) {
        best = MODEL_CAPABILITIES[key];
        bestLen = key.length;
      }
    }
  }
  return best;
}

/** True when the model id is in our capability table and marked non-vision. */
/**
 * Whether a scan model can be sent an image (22.0). A model known to be
 * text-only cannot; an unknown one (a custom endpoint) is given the benefit
 * of the doubt, as `isKnownNonVisionModel` always has.
 */
export function canSeeWith(model: string): boolean {
  return !!model.trim() && !isKnownNonVisionModel(model);
}

export function isKnownNonVisionModel(model: string): boolean {
  const known = lookupCapabilities(model);
  if (known === undefined || known.vision) return false;
  // A name that says it sees ("-vl", "-vision") is not taken for text-only
  // because a text-only family's name prefixes it (21.1.2): the gate this
  // feeds stops every image the reader's model could have read.
  const exact = MODEL_CAPABILITIES[model] ?? MODEL_CAPABILITIES[normalizeModelId(model)];
  return exact !== undefined || !looksLikeVisionModel(model);
}

/** Heuristic for unknown model ids that are likely multimodal. */
function looksLikeVisionModel(model: string): boolean {
  const m = normalizeModelId(model);
  return /(?:^|[-_/])(vl|vision|llava|bakllava|minicpm-v|pixtral|moondream|gemma)/.test(m);
}

/** Heuristic for unknown OpenRouter routes that likely support tool calling. */
function looksLikeToolModel(model: string): boolean {
  const m = normalizeModelId(model);
  if (looksLikeVisionModel(model) && /(?:^|[-_/])(vl|vision|llava|bakllava|minicpm-v)/.test(m)) {
    return false;
  }
  return /(?:gpt-4|gpt-5|gpt-3\.5|claude|gemini|gemma-?4|deepseek|mistral|mixtral|llama-3|llama3|llama-4|llama4|qwen2\.5(?!vl)|qwen3(?!-vl)|command-r|grok|kimi|glm|nova)/.test(
    m,
  );
}

export function isVisionModel(provider: ProviderId, model: string): boolean {
  const listed = fromCatalog(provider, model)?.vision;
  if (listed !== undefined) return listed;
  const known = lookupCapabilities(model);
  if (known) return known.vision;
  if (provider === "custom") return model.trim().length > 0;
  if (provider === "openai") return true;
  if (provider === "openrouter" || provider === "ollama") {
    return looksLikeVisionModel(model);
  }
  return false;
}

/** Whether a provider cannot accept AI SDK image parts (OpenRouter fixed in `@ai-sdk/openai@4`, 41.0; DeepSeek chat API is text-only). */
export function providerBreaksAgentImageAttachments(provider: ProviderId): boolean {
  return provider === "deepseek";
}

/**
 * Whether the agent may attach a page or boxed-region screenshot directly to the run.
 */
export function isAgentMultimodalModel(provider: ProviderId, model: string): boolean {
  if (providerBreaksAgentImageAttachments(provider)) return false;
  const listed = fromCatalog(provider, model);
  if (listed?.vision !== undefined && listed.tools !== undefined) return listed.vision && listed.tools;
  const known = lookupCapabilities(model);
  if (known) return known.vision && known.tools;
  if (provider === "openai") {
    // Every current OpenAI chat family sees (v36: gpt-6 was missing, and fell to "text only").
    return /(?:^|\/)gpt-(?:4o|4\.1|[5-9])/.test(model.toLowerCase());
  }
  if (provider === "openrouter") {
    return looksLikeVisionModel(model) && looksLikeToolModel(model);
  }
  return false;
}

export function isToolModel(provider: ProviderId, model: string): boolean {
  const listed = fromCatalog(provider, model)?.tools;
  if (listed !== undefined) return listed;
  const known = lookupCapabilities(model);
  if (known) return known.tools;
  if (provider === "openrouter") return looksLikeToolModel(model);
  if (provider === "ollama") return true;
  // Custom base URL: user explicitly configured the endpoint.
  return true;
}

/** Whether the assistant model can accept AI SDK `reasoning` (thinking mode). */
export function isThinkingCapableModel(provider: ProviderId, model: string): boolean {
  const m = normalizeModelId(model);
  if (!m) return false;
  if (/(?:^|[-_/])(?:non|no)-?thinking(?:$|[-_/:])/.test(m)) return false;
  const listed = fromCatalog(provider, model)?.reasoning;
  if (listed !== undefined) return listed;
  const slug = m.includes("/") ? m.slice(m.lastIndexOf("/") + 1) : m;
  if (/^(?:gpt-4o|gpt-4\.1|gpt-3\.5|llama-?3\.[123])(?:$|[-_.])/.test(slug)) return false;
  if (provider === "deepseek" || slug.startsWith("deepseek") || m.startsWith("deepseek/")) return true;
  if (/^(?:o1|o3|o4)(?:$|[-_.])/.test(slug)) return true;
  if (/^gpt-[5-9](?:$|[-_.])/.test(slug)) return true;
  if (/^(?:qwen3|qwq)(?:$|[-_.:])/.test(slug)) return true;
  if (/^claude-(?:3[-.]7|sonnet-4|opus-4|haiku-4\.5|4)/.test(slug)) return true;
  if (/^gemini-(?:2\.5|3)(?:$|[-_.])/.test(slug)) return true;
  return /(?:^|[-_/])(?:r1|reasoner|thinking)(?:$|[-_/:0-9])/.test(m);
}

/** Approximate context window in tokens for budget and compaction sizing. */
export function modelContextTokens(provider: ProviderId, model: string): number {
  if (provider === "ollama") return 32_768;
  const m = normalizeModelId(model);
  const slug = m.includes("/") ? m.slice(m.lastIndexOf("/") + 1) : m;
  if (/^gemini-(?:1\.5|2|3)/.test(slug) || /^gpt-4\.1/.test(slug)) return 1_000_000;
  // gpt-6 and later: the catalog gives no window size; at least gpt-5's, not the 32k fallback (v36).
  if (/^(?:gpt-[5-9]|o1|o3|o4|claude)/.test(slug)) return 200_000;
  if (
    provider === "deepseek" ||
    /^(?:gpt-4o|deepseek|qwen|qwq|gemma-?[34]|llama-?[34]|grok|kimi|glm-4|mistral-(?:large|small3))/.test(slug)
  ) {
    return 128_000;
  }
  return 32_768;
}

/**
 * Tool results a run keeps whole, in estimated tokens: two fifths of the model's context (v33).
 * Pages read in a run stay readable — quotable verbatim — until the context is genuinely
 * filling; a 200k model kept only ~18k tokens of them before, and re-read the rest.
 */
export function runKeepRecentTokens(provider: ProviderId, model: string): number {
  return Math.floor(runContextTokens(provider, model) * 0.4);
}

/**
 * The context Ollama is asked to give a local model (`llm.ts` sends it as
 * `num_ctx`). A local model runs in that, not in its advertised window.
 */
export const OLLAMA_NUM_CTX = 32_768;

/**
 * The window Ollama really runs each model in, from its `/api/ps` (39.0).
 *
 * Ollama's OpenAI-compatible endpoint ignores the `num_ctx` above: the server
 * runs a model in its own default (often 4,096 tokens) unless it was started
 * with OLLAMA_CONTEXT_LENGTH. The app sized its reading for 32k, and the
 * prompt was cut from the front, instructions first, with nothing saying so.
 */
const ollamaContext = new Map<string, number>();

export function noteOllamaContext(model: string, tokens: number): void {
  if (Number.isFinite(tokens) && tokens > 0) ollamaContext.set(model.trim().toLowerCase(), Math.floor(tokens));
}

export function clearOllamaContext(model: string): void {
  ollamaContext.delete(model.trim().toLowerCase());
}

export function ollamaContextOf(model: string): number | undefined {
  return ollamaContext.get(model.trim().toLowerCase());
}

/** Below this the instructions, the tools and a page do not fit together. */
export const OLLAMA_MIN_CONTEXT = 16_384;

/** The window a run really works in: the model's, or what Ollama runs it in. */
export function runContextTokens(provider: ProviderId, model: string): number {
  if (provider !== "ollama") return modelContextTokens(provider, model);
  return ollamaContextOf(model) ?? OLLAMA_NUM_CTX;
}

/**
 * Per-run page-text token budget scaled by model context window. Until 38.0 a
 * local model was given 50k tokens of reading in a 32k context: what it read
 * past the first half was gone before it answered. Now at most a little over
 * half of the context it actually runs in.
 */
export function runTokenBudget(provider: ProviderId, model: string): number {
  const ctx = runContextTokens(provider, model);
  if (ctx >= 500_000) return 240_000;
  if (ctx >= 128_000) return 120_000;
  return Math.min(50_000, Math.floor(ctx * 0.55));
}
