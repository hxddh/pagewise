import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI, openaiModelCapabilities } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Middleware } from "@ai-sdk/provider";
import { APICallError, generateText, tool, wrapLanguageModel, type LanguageModel } from "ai";
import { CONNECTION_TEST_TIMEOUT_MS } from "./agent-timeouts";
import { isRunNote } from "./agent-steering";
import {
  assertApiKey,
  assertApiKeyForAgent,
  formatAgentError,
  formatLlmError,
  imageInputErrorMessage,
  isImageInputError,
  resolveBaseURL,
  validateAgentModel,
  validateModel,
  type LlmErrorKind,
  type TranslateFn,
} from "./llm-errors";
import { isVisionModel, OLLAMA_NUM_CTX, registerModelCatalog } from "./model-capabilities";
import { generateVisionText } from "./vision-api";
import { STORED_KEY_PLACEHOLDER } from "./api-key-store";
import { modelFetch } from "./model-fetch";
import {
  DEFAULT_SETTINGS,
  PROVIDER_PRESETS,
  type LlmSettings,
} from "./types";

export {
  assertApiKeyForAgent,
  formatAgentError,
  formatLlmError,
  isImageInputError,
  resolveBaseURL,
  validateAgentModel,
  validateModel,
  type LlmErrorKind,
  type TranslateFn,
};

/** A DeepSeek model (DeepSeek provider, OpenRouter `deepseek/*`, or self-hosted `custom` DeepSeek). */
function isDeepseekModel(settings: LlmSettings): boolean {
  if (settings.provider === "deepseek") return true;
  if (settings.provider === "openrouter") return settings.model.toLowerCase().startsWith("deepseek/");
  if (settings.provider === "custom") return settings.model.toLowerCase().includes("deepseek");
  return false;
}

type ReasoningEffort = NonNullable<LanguageModelV4CallOptions["reasoning"]>;
/** Weakest to strongest; "on" never asks past `high` — `xhigh` and `max` cost far more. */
const EFFORT_ORDER: readonly ReasoningEffort[] = ["none", "minimal", "low", "medium", "high"];

/**
 * The strongest effort up to `high` that an OpenAI model lists in the SDK's
 * catalog (37.0), or undefined when the catalog does not know the model.
 */
function catalogEffort(settings: LlmSettings): ReasoningEffort | undefined {
  if (settings.provider !== "openai") return undefined;
  const endpoints = openaiModelCapabilities(settings.model.trim())?.endpoints;
  const efforts = (endpoints?.responses ?? endpoints?.chat)?.capabilities.reasoning.efforts;
  if (!efforts?.length) return undefined;
  return [...EFFORT_ORDER].reverse().find((e) => (efforts as readonly string[]).includes(e));
}

/**
 * The least thinking a model takes, for calls that need none — a section's
 * summary (39.0/40.0). OpenAI models take the weakest effort in the SDK catalog;
 * other providers with reasoning models take `"low"` (or `"none"` when supported)
 * so they don't exhaust a 300-token output cap on chain-of-thought.
 */
export function leastReasoning(settings: LlmSettings): ReasoningEffort | undefined {
  if (settings.provider === "openai") {
    const endpoints = openaiModelCapabilities(settings.model.trim())?.endpoints;
    const efforts = (endpoints?.responses ?? endpoints?.chat)?.capabilities.reasoning.efforts;
    if (efforts?.length) {
      return EFFORT_ORDER.find((e) => (efforts as readonly string[]).includes(e));
    }
  }
  const m = settings.model.trim().toLowerCase();
  const looksReasoning =
    settings.thinkingEnabled ||
    /(?:^|[-/:])(?:o[1-9]|r1|qwq|qwen3|deepseek-r|reasoner|thinking|gemini-(?:2\.5|3))/.test(m);
  return looksReasoning ? "low" : undefined;
}

/**
 * Reasoning effort for one step of an agent run (40.0/41.0): once the run has
 * document evidence (whole document attached, any `read`/`look` completed, a
 * steer/citation-repair arrived, or forced final synthesis), use full configured
 * effort so multi-page synthesis and exact citation writing never downgrade to
 * `"none"`/`"low"`. Blind pre-read search/outline steps use `"low"` to cut latency.
 */
