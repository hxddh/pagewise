/**
 * One SDK provider per connection, and the language model for a role.
 *
 * - `openai`: `@ai-sdk/openai` — the Responses API on api.openai.com (current
 *   OpenAI models cannot combine function tools with reasoning on Chat
 *   Completions), Chat Completions anywhere else or for a chat-only model.
 * - `deepseek`: `@ai-sdk/deepseek`, which reads and replays `reasoning_content`
 *   as DeepSeek requires within a tool-calling turn.
 * - `openrouter`, `ollama`, `openai-compatible`: `@ai-sdk/openai-compatible`
 *   with usage in the stream.
 *
 * Every provider sends through `connectionFetch` (Rust adds the key), which
 * layers on OpenRouter's attribution headers, cache breakpoints and error
 * frames, and Ollama's own chat API (`ollama-chat.ts`).
 *
 * Not `createProviderRegistry`: which API an OpenAI model is called on depends
 * on the model as well as the connection, and the Responses model is wrapped in
 * a middleware, so a `connection:model` string lookup would only hide that.
 */
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Middleware } from "@ai-sdk/provider";
import { APICallError, wrapLanguageModel, type LanguageModel } from "ai";
import { isRunNote } from "../lib/agent-steering";
import { ollamaWindow, usesResponsesApi } from "./capabilities";
import { ollamaApiRoot } from "./discovery";
import { modelFetch, type ModelFetchOptions } from "./fetch";
import { fromOllamaChat, toOllamaChat } from "./ollama-chat";
import type { Connection } from "./types";

/**
 * A stand-in the SDK puts in a header that is never sent: `fetch.ts` drops it,
 * and Rust adds the real key for the connection's origin.
 */
export const KEY_STAND_IN = "pagewise-stored-key";

/** The name an `openai-compatible`-family provider goes by, which is also its `providerOptions` key. */
export function providerOptionsKey(connection: Pick<Connection, "id" | "kind">): string {
  switch (connection.kind) {
    case "openai":
      return "openai";
    case "deepseek":
      return "deepseek";
    case "openrouter":
      return "openrouter";
    case "ollama":
      return "ollama";
    default:
      return connection.id;
  }
}

// ── the fetch layer ──────────────────────────────────────────────────────────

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
                p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "",
              )
              .join("\n")
          : "";
    if (isRunNote(text) || /^Page \d+, as `look` sees it\./.test(text.trim())) continue;
    return i;
  }
  return 0;
}

/**
 * DeepSeek's reasoning replay for a DeepSeek model reached through an OpenAI-compatible route (OpenRouter
 * `deepseek/*`, a self-hosted DeepSeek). A request that offers tools must carry the thinking of every turn
 * before it, or it is refused (api-docs.deepseek.com, "Thinking Mode"; 54.0, it was the current turn's only).
 * The history keeps it for these models (history-window.ts); a reply that had none says so with an empty
 * one, as the DeepSeek provider itself (`@ai-sdk/deepseek`) does.
 */
export function applyDeepseekCompatReasoning(args: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(args.messages) || !Array.isArray(args.tools)) return args;
  const msgs = args.messages as Array<Record<string, unknown>>;
  const thinking =
    (args.reasoning_effort != null && args.reasoning_effort !== "none") ||
    msgs.some((m) => typeof m?.reasoning_content === "string" && m.reasoning_content.length > 0);
  if (!thinking) return args;
  return { ...args, messages: msgs.map((m) => (m?.role === "assistant" ? { ...m, reasoning_content: m.reasoning_content ?? "" } : m)) };
}

/** A DeepSeek model reached through an OpenAI-compatible route (not the DeepSeek provider). */
function isCompatDeepseek(connection: Pick<Connection, "kind">, model: string): boolean {
  const m = model.trim().toLowerCase();
  if (connection.kind === "openrouter") return m.startsWith("deepseek/");
  if (connection.kind === "openai-compatible") return m.includes("deepseek");
  return false;
}

/** A DeepSeek model by any route: its API takes its own thinking back. */
export function isDeepseek(connection: Pick<Connection, "kind">, model: string): boolean {
  return connection.kind === "deepseek" || isCompatDeepseek(connection, model);
}

/** OpenRouter routes whose caching needs explicit `cache_control` breakpoints. */
function isEphemeralCacheRoute(model: unknown): boolean {
  if (typeof model !== "string") return false;
  const m = model.trim().toLowerCase();
  // Alibaba's too (54.0): it caches only what is marked, and ignores a mark where it has no cache.
  return m.startsWith("anthropic/") || m.startsWith("google/gemini-") || m.startsWith("qwen/") || m === "deepseek/deepseek-v3.2";
}

/**
 * The reasoning OpenRouter returned with a tool call, by the call's id (54.0). It holds what a provider
 * signed or encrypted, which the SDK's compatible provider does not read: without it a Claude, a Gemini or
 * a GPT goes on from its own tool result having forgotten why it asked. This run's only, like its thinking.
 */
const reasoningOfCall = new Map<string, Array<Record<string, unknown>>>();
const REASONING_KEPT = 64;

