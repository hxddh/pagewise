/**
 * What a connection serves: its model list, and the metadata OpenRouter and
 * Ollama publish about each model (read by `capabilities.ts`).
 *
 * - OpenAI, DeepSeek and OpenAI-compatible endpoints: `GET {baseURL}/models`.
 * - OpenRouter: `GET {baseURL}/models`, which carries each model's modalities,
 *   supported parameters, context length and output limit.
 * - Ollama: `GET {root}/api/tags`; per model `POST {root}/api/show`
 *   (capabilities, context length, Modelfile parameters) and `GET {root}/api/ps`
 *   (the window a loaded model really runs in).
 *
 * Everything goes through the proxy fetch (`fetch.ts`) and is cached for the
 * session per connection. Embedding-only models are left out of lists.
 */
import { invokeCmd } from "../lib/invoke-cmd";
import { isTauriRuntime } from "../lib/runtime";
import { loadCatalogs, openaiCatalogEntry } from "./catalogs";
import { modelFetch } from "./fetch";
import { onConnectionInvalidated } from "./store";
import type { Connection, ConnectionKind, RoleId } from "./types";

/** One model a connection lists. */
export interface ListedModel {
  id: string;
  /** A display name, when the service gives one. */
  name?: string;
}

/** OpenRouter's `/models` entry, the fields PageWise reads. */
export interface OpenRouterModelInfo {
  id: string;
  name?: string;
  context_length?: number | null;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
  /** Its levels; `null` takes them all, left out it says nothing of them. */
  reasoning?: { supported_efforts?: string[] | null } | null;
  top_provider?: { max_completion_tokens?: number | null; context_length?: number | null };
}

/** Ollama's `/api/show` reply, the fields PageWise reads. */
export interface OllamaShowInfo {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
  /** Modelfile parameters, one per line (`num_ctx 8192`). */
  parameters?: string;
}

/** One loaded model in Ollama's `/api/ps` reply. */
export interface OllamaPsEntry {
  name?: string;
  model?: string;
  context_length?: number;
}

/**
 * A starting choice per kind and role, offered before the reader picks. Only
 * a suggestion: the list and capabilities decide what is usable.
 */
export const RECOMMENDED_MODELS: Record<ConnectionKind, Partial<Record<RoleId, string>>> = {
  openai: { assistant: "gpt-5.4-mini", quick: "gpt-5.4-nano" },
  deepseek: { assistant: "deepseek-v4-flash" },
  openrouter: { assistant: "openai/gpt-4o-mini", vision: "google/gemini-2.5-flash-lite" },
  ollama: { assistant: "qwen3", vision: "qwen2.5vl" },
  "openai-compatible": {},
};

const PROBE_TIMEOUT_MS = 8_000;
const OLLAMA_PROBE_TIMEOUT_MS = 1_500;

const lists = new Map<string, ListedModel[]>();
const listsInFlight = new Map<string, Promise<ListedModel[]>>();
const openRouter = new Map<string, Map<string, OpenRouterModelInfo>>();
const ollamaShow = new Map<string, OllamaShowInfo | null>();
const ollamaPs = new Map<string, OllamaPsEntry[]>();

const showKey = (connectionId: string, model: string) => `${connectionId}\u0000${model.trim().toLowerCase()}`;

function timeoutSignal(ms: number, signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms);
}

