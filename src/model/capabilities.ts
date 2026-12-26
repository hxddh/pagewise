/**
 * What PageWise knows about one model on one connection, and where each answer
 * came from (docs/MODEL-CONFIG.md, "Capabilities"). Each field takes the first
 * source that answers:
 *
 *   1. the SDK's catalog (`openaiModelCapabilities`, `deepSeekModelCapabilities`);
 *   2. OpenRouter's `/models` metadata;
 *   3. Ollama's `/api/show` (and `/api/ps` for the running window);
 *   4. what the reader declared for an `openai-compatible` endpoint;
 *   5. a small table of context windows and output limits (openai, deepseek);
 *   6. the default.
 *
 * Nothing is guessed from a model's name. `resolveCapabilities` answers from
 * what is cached this session; `ensureCapabilities` fetches what it needs first.
 */
import { deepSeekCatalogEntry, loadCatalogs, openaiCatalogEntry } from "./catalogs";
import {
  cachedOllamaRunningContext,
  cachedOllamaShow,
  fetchOllamaPs,
  fetchOllamaShow,
  listModels,
  ollamaPsAsked,
  openRouterListed,
  openRouterModelInfo,
  type OpenRouterModelInfo,
} from "./discovery";
import {
  REASONING_ORDER,
  type CapabilitySource,
  type Connection,
  type ModelCapabilities,
  type ReasoningEffort,
} from "./types";

/** The default context window when no source states one. */
export const DEFAULT_CONTEXT_TOKENS = 32_768;

/**
 * The window Ollama is asked to run a model in (`num_ctx`, ollama-chat.ts) when
 * its Modelfile sets none and it is not loaded in a larger one.
 */
export const OLLAMA_NUM_CTX = 32_768;

/** Below this the instructions, the tools and a page do not fit together. */
export const OLLAMA_MIN_CONTEXT = 16_384;

/**
 * Context windows and output limits the catalogs do not carry, for openai and
 * deepseek connections only. Keyed by the exact model id (a dated snapshot,
 * `gpt-4o-2024-08-06`, reads its base id's line).
 *
 * Sources, read 2026-12-11:
 * - OpenAI: developers.openai.com/api/docs/models/<id> ("context window",
 *   "max output tokens").
 * - DeepSeek: api-docs.deepseek.com/quick_start/pricing ("CONTEXT LENGTH 1M",
 *   "MAX OUTPUT MAXIMUM: 384K"; deepseek-v4-flash is the flash alias).
 */
const LIMITS: Partial<Record<"openai" | "deepseek", Record<string, readonly [context: number, output: number]>>> = {
  openai: {
    "gpt-6.2-astra": [1_050_000, 128_000],
    "gpt-6.2-sol": [1_050_000, 128_000],
    "gpt-6.1-sol": [1_050_000, 128_000],
    "gpt-6.1-terra": [1_050_000, 128_000],
    "gpt-6-astra": [1_050_000, 128_000],
    "gpt-6-luna": [1_050_000, 128_000],
    "gpt-6-sol": [1_050_000, 128_000],
    "gpt-5.6": [1_050_000, 128_000],
    "gpt-5.6-luna": [1_050_000, 128_000],
    "gpt-5.6-sol": [1_050_000, 128_000],
    "gpt-5.6-terra": [1_050_000, 128_000],
    "gpt-5.5": [1_050_000, 128_000],
    "gpt-5.4": [1_050_000, 128_000],
    "gpt-5.4-pro": [1_050_000, 128_000],
    "gpt-5.4-mini": [400_000, 128_000],
    "gpt-5.4-nano": [400_000, 128_000],
    "gpt-5.2": [400_000, 128_000],
    "gpt-5.1": [400_000, 128_000],
    "gpt-5": [400_000, 128_000],
    "gpt-5-mini": [400_000, 128_000],
    "gpt-5-nano": [400_000, 128_000],
    "gpt-4.1": [1_047_576, 32_768],
    "gpt-4.1-mini": [1_047_576, 32_768],
    "gpt-4.1-nano": [1_047_576, 32_768],
    "gpt-4o": [128_000, 16_384],
    "gpt-4o-mini": [128_000, 16_384],
    o1: [200_000, 100_000],
    o3: [200_000, 100_000],
    "o3-mini": [200_000, 100_000],
    "o4-mini": [200_000, 100_000],
    "gpt-3.5-turbo": [16_385, 4_096],
  },
  deepseek: {
    "deepseek-flash": [1_000_000, 384_000],
    "deepseek-v4-flash": [1_000_000, 384_000],
    "deepseek-v4-pro": [1_000_000, 384_000],
  },
};

