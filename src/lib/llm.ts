import { createOpenAI, openaiModelCapabilities } from "@ai-sdk/openai";
import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { generateText, tool, type LanguageModel } from "ai";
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

const MAX_CACHED_REASONING = 256;
const reasoningByToolCallId = new Map<string, string>();

export function __clearDeepseekReasoningCacheForTests(): void {
  reasoningByToolCallId.clear();
}

function rememberDeepseekReasoning(ids: readonly string[], reasoning: string): void {
  for (const id of ids) {
    if (!id) continue;
    if (reasoningByToolCallId.has(id)) reasoningByToolCallId.delete(id);
    reasoningByToolCallId.set(id, reasoning);
    while (reasoningByToolCallId.size > MAX_CACHED_REASONING) {
      const oldest = reasoningByToolCallId.keys().next().value;
      if (oldest === undefined) break;
      reasoningByToolCallId.delete(oldest);
    }
  }
}

function transformProviderRequestBody(settings: LlmSettings, source: string): string {
  const isOllama = settings.provider === "ollama";
  const lowerModel = settings.model.trim().toLowerCase();
  const isEphemeralCacheRoute =
    settings.provider === "openrouter" &&
    (lowerModel.startsWith("anthropic/") || lowerModel.startsWith("google/gemini-"));
  const isDeepseek = isDeepseekModel(settings);
  if (!isOllama && !isEphemeralCacheRoute && !isDeepseek) return source;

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

    if (isDeepseek && Array.isArray(parsed.messages)) {
      const msgs = parsed.messages as Array<Record<string, unknown>>;
      // DeepSeek requires `reasoning_content` ONLY on assistant tool-call steps
      // within the CURRENT user turn, and explicitly recommends omitting prior
      // turns' `reasoning_content` so historical CoT tokens are not re-billed (28.0).
      let activeTurnStart = 0;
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
        // A note given to the run mid-way — the reader's, the citation check's, or a
        // `look` image turn — is a user message too, but not where the turn began.
        if (isRunNote(text) || /^Page \d+, as `look` sees it\./.test(text.trim())) continue;
        activeTurnStart = i;
        break;
      }

      for (let i = 0; i < msgs.length; i += 1) {
        const m = msgs[i];
        if (
          !m ||
          m.role !== "assistant" ||
          !Array.isArray(m.tool_calls) ||
          m.tool_calls.length === 0
        ) {
          continue;
        }
        if (i < activeTurnStart) {
          if (m.reasoning_content !== undefined) {
            delete m.reasoning_content;
            mutated = true;
          }
          continue;
        }
        if (m.reasoning_content !== undefined) continue;
        let recorded: string | undefined;
        for (const tc of m.tool_calls as Array<{ id?: unknown }>) {
          if (typeof tc?.id === "string") {
            const hit = reasoningByToolCallId.get(tc.id);
            if (hit !== undefined) {
              recorded = hit;
              break;
            }
          }
        }
        if (recorded !== undefined) {
          m.reasoning_content = recorded;
          mutated = true;
        } else if (settings.thinkingEnabled || parsed.reasoning_effort != null) {
          m.reasoning_content = "";
          mutated = true;
        }
      }
    }

    return mutated ? JSON.stringify(parsed) : source;
  } catch {
    return source;
  }
}