/** Ollama's own API root for an OpenAI-compatible base URL (`…/v1` → `…`). */
export function ollamaApiRoot(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function root(connection: Pick<Connection, "baseURL">): string {
  return connection.baseURL.trim().replace(/\/+$/, "");
}

/**
 * The reader's word on a local address, before a request with a time limit
 * (v47.1 review §2.3): the limit used to run while the dialog was up, so a
 * first Ollama setup timed out and a first question ran on default
 * capabilities. Nothing to ask is the usual case and returns at once.
 */
async function endpointApproved(connection: Pick<Connection, "id">): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invokeCmd("model_endpoint_approve", { connection: connection.id });
  } catch (err) {
    throw new TypeError(`Failed to fetch: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function getJson(connection: Connection, url: string, init: RequestInit & { apiKey?: string } = {}): Promise<unknown> {
  const { apiKey, ...rest } = init;
  const res = await modelFetch(connection, apiKey ? { apiKey } : undefined)(url, rest);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`HTTP ${res.status}${body ? `: ${body.slice(0, 300)}` : ""}`) as Error & { statusCode?: number; url?: string };
    err.statusCode = res.status;
    err.url = url;
    throw err;
  }
  return res.json();
}

const looksEmbedding = (id: string) => /(?:^|[-_/:.])embed/i.test(id);

/** `{ data: [{ id }] }` from an OpenAI-compatible `/models`, chat models only. */
export function parseOpenAiModels(body: unknown, kind: ConnectionKind): ListedModel[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: ListedModel[] = [];
  for (const entry of data as Array<Record<string, unknown>>) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!id || looksEmbedding(id)) continue;
    if (kind === "openai") {
      // The SDK's catalog knows which of OpenAI's models are not language models
      // (embeddings, images, speech, transcription).
      const endpoints = openaiCatalogEntry(id)?.endpoints as Record<string, { operation?: string }> | undefined;
      if (endpoints && !Object.values(endpoints).some((e) => e?.operation === "language")) continue;
    }
    out.push({ id });
  }
  return out;
}

/** OpenRouter's `/models`: the list, and each model's metadata. */
export function parseOpenRouterModels(body: unknown): { models: ListedModel[]; info: Map<string, OpenRouterModelInfo> } {
  const data = (body as { data?: unknown })?.data;
  const info = new Map<string, OpenRouterModelInfo>();
  const models: ListedModel[] = [];
  if (!Array.isArray(data)) return { models, info };
  for (const entry of data as OpenRouterModelInfo[]) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim()) continue;
    const outputs = entry.architecture?.output_modalities;
    if (Array.isArray(outputs) && outputs.length > 0 && !outputs.includes("text")) continue;
    if (Array.isArray(outputs) && outputs.includes("embeddings")) continue;
    info.set(entry.id, entry);
    models.push({ id: entry.id, ...(typeof entry.name === "string" ? { name: entry.name } : {}) });
  }
  return { models, info };
}

/** Ollama's `/api/tags`: the installed models. */
export function parseOllamaTags(body: unknown): ListedModel[] {
  const models = (body as { models?: unknown })?.models;
  if (!Array.isArray(models)) return [];
  const out: ListedModel[] = [];
  for (const m of models as Array<Record<string, unknown>>) {
    const id = typeof m?.name === "string" ? m.name : typeof m?.model === "string" ? m.model : "";
    if (!id) continue;
    const families = (m.details as { families?: unknown } | undefined)?.families;
    const bert = Array.isArray(families) && families.some((f) => typeof f === "string" && /bert$/i.test(f));
    if (looksEmbedding(id) || bert) continue;
    out.push({ id });
  }
  return out;
}

/**
 * The models a connection serves, cached for the session (`refresh` asks
 * again). `apiKey` is a key typed for a test before it is saved. Throws the
 * request's error: the caller words it (`llm-errors.ts`).
 */
export async function listModels(
  connection: Connection,
  opts: { signal?: AbortSignal; refresh?: boolean; apiKey?: string } = {},
): Promise<ListedModel[]> {
  if (!opts.refresh) {
    const cached = lists.get(connection.id);
    if (cached) return cached;
    const inflight = listsInFlight.get(connection.id);
    if (inflight) return inflight;
  }
  const task = (async () => {
    await endpointApproved(connection);
    const signal = timeoutSignal(PROBE_TIMEOUT_MS, opts.signal);
    let models: ListedModel[];
    if (connection.kind === "ollama") {
      models = parseOllamaTags(await getJson(connection, `${ollamaApiRoot(connection.baseURL)}/api/tags`, { signal }));
    } else if (connection.kind === "openrouter") {
      const parsed = parseOpenRouterModels(await getJson(connection, `${root(connection)}/models`, { signal, apiKey: opts.apiKey }));
      openRouter.set(connection.id, parsed.info);
      models = parsed.models;
    } else {
      const [body] = await Promise.all([
        getJson(connection, `${root(connection)}/models`, { signal, apiKey: opts.apiKey }),
        // OpenAI's catalog tells its language models from the rest.
        connection.kind === "openai" ? loadCatalogs() : undefined,
      ]);
      models = parseOpenAiModels(body, connection.kind);
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    lists.set(connection.id, models);
    return models;
  })();
  listsInFlight.set(connection.id, task);
  try {
    return await task;
  } finally {
    if (listsInFlight.get(connection.id) === task) listsInFlight.delete(connection.id);
  }
}

/** The list fetched this session, if any. */
export function cachedModels(connectionId: string): ListedModel[] | undefined {
  return lists.get(connectionId);
}

/** OpenRouter's metadata for `model`, from this session's list (undefined before `listModels`). */
export function openRouterModelInfo(connectionId: string, model: string): OpenRouterModelInfo | undefined {
  return openRouter.get(connectionId)?.get(model.trim());
}

/** Whether OpenRouter's list has been fetched for this connection. */
export function openRouterListed(connectionId: string): boolean {
  return openRouter.has(connectionId);
}

/** Ollama's `/api/show` for `model`, cached for the session; null when Ollama does not answer. */
export async function fetchOllamaShow(connection: Connection, model: string, signal?: AbortSignal): Promise<OllamaShowInfo | null> {
  const key = showKey(connection.id, model);
  if (ollamaShow.has(key) && ollamaShow.get(key) !== null) return ollamaShow.get(key)!;
  try {
    await endpointApproved(connection);
    const body = (await getJson(connection, `${ollamaApiRoot(connection.baseURL)}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: model.trim() }),
      signal: timeoutSignal(OLLAMA_PROBE_TIMEOUT_MS, signal),
    })) as OllamaShowInfo;
    const info = body && typeof body === "object" ? body : null;
    ollamaShow.set(key, info);
    return info;
  } catch {
    ollamaShow.set(key, null);
    return null;
  }
}