function tableLimits(connection: Pick<Connection, "kind">, model: string): readonly [number, number] | undefined {
  if (connection.kind !== "openai" && connection.kind !== "deepseek") return undefined;
  const table = LIMITS[connection.kind];
  const id = model.trim();
  return table?.[id] ?? table?.[id.replace(/-\d{4}-\d{2}-\d{2}$/, "")];
}

const definite = (v: unknown): boolean | undefined => (v === true ? true : v === false ? false : undefined);

const efforts = (list: readonly unknown[] | undefined): ReasoningEffort[] =>
  REASONING_ORDER.filter((e) => (list ?? []).includes(e));

/** Whether this connection uses OpenAI's Responses API: an `openai` connection to api.openai.com. */
export function usesResponsesApi(connection: Pick<Connection, "kind" | "baseURL">, model: string): boolean {
  if (connection.kind !== "openai") return false;
  try {
    if (new URL(connection.baseURL).hostname !== "api.openai.com") return false;
  } catch {
    return false;
  }
  // Models OpenAI serves on Chat Completions only, as the catalog lists them.
  const endpoints = openaiCatalogEntry(model.trim())?.endpoints as Record<string, unknown> | undefined;
  return !(endpoints && !endpoints.responses && endpoints.chat);
}

type CatalogLanguage = {
  inputs?: { image?: unknown };
  tools?: { usage?: unknown };
  reasoning?: { support?: unknown; efforts?: readonly unknown[]; configurable?: unknown; enabledByDefault?: unknown };
  promptCache?: { retention?: unknown; options?: unknown };
};

/** The OpenAI catalog's entry for the endpoint this connection will call. */
export function openAiCatalog(connection: Pick<Connection, "kind" | "baseURL">, model: string): {
  language: CatalogLanguage;
  providerOptions?: Record<string, { support?: unknown }>;
} | undefined {
  const endpoints = openaiCatalogEntry(model.trim())?.endpoints as
    | Record<string, { operation?: string; capabilities?: CatalogLanguage; providerOptions?: Record<string, { support?: unknown }> }>
    | undefined;
  if (!endpoints) return undefined;
  const entry = usesResponsesApi(connection, model) ? endpoints.responses : endpoints.chat;
  if (!entry || entry.operation !== "language" || !entry.capabilities) return undefined;
  return { language: entry.capabilities, providerOptions: entry.providerOptions };
}

function deepSeekCatalog(model: string): CatalogLanguage | undefined {
  const endpoints = deepSeekCatalogEntry(model.trim())?.endpoints as Record<string, { capabilities?: CatalogLanguage }> | undefined;
  return endpoints?.chat?.capabilities;
}

/** Whether OpenAI's catalog says the model keeps a prompt cache 24 hours on this endpoint. */
export function supportsCacheRetention(connection: Pick<Connection, "kind" | "baseURL">, model: string): boolean {
  return openAiCatalog(connection, model)?.language.promptCache?.retention === true;
}

/** Whether OpenAI's catalog says the model takes explicit prompt-cache options (breakpoints). */
export function supportsPromptCacheOptions(connection: Pick<Connection, "kind" | "baseURL">, model: string): boolean {
  return openAiCatalog(connection, model)?.language.promptCache?.options === true;
}