async function tapDeepseekResponse(settings: LlmSettings, res: Response): Promise<Response> {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("text/event-stream") && res.body) {
    const decoder = new TextDecoder();
    let sseBuf = "";
    let reasoningBuf = "";
    const toolCallIds = new Set<string>();

    const consumeLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") return;
      try {
        const frame = JSON.parse(payload) as {
          choices?: Array<{
            delta?: {
              reasoning_content?: unknown;
              reasoning?: unknown;
              tool_calls?: Array<{ id?: unknown }>;
            };
          }>;
        };
        const delta = frame.choices?.[0]?.delta;
        if (!delta) return;
        const reasoningDelta =
          typeof delta.reasoning_content === "string"
            ? delta.reasoning_content
            : typeof delta.reasoning === "string"
              ? delta.reasoning
              : null;
        if (reasoningDelta) {
          reasoningBuf += reasoningDelta;
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            if (typeof tc?.id === "string" && tc.id) toolCallIds.add(tc.id);
          }
        }
      } catch {
        /* ignore malformed SSE frames */
      }
    };

    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        sseBuf += decoder.decode(chunk, { stream: true });
        let nl = sseBuf.indexOf("\n");
        while (nl >= 0) {
          consumeLine(sseBuf.slice(0, nl));
          sseBuf = sseBuf.slice(nl + 1);
          nl = sseBuf.indexOf("\n");
        }
      },
      flush() {
        sseBuf += decoder.decode();
        if (sseBuf) {
          for (const line of sseBuf.split("\n")) consumeLine(line);
        }
        if (toolCallIds.size > 0 && (reasoningBuf.length > 0 || settings.thinkingEnabled)) {
          rememberDeepseekReasoning([...toolCallIds], reasoningBuf);
        }
      },
    });
    return new Response(res.body.pipeThrough(tap), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }

  if (ct.includes("application/json")) {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as {
        choices?: Array<{
          message?: {
            reasoning_content?: unknown;
            reasoning?: unknown;
            tool_calls?: Array<{ id?: unknown }>;
          };
        }>;
      };
      const msg = parsed.choices?.[0]?.message;
      const ids = Array.isArray(msg?.tool_calls)
        ? msg.tool_calls
            .map((tc) => (typeof tc?.id === "string" ? tc.id : ""))
            .filter(Boolean)
        : [];
      const reasoning =
        typeof msg?.reasoning_content === "string"
          ? msg.reasoning_content
          : typeof msg?.reasoning === "string"
            ? msg.reasoning
            : null;
      if (ids.length > 0 && reasoning !== null) {
        rememberDeepseekReasoning(ids, reasoning);
      }
    } catch {
      /* ignore non-completion JSON */
    }
    return new Response(text, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }

  return res;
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
 * (39.0 — Rust adds the key), with OpenRouter's headers and error frames and
 * DeepSeek's reasoning replay layered on where they apply.
 */
export function providerFetch(settings: LlmSettings): typeof fetch {
  const base = modelFetch(settings);
  if (settings.provider === "openai") return base;
  if (settings.provider === "custom" && !isDeepseekModel(settings)) return base;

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
    let res = await base(input, { ...init, headers, body });
    if (settings.provider === "openrouter") res = rewriteOpenRouterErrorFrames(res);
    return isDeepseekModel(settings) ? tapDeepseekResponse(settings, res) : res;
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

type OpenAiRouting = Pick<LlmSettings, "provider" | "baseURL"> & { model?: string };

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
 * Per-call provider options (v36). On the Responses API, `store: false`: by
 * default OpenAI keeps the conversation on its servers, and PageWise sends
 * nothing anywhere it does not have to. The SDK then asks for reasoning as
 * encrypted content so it can be passed between a run's steps.
 */
export function providerOptionsFor(
  settings: OpenAiRouting,
): { openai: { store: false } } | undefined {
  return usesResponsesApi(settings) ? { openai: { store: false } } : undefined;
}

/**
 * The model for a connection: the Responses API for OpenAI itself (see
 * `usesResponsesApi`), Chat Completions for everything else.
 */
export function resolveModel(settings: LlmSettings = DEFAULT_SETTINGS): LanguageModel {
  const preset =
    settings.provider !== "custom" ? PROVIDER_PRESETS[settings.provider] : undefined;

  const baseURL = resolveBaseURL(settings);

  const modelId = settings.model?.trim() || preset?.defaultModel || "gpt-4o-mini";

  const client = createOpenAI({
    // A stand-in the SDK puts in a header that is never sent: `providerFetch`
    // drops it, and Rust adds the real key for the provider's host (39.0).
    apiKey: STORED_KEY_PLACEHOLDER,
    baseURL,
    fetch: providerFetch(settings),
  });

  return usesResponsesApi(settings) ? client.responses(modelId) : client.chat(modelId);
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