/** Fragments in order; the pieces of one text joined, as OpenRouter streams them. */
export function joinReasoningDetails(fragments: ReadonlyArray<Record<string, unknown>>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const piece of fragments) {
    const last = out.at(-1);
    const field = piece.type === "reasoning.text" ? "text" : piece.type === "reasoning.summary" ? "summary" : null;
    if (!field || !last || last.type !== piece.type || last.index !== piece.index) {
      out.push({ ...piece });
      continue;
    }
    last[field] = `${typeof last[field] === "string" ? last[field] : ""}${typeof piece[field] === "string" ? piece[field] : ""}`;
    for (const [key, value] of Object.entries(piece)) if (key !== field && value != null) last[key] = value;
  }
  return out;
}

/** Reads one stream's frames for its reasoning and its first tool call, and keeps the one for the other. */
function reasoningKeeper(): (line: string) => void {
  const fragments: Array<Record<string, unknown>> = [];
  let call: string | undefined;
  return (line) => {
    if (!line.startsWith("data:") || !/"reasoning_details"|"tool_calls"/.test(line)) return;
    try {
      const frame = JSON.parse(line.slice(5)) as { choices?: Array<{ delta?: { reasoning_details?: unknown; tool_calls?: Array<{ id?: string }> } }> };
      const delta = frame.choices?.[0]?.delta;
      if (Array.isArray(delta?.reasoning_details)) fragments.push(...(delta.reasoning_details as Array<Record<string, unknown>>));
      call ??= delta?.tool_calls?.[0]?.id;
      if (!call || fragments.length === 0) return;
      reasoningOfCall.set(call, joinReasoningDetails(fragments));
      if (reasoningOfCall.size > REASONING_KEPT) reasoningOfCall.delete(reasoningOfCall.keys().next().value!);
    } catch {
      // Not a frame of ours to read.
    }
  };
}

/** Puts this turn's reasoning back on the assistant messages whose tool calls it came with. */
function returnReasoning(parsed: Record<string, unknown>): boolean {
  if (!Array.isArray(parsed.messages) || String(parsed.model).startsWith("deepseek/")) return false;
  const msgs = parsed.messages as Array<Record<string, unknown>>;
  let changed = false;
  for (const m of msgs.slice(activeTurnStart(msgs))) {
    const id = m?.role === "assistant" ? (m.tool_calls as Array<{ id?: string }> | undefined)?.[0]?.id : undefined;
    const details = id ? reasoningOfCall.get(id) : undefined;
    if (!details) continue;
    delete m.reasoning_content;
    m.reasoning_details = details;
    changed = true;
  }
  return changed;
}

function transformRequestBody(connection: Pick<Connection, "kind">, source: string): string {
  if (connection.kind !== "openrouter") return source;
  try {
    const parsed = JSON.parse(source) as Record<string, unknown>;
    let mutated = returnReasoning(parsed);
    if (typeof parsed.reasoning_effort === "string") {
      parsed.reasoning = { effort: parsed.reasoning_effort }; // the form its documentation gives every level in
      delete parsed.reasoning_effort;
      mutated = true;
    }

    if (isEphemeralCacheRoute(parsed.model) && Array.isArray(parsed.messages)) {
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
            if (block.type === "text" && typeof block.text === "string" && block.text.length === 0) continue;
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
      // The rolling breakpoint on the latest non-empty non-system message, so every
      // tool-loop step hits all prior context and caches the newest tool output.
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const candidate = msgs[i];
        if (!candidate || candidate.role === "system") continue;
        if (markCacheEphemeral(candidate)) break;
      }
      // The question before this one too (55.0): the newest leaves the place it was asked at, and the pages
      // sent with it, out of its next form, so what the last turn cached ends before it, and with a page or
      // two read since, further back than Claude looks for it. Three marks of the four Claude takes.
      if (/^anthropic\//i.test(parsed.model as string)) {
        const now = activeTurnStart(msgs);
        const before = msgs.slice(0, now).reverse().find((m) => m?.role === "user");
        if (before && msgs.filter((m) => m?.role === "system").length === 1) markCacheEphemeral(before);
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

/** The stream as the SDK is to read it: error frames made plain, reasoning kept for the next request. */
function readOpenRouterFrames(res: Response): Response {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("text/event-stream") || !res.body) return res;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buf = "";
  const keep = reasoningKeeper();
  const read = (line: string) => (keep(line), rewriteOpenRouterErrorFrame(line));
  const rewrite = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      const end = buf.lastIndexOf("\n");
      if (end < 0) return;
      const complete = buf.slice(0, end + 1);
      buf = buf.slice(end + 1);
      controller.enqueue(encoder.encode(complete.split("\n").map(read).join("\n")));
    },
    flush(controller) {
      buf += decoder.decode();
      if (buf) controller.enqueue(encoder.encode(read(buf)));
    },
  });
  return new Response(res.body.pipeThrough(rewrite), { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Chat Completions in, `/api/chat` out, in the window the run was sized to. */
function ollamaFetch(connection: Pick<Connection, "id">, base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.endsWith("/chat/completions") || typeof init?.body !== "string") return base(input, init);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const chat = toOllamaChat(body, ollamaWindow(connection.id, String(body.model)));
    const root = ollamaApiRoot(url.slice(0, -"/chat/completions".length));
    return fromOllamaChat(await base(`${root}/api/chat`, { ...init, body: JSON.stringify(chat) }));
  };
}