/** This session's `/api/show` answer for `model` (undefined: not asked; null: no answer). */
export function cachedOllamaShow(connectionId: string, model: string): OllamaShowInfo | null | undefined {
  return ollamaShow.get(showKey(connectionId, model));
}

/** Ollama's `/api/ps` (the loaded models), asked again on every call; null when Ollama does not answer. */
export async function fetchOllamaPs(connection: Connection, signal?: AbortSignal): Promise<OllamaPsEntry[] | null> {
  try {
    await endpointApproved(connection);
    const body = (await getJson(connection, `${ollamaApiRoot(connection.baseURL)}/api/ps`, {
      signal: timeoutSignal(OLLAMA_PROBE_TIMEOUT_MS, signal),
    })) as { models?: unknown };
    const models = Array.isArray(body?.models) ? (body.models as OllamaPsEntry[]) : [];
    ollamaPs.set(connection.id, models);
    return models;
  } catch {
    return null;
  }
}

/** The running context of `model` in an `/api/ps` reply, if it is loaded. */
export function contextFromPs(models: readonly OllamaPsEntry[] | null | undefined, model: string): number | undefined {
  if (!models) return undefined;
  const want = model.trim().toLowerCase();
  for (const m of models) {
    const names = [m?.name, m?.model]
      .filter((n): n is string => typeof n === "string")
      .map((n) => n.trim().toLowerCase());
    const hit = names.some((n) => n === want || n === `${want}:latest` || `${n}:latest` === want);
    if (hit && typeof m.context_length === "number" && m.context_length > 0) return m.context_length;
  }
  return undefined;
}

/** Whether `/api/ps` has answered for this connection this session. */
export function ollamaPsAsked(connectionId: string): boolean {
  return ollamaPs.has(connectionId);
}

/** The window Ollama last said it runs `model` in (`/api/ps`), if it was loaded then. */
export function cachedOllamaRunningContext(connectionId: string, model: string): number | undefined {
  return contextFromPs(ollamaPs.get(connectionId), model);
}

/** Forget what was learnt about a connection (its URL changed, or it was removed); all with no id. */
export function clearDiscovery(connectionId?: string): void {
  if (connectionId === undefined) {
    lists.clear();
    listsInFlight.clear();
    openRouter.clear();
    ollamaShow.clear();
    ollamaPs.clear();
    return;
  }
  lists.delete(connectionId);
  listsInFlight.delete(connectionId);
  openRouter.delete(connectionId);
  ollamaPs.delete(connectionId);
  for (const key of [...ollamaShow.keys()]) if (key.startsWith(`${connectionId}\u0000`)) ollamaShow.delete(key);
}

onConnectionInvalidated((id) => clearDiscovery(id));