/** Whether the catalog says the model gives reasoning summaries (OpenAI Responses). */
export function supportsReasoningSummary(connection: Pick<Connection, "kind" | "baseURL">, model: string): boolean {
  return openAiCatalog(connection, model)?.providerOptions?.reasoningSummary?.support === true;
}

/**
 * The window a model is run in, which is the one every request asks for (54.0): the Modelfile's `num_ctx`;
 * one it is loaded in already that is larger than what would be asked, as asking for less reloads it; else
 * `OLLAMA_NUM_CTX`, capped by the model's own.
 */
export function ollamaWindow(connectionId: string, model: string): number {
  const show = cachedOllamaShow(connectionId, model);
  const param = typeof show?.parameters === "string" ? /^\s*num_ctx\s+(\d+)\b/im.exec(show.parameters) : null;
  if (param) return Number(param[1]);
  const own = Object.entries(show?.model_info ?? {}).find(([k, v]) => k.endsWith(".context_length") && typeof v === "number");
  return Math.min(Math.max(OLLAMA_NUM_CTX, cachedOllamaRunningContext(connectionId, model) ?? 0), (own?.[1] as number | undefined) ?? Infinity);
}

function base(): ModelCapabilities {
  return {
    vision: false,
    tools: true,
    reasoningEfforts: [],
    reasoningDefaultOn: false,
    verbosity: false,
    contextTokens: DEFAULT_CONTEXT_TOKENS,
    maxOutputTokens: null,
    sources: { vision: "default", tools: "default", reasoning: "default", context: "default" },
  };
}

/** OpenRouter's effort levels, for a model that takes reasoning and does not say which (it fits the level to the model). */
const OPENROUTER_EFFORTS: ReasoningEffort[] = ["low", "medium", "high"];

/** The levels OpenRouter lists for a model (54.0), weakest first: "medium" was sent to models that take low, high and max. */
function openRouterEfforts(listed: string[] | null | undefined): ReasoningEffort[] {
  const known = REASONING_ORDER.filter((e) => listed?.includes(e));
  return known.length > 0 ? known : [...OPENROUTER_EFFORTS];
}
/** Ollama's thinking levels on its OpenAI-compatible endpoint, for a model with the `thinking` capability. */
// "none" first (51.0): a short side call at "low" thought for 26 s and 580 tokens over six sentences, and at "none" answered them in one.
const OLLAMA_EFFORTS: ReasoningEffort[] = ["none", "low", "medium", "high"];