/** The SDK's `fetch` for a connection: the proxy fetch, with each kind's request and stream fixes. */
export function connectionFetch(connection: Pick<Connection, "id" | "kind">, opts?: ModelFetchOptions): typeof fetch {
  const base = modelFetch(connection, opts);
  if (connection.kind === "ollama") return ollamaFetch(connection, base);
  if (connection.kind !== "openrouter") return base;
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("HTTP-Referer", "https://pagewise.app");
    headers.set("X-Title", "PageWise");
    const body = typeof init?.body === "string" ? transformRequestBody(connection, init.body) : init?.body;
    return readOpenRouterFrames(await base(input, { ...init, headers, body }));
  };
}

// ── the OpenAI reasoning-summary fallback ────────────────────────────────────

/**
 * Reasoning summaries need a verified OpenAI organization for some models; an
 * unverified one is refused with a 400. Once refused, PageWise stops asking for
 * the rest of the session.
 *
 * The SDK asks for one on its own: with a reasoning effort set and no
 * `reasoningSummary`, `@ai-sdk/openai` sends `summary: "detailed"`. Only an
 * explicit `null` sends none, so that is what the fallback sets.
 */
let reasoningSummaryRefused = false;

/** Whether OpenAI refused a reasoning summary this session (policy.ts stops asking). */
export function reasoningSummaryWasRefused(): boolean {
  return reasoningSummaryRefused;
}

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

/** Retries a call once without `reasoningSummary` when OpenAI refuses it, and remembers the refusal. */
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

// ── providers and models ─────────────────────────────────────────────────────

type AnyProvider =
  | { kind: "openai"; p: ReturnType<typeof createOpenAI> }
  | { kind: "deepseek"; p: ReturnType<typeof createDeepSeek> }
  | { kind: "compatible"; p: ReturnType<typeof createOpenAICompatible> };

const providers = new Map<string, { signature: string; provider: AnyProvider }>();

function signatureOf(connection: Connection, opts?: ModelFetchOptions): string {
  return JSON.stringify([connection.kind, connection.baseURL, connection.headers ?? {}, opts?.apiKey ?? ""]);
}

function createProvider(connection: Connection, opts?: ModelFetchOptions): AnyProvider {
  const baseURL = connection.baseURL.trim().replace(/\/+$/, "");
  const fetch = connectionFetch(connection, opts);
  switch (connection.kind) {
    case "openai":
      return { kind: "openai", p: createOpenAI({ apiKey: KEY_STAND_IN, baseURL, fetch }) };
    case "deepseek":
      return { kind: "deepseek", p: createDeepSeek({ apiKey: KEY_STAND_IN, baseURL, fetch }) };
    default:
      return {
        kind: "compatible",
        p: createOpenAICompatible({
          name: providerOptionsKey(connection),
          apiKey: KEY_STAND_IN,
          baseURL,
          fetch,
          includeUsage: true,
          ...(connection.kind === "openai-compatible" && connection.headers ? { headers: connection.headers } : {}),
        }),
      };
  }
}

/** The connection's provider, built once and rebuilt when the connection changes. A typed test key gets its own. */
function providerFor(connection: Connection, opts?: ModelFetchOptions): AnyProvider {
  const signature = signatureOf(connection, opts);
  if (opts?.apiKey) return createProvider(connection, opts);
  const cached = providers.get(connection.id);
  if (cached && cached.signature === signature) return cached.provider;
  const provider = createProvider(connection, opts);
  providers.set(connection.id, { signature, provider });
  return provider;
}

/** The SDK model for `model` on `connection`. */
export function languageModel(
  target: { connection: Connection; model: string },
  opts?: ModelFetchOptions,
): LanguageModel {
  const { connection } = target;
  const modelId = target.model.trim();
  const provider = providerFor(connection, opts);
  switch (provider.kind) {
    case "openai":
      if (!usesResponsesApi(connection, modelId)) return provider.p.chat(modelId);
      return wrapLanguageModel({ model: provider.p.responses(modelId) as LanguageModelV4, middleware: reasoningSummaryFallback });
    case "deepseek":
      return provider.p.chat(modelId);
    case "compatible":
      if (isCompatDeepseek(connection, modelId)) {
        // A one-off provider: the body transform is this model's, not the connection's.
        return createOpenAICompatible({
          name: providerOptionsKey(connection),
          apiKey: KEY_STAND_IN,
          baseURL: connection.baseURL.trim().replace(/\/+$/, ""),
          fetch: connectionFetch(connection, opts),
          includeUsage: true,
          ...(connection.kind === "openai-compatible" && connection.headers ? { headers: connection.headers } : {}),
          transformRequestBody: applyDeepseekCompatReasoning,
        }).chatModel(modelId);
      }
      return provider.p.chatModel(modelId);
  }
}

/** Tests: drop the built providers. */
export function __resetProvidersForTests(): void {
  providers.clear();
}