export function stepReasoning(
  settings: LlmSettings,
  configured: LanguageModelV4CallOptions["reasoning"] | undefined,
  stepNumber: number,
  finalStep: boolean,
  hasEvidence = stepNumber > 0,
): LanguageModelV4CallOptions["reasoning"] | undefined {
  if (!configured || finalStep || hasEvidence) return configured;
  if (isDeepseekModel(settings)) return configured;
  return "low";
}

/**
 * Portable reasoning control for generate/stream/agent calls. Off sends
 * nothing: the provider's own default. On asks to think longer — `high` where
 * the model lists it (37.0; it was `medium` unless the name said "pro").
 */
export function resolveReasoning(
  settings: LlmSettings,
): LanguageModelV4CallOptions["reasoning"] | undefined {
  if (!settings.thinkingEnabled) return undefined;
  const listed = catalogEffort(settings);
  if (listed) return listed;

  const model = settings.model.toLowerCase();
  if (
    model.includes("pro") ||
    model.includes("opus") ||
    model.includes("v4-pro") ||
    (isDeepseekModel(settings) && model.includes("reasoner"))
  ) {
    return "high";
  }
  return "medium";
}

/**
 * The current user turn's first message index in a Chat Completions `messages`
 * array: the last `user` message that is not a note given to the run mid-way —
 * the reader's steer, the citation check's, or a `look` image turn.
 */
function activeTurnStart(msgs: ReadonlyArray<Record<string, unknown>>): number {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const msg = msgs[i];
    if (!msg || msg.role !== "user") continue;
    const text =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .map((p) =>
                p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string"
                  ? (p as { text: string }).text
                  : "",
              )
              .join("\n")
          : "";
    if (isRunNote(text) || /^Page \d+, as `look` sees it\./.test(text.trim())) continue;
    return i;
  }
  return 0;
}

/**
 * DeepSeek's reasoning policy for a DeepSeek model reached through an
 * OpenAI-compatible route (OpenRouter `deepseek/*`, a self-hosted `custom`
 * DeepSeek). The compatible provider replays every stored `reasoning` part as
 * `reasoning_content`; DeepSeek needs it ONLY on the current turn's tool-call
 * steps and recommends omitting earlier turns' so old chain-of-thought is not
 * re-billed (28.0). A tool-call step that produced no reasoning still carries
 * an empty `reasoning_content` while thinking is on. The DeepSeek provider
 * itself (`@ai-sdk/deepseek`) applies its own, model-aware version of this.
 */
export function applyDeepseekCompatReasoning(
  settings: Pick<LlmSettings, "thinkingEnabled">,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(args.messages)) return args;
  const msgs = args.messages as Array<Record<string, unknown>>;
  const start = activeTurnStart(msgs);
  const thinking = !!settings.thinkingEnabled || args.reasoning_effort != null;
  const messages = msgs.map((m, i) => {
    if (!m || m.role !== "assistant") return m;
    if (i < start) {
      if (m.reasoning_content === undefined) return m;
      const { reasoning_content: _dropped, ...rest } = m;
      return rest;
    }
    const callsTools = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    if (callsTools && m.reasoning_content === undefined && thinking) return { ...m, reasoning_content: "" };
    return m;
  });
  return { ...args, messages };
}