/** Capabilities from what is cached this session. Synchronous; see `ensureCapabilities`. */
export function resolveCapabilities(connection: Connection, model: string): ModelCapabilities {
  const caps = base();
  const id = model.trim();
  const set = <K extends "vision" | "tools">(field: K, value: boolean | undefined, source: CapabilitySource) => {
    if (value === undefined || caps.sources[field] !== "default") return;
    caps[field] = value;
    caps.sources[field] = source;
  };

  // 1. SDK catalogs.
  if (connection.kind === "openai") {
    const entry = openAiCatalog(connection, id);
    if (entry) {
      const { language, providerOptions } = entry;
      set("vision", definite(language.inputs?.image), "catalog");
      set("tools", definite(language.tools?.usage), "catalog");
      const support = definite(language.reasoning?.support);
      if (support !== undefined) {
        caps.reasoningEfforts = support ? efforts(language.reasoning?.efforts) : [];
        caps.sources.reasoning = "catalog";
      }
      caps.verbosity = usesResponsesApi(connection, id) && providerOptions?.textVerbosity?.support === true;
    }
  } else if (connection.kind === "deepseek") {
    const language = deepSeekCatalog(id);
    if (language) {
      set("vision", definite(language.inputs?.image), "catalog");
      set("tools", definite(language.tools?.usage), "catalog");
      if (definite(language.reasoning?.support) !== undefined) {
        const listed = language.reasoning?.support === true ? efforts(language.reasoning?.efforts) : [];
        // `configurable`: thinking can be turned off (`thinking: { type: "disabled" }`), which is "none".
        caps.reasoningEfforts =
          language.reasoning?.configurable === true && listed.length > 0 && !listed.includes("none") ? ["none", ...listed] : listed;
        caps.reasoningDefaultOn = language.reasoning?.enabledByDefault === true;
        caps.sources.reasoning = "catalog";
      }
    }
  }

  // 2. OpenRouter.
  if (connection.kind === "openrouter") {
    const info: OpenRouterModelInfo | undefined = openRouterModelInfo(connection.id, id);
    if (info) {
      const inputs = info.architecture?.input_modalities;
      if (Array.isArray(inputs)) set("vision", inputs.includes("image"), "openrouter");
      const params = info.supported_parameters;
      if (Array.isArray(params)) {
        set("tools", params.includes("tools"), "openrouter");
        caps.reasoningEfforts = params.includes("reasoning") ? openRouterEfforts(info.reasoning?.supported_efforts) : [];
        caps.sources.reasoning = "openrouter";
        caps.verbosity = params.includes("verbosity");
      }
      const context = info.context_length ?? info.top_provider?.context_length;
      if (typeof context === "number" && context > 0) {
        caps.contextTokens = context;
        caps.sources.context = "openrouter";
      }
      const output = info.top_provider?.max_completion_tokens;
      if (typeof output === "number" && output > 0) caps.maxOutputTokens = output;
    }
  }

  // 3. Ollama.
  if (connection.kind === "ollama") {
    const show = cachedOllamaShow(connection.id, id);
    if (show && Array.isArray(show.capabilities)) {
      set("vision", show.capabilities.includes("vision"), "ollama");
      set("tools", show.capabilities.includes("tools"), "ollama");
      caps.reasoningEfforts = show.capabilities.includes("thinking") ? [...OLLAMA_EFFORTS] : [];
      caps.sources.reasoning = "ollama";
    }
    caps.contextTokens = ollamaWindow(connection.id, id);
    if (show) caps.sources.context = "ollama";
  }

  // 4. Declared.
  if (connection.kind === "openai-compatible" && connection.declared) {
    const d = connection.declared;
    set("vision", d.vision, "declared");
    set("tools", d.tools, "declared");
    caps.reasoningEfforts = efforts(d.reasoningEfforts);
    caps.sources.reasoning = "declared";
    caps.contextTokens = d.contextTokens;
    caps.sources.context = "declared";
    caps.maxOutputTokens = d.maxOutputTokens ?? null;
  }

  // 5. Table.
  if (caps.sources.context === "default") {
    const limits = tableLimits(connection, id);
    if (limits) {
      caps.contextTokens = limits[0];
      caps.maxOutputTokens = limits[1];
      caps.sources.context = "table";
    }
  }

  // 6. Default: already in place.
  return caps;
}

/**
 * `resolveCapabilities` after fetching what this kind needs: OpenRouter's list
 * (once a session), Ollama's `/api/show` (once) and `/api/ps` (every call, as
 * a model's window changes when Ollama reloads it — once, unless `fresh`). Never throws.
 */
export async function ensureCapabilities(
  connection: Connection,
  model: string,
  signal?: AbortSignal,
  opts: { fresh?: boolean } = {},
): Promise<ModelCapabilities> {
  if (connection.kind === "openai" || connection.kind === "deepseek") await loadCatalogs();
  try {
    if (connection.kind === "openrouter" && !openRouterListed(connection.id)) {
      await listModels(connection, { signal }).catch(() => undefined);
    } else if (connection.kind === "ollama") {
      const askPs = opts.fresh || !ollamaPsAsked(connection.id);
      await Promise.all([fetchOllamaShow(connection, model, signal), askPs ? fetchOllamaPs(connection, signal) : undefined]);
    }
  } catch {
    /* answered from defaults */
  }
  return resolveCapabilities(connection, model);
}