function transformProviderRequestBody(settings: LlmSettings, source: string): string {
  const isOllama = settings.provider === "ollama";
  const lowerModel = settings.model.trim().toLowerCase();
  const isEphemeralCacheRoute =
    settings.provider === "openrouter" &&
    (lowerModel.startsWith("anthropic/") || lowerModel.startsWith("google/gemini-"));
  if (!isOllama && !isEphemeralCacheRoute) return source;

  try {
    const parsed = JSON.parse(source) as Record<string, unknown>;
    let mutated = false;

    if (isOllama) {
      const existing =
        parsed.options && typeof parsed.options === "object" && !Array.isArray(parsed.options)
          ? (parsed.options as Record<string, unknown>)
          : {};
      if (existing.num_ctx === undefined) {
        parsed.options = { num_ctx: OLLAMA_NUM_CTX, ...existing };
        mutated = true;
      }
    }

    if (isEphemeralCacheRoute && Array.isArray(parsed.messages)) {
      const msgs = parsed.messages as Array<Record<string, unknown>>;
      const markCacheEphemeral = (m: Record<string, unknown> | undefined): boolean => {
        if (!m) return false;
        if (typeof m.content === "string") {
          // Never wrap an empty string: Anthropic rejects `{ type: "text", text: "" }` with HTTP 400.
          if (m.content.length === 0) return false;
          m.content = [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }];
          mutated = true;
          return true;
        }
        if (Array.isArray(m.content) && m.content.length > 0) {
          for (let k = m.content.length - 1; k >= 0; k -= 1) {
            const block = m.content[k] as Record<string, unknown> | undefined;
            if (!block || typeof block !== "object") continue;
            if (block.type === "text" && typeof block.text === "string" && block.text.length === 0) {
              continue;
            }
            if (block.cache_control === undefined) {
              block.cache_control = { type: "ephemeral" };
              mutated = true;
            }
            return true;
          }
        }
        return false;
      };
      for (const m of msgs) {
        if (m && m.role === "system") markCacheEphemeral(m);
      }
      // Place the rolling conversation cache breakpoint on the latest non-empty
      // non-system message (`user` on step 1, latest `tool` result on step 2..N)
      // so every tool-loop step hits 100% of prior context and caches the newest
      // tool output for the next step without failing on `content: null` assistant turns (30.0).
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const candidate = msgs[i];
        if (!candidate || candidate.role === "system") continue;
        if (markCacheEphemeral(candidate)) break;
      }
    }

    return mutated ? JSON.stringify(parsed) : source;
  } catch {
    return source;
  }
}

/**
 * OpenRouter reports a failure after streaming has begun as a frame with a
 * top-level `error` *and* `choices: [{ finish_reason: "error" }]`. The SDK reads
 * any frame with `choices` as an ordinary chunk, so the answer just stopped.
 * Dropping `choices` from such frames lets the SDK see the error frame it is.
 */
export function rewriteOpenRouterErrorFrame(line: string): string {
  if (!line.startsWith("data:") || !line.includes('"error"')) return line;
  try {
    const frame = JSON.parse(line.slice(5)) as Record<string, unknown>;
    if (!frame || typeof frame !== "object" || !frame.error || !("choices" in frame)) return line;
    delete frame.choices;
    return `data: ${JSON.stringify(frame)}`;
  } catch {
    return line;
  }
}

function rewriteOpenRouterErrorFrames(res: Response): Response {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("text/event-stream") || !res.body) return res;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buf = "";
  const rewrite = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      const end = buf.lastIndexOf("\n");
      if (end < 0) return;
      const complete = buf.slice(0, end + 1);
      buf = buf.slice(end + 1);
      controller.enqueue(encoder.encode(complete.split("\n").map(rewriteOpenRouterErrorFrame).join("\n")));
    },
    flush(controller) {
      buf += decoder.decode();
      if (buf) controller.enqueue(encoder.encode(rewriteOpenRouterErrorFrame(buf)));
    },
  });
  return new Response(res.body.pipeThrough(rewrite), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

/**
 * The SDK's `fetch` for a connection: every request goes through `modelFetch`
 * (39.0 — Rust adds the key), with OpenRouter's headers, cache breakpoints and
 * error frames, and Ollama's context window, layered on where they apply.
 * Reasoning is read and replayed by the providers themselves (`@ai-sdk/deepseek`,
 * `@ai-sdk/openai-compatible`), so nothing here taps the stream for it any more.
 */
export function providerFetch(settings: LlmSettings): typeof fetch {
  const base = modelFetch(settings);
  if (settings.provider !== "openrouter" && settings.provider !== "ollama") return base;

  return async (input, init) => {
    const headers = new Headers(init?.headers);
    if (settings.provider === "openrouter") {
      headers.set("HTTP-Referer", "https://pagewise.app");
      headers.set("X-Title", "PageWise");
    }
    const body =
      typeof init?.body === "string"
        ? transformProviderRequestBody(settings, init.body)
        : init?.body;
    const res = await base(input, { ...init, headers, body });
    return settings.provider === "openrouter" ? rewriteOpenRouterErrorFrames(res) : res;
  };
}

/**
 * OpenAI's own model catalog, from the SDK (v36): whether a model sees images,
 * calls tools and reasons, for the OpenAI provider. Kept current by SDK
 * updates — the hand-written table stopped at the gpt-4o generation, and a
 * current model fell back to "text only, no reasoning, 32k". A value the
 * catalog marks unknown (or conditional) is left to the table and rules.
 */
const definite = (v: unknown): boolean | undefined => (v === true ? true : v === false ? false : undefined);
registerModelCatalog((provider, model) => {
  if (provider !== "openai" || !model) return undefined;
  const endpoints = openaiModelCapabilities(model)?.endpoints;
  const language = (endpoints?.responses ?? endpoints?.chat)?.capabilities;
  if (!language) return undefined;
  return {
    vision: definite(language.inputs.image),
    tools: definite(language.tools.usage),
    reasoning: definite(language.reasoning.support),
  };
});

/**
 * Whether this connection uses OpenAI's Responses API (v36): the OpenAI
 * provider, talking to OpenAI itself. Every other provider — and an OpenAI
 * provider pointed at a proxy or a compatible service, which may not serve
 * `/responses` — speaks Chat Completions, as before.
 *
 * Why OpenAI moved: current OpenAI models cannot combine function tools with
 * reasoning on Chat Completions, and PageWise's agent always sends tools. The
 * SDK refused `gpt-6.2-astra` and three others outright ("use the Responses API
 * instead") and set reasoning to "none" for `gpt-5.6` and ten others, with only
 * a warning (docs/reviews/2026-12-04-pagewise-dependency-review.md §2.1).
 */
export function usesResponsesApi(settings: OpenAiRouting): boolean {
  if (settings.provider !== "openai") return false;
  try {
    if (new URL(resolveBaseURL(settings as LlmSettings)).hostname !== "api.openai.com") return false;
  } catch {
    return false;
  }
  return !isChatOnlyOpenAiModel(settings.model?.trim() || PROVIDER_PRESETS.openai.defaultModel);
}

type OpenAiRouting = Pick<LlmSettings, "provider" | "baseURL"> & { model?: string; thinkingEnabled?: boolean };

/**
 * Models OpenAI serves on Chat Completions only. The SDK's catalog is asked
 * first; it does not list undocumented models, so the ones its own model
 * definitions mark chat-only — `gpt-3.5-turbo-16k` and the audio and search
 * previews — are named here as well.
 */
const CHAT_ONLY_OPENAI_MODEL = /^gpt-3\.5-turbo-16k(?:$|-)|-(?:audio|search)-preview(?:$|-)/;

function isChatOnlyOpenAiModel(model: string): boolean {
  const endpoints = openaiModelCapabilities(model)?.endpoints;
  if (endpoints) return !endpoints.responses && !!endpoints.chat;
  return CHAT_ONLY_OPENAI_MODEL.test(model);
}

/**
 * Whether OpenAI's catalog says the model keeps a prompt cache for 24 hours
 * (`promptCacheRetention: "24h"`). GPT-6 and later use `promptCacheOptions`
 * instead and reject the field; an unknown model is not sent it.
 */
function supportsCacheRetention(model: string | undefined): boolean {
  const endpoints = openaiModelCapabilities((model ?? "").trim() || PROVIDER_PRESETS.openai.defaultModel)?.endpoints;
  return endpoints?.responses?.capabilities.promptCache.retention === true;
}

/** Whether OpenAI's catalog says the model reasons (unknown models: maybe). */
function mayReason(model: string | undefined): boolean {
  const endpoints = openaiModelCapabilities((model ?? "").trim() || PROVIDER_PRESETS.openai.defaultModel)?.endpoints;
  return endpoints?.responses?.capabilities.reasoning.support !== false;
}

/**
 * A prompt-cache key for one document (42.x): a local hash of the document's
 * content fingerprint (`file-identity.ts`), so every conversation about the
 * same file lands on the same cache shard. Never the path or the name — the
 * key leaves the machine. Undefined when the document has no fingerprint.
 */
export function promptCacheKeyFor(identity: string | null | undefined): string | undefined {
  if (!identity) return undefined;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < identity.length; i += 1) {
    const c = identity.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    h2 ^= h2 >>> 15;
  }
  return `pw-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * Reasoning summaries ("Think longer" on the Responses API) need a verified
 * OpenAI organization for some models; an unverified one is refused with a
 * 400. Once refused, PageWise stops asking for the rest of the session.
 *
 * Note the SDK asks for one on its own: with a reasoning effort set and no
 * `reasoningSummary`, `@ai-sdk/openai` sends `summary: "detailed"`. Only an
 * explicit `null` sends none, so that is what the fallback sets.
 */
let reasoningSummaryRefused = false;

export function __resetReasoningSummaryForTests(): void {
  reasoningSummaryRefused = false;
}

/** A 400 refusing the reasoning summary (or asking for organization verification). */
export function isReasoningSummaryRefusal(error: unknown): boolean {
  if (!APICallError.isInstance(error) || error.statusCode !== 400) return false;
  const said = `${error.message} ${error.responseBody ?? ""}`;
  return /reasoning[\s._-]*summar|organi[sz]ation[^"]{0,40}verif/i.test(said);
}

function withoutReasoningSummary(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const openai = (params.providerOptions?.openai ?? {}) as Record<string, unknown>;
  if (openai.reasoningSummary === null) return params;
  return { ...params, providerOptions: { ...params.providerOptions, openai: { ...openai, reasoningSummary: null } as never } };
}

/** Whether the request carries a summary: asked for, or the SDK's default with an effort set. */
function asksReasoningSummary(params: LanguageModelV4CallOptions): boolean {
  const asked = (params.providerOptions?.openai as Record<string, unknown> | undefined)?.reasoningSummary;
  if (asked === null) return false;
  if (asked !== undefined) return true;
  return params.reasoning !== undefined && params.reasoning !== "none" && params.reasoning !== "provider-default";
}

/**
 * Retries a call once without `reasoningSummary` when OpenAI refuses it, and
 * remembers the refusal for the session so later calls do not ask again.
 */
export const reasoningSummaryFallback: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  transformParams: async ({ params }) => (reasoningSummaryRefused ? withoutReasoningSummary(params) : params),
  wrapGenerate: async ({ doGenerate, params, model }) => {
    try {
      return await doGenerate();
    } catch (error) {
      if (!asksReasoningSummary(params) || !isReasoningSummaryRefusal(error)) throw error;
      reasoningSummaryRefused = true;
      return model.doGenerate(withoutReasoningSummary(params));
    }
  },
  wrapStream: async ({ doStream, params, model }) => {
    try {
      return await doStream();
    } catch (error) {
      if (!asksReasoningSummary(params) || !isReasoningSummaryRefusal(error)) throw error;
      reasoningSummaryRefused = true;
      return model.doStream(withoutReasoningSummary(params));
    }
  },
};

/** What PageWise sets on the Responses API. */
type OpenAiCallOptions = {
  store: false;
  reasoningSummary?: "auto";
  promptCacheKey?: string;
  promptCacheRetention?: "24h";
};

/**
 * Per-call provider options (v36). On the Responses API, `store: false`: by
 * default OpenAI keeps the conversation on its servers, and PageWise sends
 * nothing anywhere it does not have to. The SDK then asks for reasoning as
 * encrypted content so it can be passed between a run's steps.
 *
 * With "Think longer" on, a reasoning summary is asked for (`"auto"`), so the
 * reasoning fold has something to show — unless OpenAI refused one earlier in
 * the session (`reasoningSummaryFallback`). With a document's `promptCacheKey`
 * (`promptCacheKeyFor`), requests about the same file share a cache, kept 24
 * hours where the model's catalog entry says it can be.
 */
export function providerOptionsFor(
  settings: OpenAiRouting,
  extra?: { promptCacheKey?: string },
): { openai: OpenAiCallOptions } | undefined {
  if (!usesResponsesApi(settings)) return undefined;
  const openai: OpenAiCallOptions = { store: false };
  if (settings.thinkingEnabled && !reasoningSummaryRefused && mayReason(settings.model)) {
    openai.reasoningSummary = "auto";
  }
  if (extra?.promptCacheKey) {
    openai.promptCacheKey = extra.promptCacheKey;
    if (supportsCacheRetention(settings.model)) openai.promptCacheRetention = "24h";
  }
  return { openai };
}

/** A DeepSeek model reached through an OpenAI-compatible route, not the DeepSeek provider. */
function isCompatDeepseek(settings: LlmSettings): boolean {
  return settings.provider !== "deepseek" && isDeepseekModel(settings);
}

/**
 * The model for a connection:
 *
 * - OpenAI itself: the Responses API (see `usesResponsesApi`), else Chat Completions.
 * - DeepSeek: `@ai-sdk/deepseek`, which reads `reasoning_content` as reasoning
 *   and replays it as DeepSeek's API requires within a tool-calling turn.
 * - OpenRouter, Ollama and custom endpoints: `@ai-sdk/openai-compatible`, which
 *   reads `reasoning_content` / `reasoning` deltas as reasoning too. The OpenAI
 *   chat model's chunk schema dropped both, so these providers never showed any.
 *
 * Every one sends through `providerFetch` (Rust adds the key).
 */
export function resolveModel(settings: LlmSettings = DEFAULT_SETTINGS): LanguageModel {
  const preset =
    settings.provider !== "custom" ? PROVIDER_PRESETS[settings.provider] : undefined;

  const baseURL = resolveBaseURL(settings);

  const modelId = settings.model?.trim() || preset?.defaultModel || "gpt-4o-mini";
  // A stand-in the SDK puts in a header that is never sent: `modelFetch`
  // drops it, and Rust adds the real key for the provider's host (39.0).
  const apiKey = STORED_KEY_PLACEHOLDER;
  const fetch = providerFetch(settings);

  if (settings.provider === "deepseek") {
    return createDeepSeek({ apiKey, baseURL, fetch }).chat(modelId);
  }

  if (settings.provider !== "openai") {
    const compatDeepseek = isCompatDeepseek(settings);
    return createOpenAICompatible({
      name: settings.provider,
      apiKey,
      baseURL,
      fetch,
      includeUsage: true,
      ...(compatDeepseek
        ? { transformRequestBody: (args: Record<string, unknown>) => applyDeepseekCompatReasoning(settings, args) }
        : {}),
    }).chatModel(modelId);
  }

  const client = createOpenAI({ apiKey, baseURL, fetch });
  if (!usesResponsesApi(settings)) return client.chat(modelId);
  return wrapLanguageModel({
    model: client.responses(modelId) as LanguageModelV4,
    middleware: reasoningSummaryFallback,
  });
}

/** Minimal valid JPEG for scan-model connectivity checks. */
const VISION_PROBE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
  0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
  0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xc4, 0x00, 0xb5, 0x10, 0x00, 0x02, 0x01, 0x03,
  0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7d, 0x01, 0x02, 0x03, 0x00,
  0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32,
  0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
  0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35,
  0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
  0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
  0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94,
  0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
  0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9,
  0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6,
  0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xff, 0xda,
  0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xd5, 0xdb, 0x20, 0xa8, 0xf8, 0x07, 0xff,
  0xd9,
]);

/** Verify the scan (vision) model can read a tiny image payload. */
export async function testVisionConnection(
  settings: LlmSettings,
  t?: TranslateFn,
): Promise<string> {
  assertApiKey(settings, t);
  if (!settings.model.trim()) {
    throw new Error(t?.("llm.modelRequired") ?? "Model ID is required");
  }
  if (!isVisionModel(settings.provider, settings.model)) {
    throw new Error(imageInputErrorMessage(t, "scan"));
  }

  try {
    return await generateVisionText(
      settings,
      "If you can see an image, reply with exactly OK.",
      VISION_PROBE_JPEG,
      // The only generateVisionText call site with no deadline of its own. The
      // two background ones bound themselves at 60s; this one ran unbounded, so
      // a wrong base URL left the button spinning until the reader gave up.
      { signal: AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS) },
    );
  } catch (e) {
    throw new Error(formatLlmError(e, t, "scan"));
  }
}

export async function testConnection(
  settings: LlmSettings,
  t?: TranslateFn,
): Promise<string> {
  const modelError = validateAgentModel(settings, t);
  if (modelError) throw new Error(modelError);
  assertApiKey(settings, t);

  try {
    const { z } = await import("zod");
    const { text } = await generateText({
      model: resolveModel(settings),
      reasoning: resolveReasoning(settings),
      providerOptions: providerOptionsFor(settings),
      tools: {
        ping: tool({
          description: "Health check — reply with pong",
          inputSchema: z.object({}),
          execute: async () => "pong",
        }),
      },
      prompt: "Call the ping tool once, then reply OK.",
      // A health check that has not answered in thirty seconds has answered.
      timeout: CONNECTION_TEST_TIMEOUT_MS,
    });
    return text.trim();
  } catch (e) {
    throw new Error(formatLlmError(e, t));
  }
}
