/**
 * The stored model configuration: `models.json`, key `models`, written through
 * `createAtomicStore`. Shape: `ModelConfig` (types.ts); rules:
 * docs/MODEL-CONFIG.md. Nothing older is read: validation is structural only,
 * and a missing, unreadable or wrong-shaped file is `EMPTY_CONFIG`.
 *
 * Writes are serialised through one lock (`json-store.ts`), and every change is
 * broadcast to `subscribeModelConfig` listeners — the settings UI, the
 * connection status — so nothing has to be told to refresh.
 *
 * Outside the Tauri shell, and in tests that install no store backend, the
 * file is an in-memory one: `vite` in a browser tab has no Rust to write it.
 */
import { createAtomicStore, deleteStoreFiles, StoreUnreadableError, type StoreHandle } from "../lib/atomic-store";
import { createStoreRuntime } from "../lib/json-store";
import { isTauriRuntime } from "../lib/runtime";
import { deleteKey } from "./keys";
import {
  CONNECTION_ID_RE,
  boundRole,
  CONNECTION_KINDS,
  EMPTY_CONFIG,
  REASONING_ORDER,
  VISION_OFF,
  type AssistantBinding,
  type Connection,
  type ConnectionKind,
  type DeclaredCapabilities,
  type ModelConfig,
  type ReasoningChoice,
  type ReasoningEffort,
  type RoleBinding,
  type Verbosity,
} from "./types";

export const MODELS_FILE = "models.json";
const KEY = "models";

// ── structural validation ────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const isEffort = (v: unknown): v is ReasoningEffort => REASONING_ORDER.includes(v as ReasoningEffort);
const REASONING_CHOICES: readonly ReasoningChoice[] = ["auto", ...REASONING_ORDER];
const VERBOSITIES: readonly Verbosity[] = ["auto", "low", "medium", "high"];

function parseHeaders(v: unknown): Record<string, string> | undefined | null {
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(v)) {
    if (!isString(value)) return null;
    // Never an Authorization header: the key is Rust's to add.
    if (name.trim().toLowerCase() === "authorization") continue;
    out[name] = value;
  }
  return out;
}

function parseDeclared(v: unknown): DeclaredCapabilities | undefined | null {
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const { vision, tools, contextTokens, maxOutputTokens, reasoningEfforts } = v;
  if (typeof vision !== "boolean" || typeof tools !== "boolean") return null;
  if (typeof contextTokens !== "number" || !Number.isFinite(contextTokens) || contextTokens <= 0) return null;
  if (maxOutputTokens !== undefined && (typeof maxOutputTokens !== "number" || !Number.isFinite(maxOutputTokens) || maxOutputTokens <= 0)) return null;
  if (!Array.isArray(reasoningEfforts) || !reasoningEfforts.every(isEffort)) return null;
  return {
    vision,
    tools,
    contextTokens: Math.floor(contextTokens),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens: Math.floor(maxOutputTokens as number) } : {}),
    reasoningEfforts: REASONING_ORDER.filter((e) => reasoningEfforts.includes(e)),
  };
}

function parseConnection(v: unknown): Connection | null {
  if (!isObject(v)) return null;
  const { id, kind, label, baseURL } = v;
  if (!isString(id) || !CONNECTION_ID_RE.test(id)) return null;
  if (!CONNECTION_KINDS.includes(kind as ConnectionKind)) return null;
  if (!isString(label) || !isString(baseURL)) return null;
  const connection: Connection = { id, kind: kind as ConnectionKind, label, baseURL };
  if (kind === "openai-compatible") {
    const headers = parseHeaders(v.headers);
    const declared = parseDeclared(v.declared);
    if (headers === null || declared === null) return null;
    if (headers && Object.keys(headers).length > 0) connection.headers = headers;
    if (declared) connection.declared = declared;
  }
  return connection;
}

function parseBinding(v: unknown): RoleBinding | null | undefined {
  if (v === null) return null;
  if (!isObject(v) || !isString(v.connection) || !isString(v.model) || !v.model.trim()) return undefined;
  return { connection: v.connection, model: v.model };
}

function parseAssistant(v: unknown): AssistantBinding | null | undefined {
  const base = parseBinding(v);
  if (!base) return base;
  const { reasoning, verbosity } = v as Record<string, unknown>;
  if (!REASONING_CHOICES.includes(reasoning as ReasoningChoice)) return undefined;
  if (!VERBOSITIES.includes(verbosity as Verbosity)) return undefined;
  return { ...base, reasoning: reasoning as ReasoningChoice, verbosity: verbosity as Verbosity };
}

/**
 * `raw` as a `ModelConfig`, or `EMPTY_CONFIG` when it is not one. A role that
 * names a connection the file does not have is cleared, as removing that
 * connection would have done.
 */
export function parseModelConfig(raw: unknown): ModelConfig {
  if (!isObject(raw) || raw.version !== 1 || !Array.isArray(raw.connections) || !isObject(raw.roles)) {
    return EMPTY_CONFIG;
  }
  const connections: Connection[] = [];
  for (const entry of raw.connections) {
    const c = parseConnection(entry);
    if (!c || connections.some((x) => x.id === c.id)) return EMPTY_CONFIG;
    connections.push(c);
  }
  const assistant = parseAssistant(raw.roles.assistant ?? null);
  const vision = raw.roles.vision === VISION_OFF ? VISION_OFF : parseBinding(raw.roles.vision ?? null);
  const quick = parseBinding(raw.roles.quick ?? null);
  if (assistant === undefined || vision === undefined || quick === undefined) return EMPTY_CONFIG;
  const known = (b: RoleBinding | null) => (b && connections.some((c) => c.id === b.connection) ? b : null);
  return {
    version: 1,
    connections,
    roles: {
      assistant: known(assistant) as AssistantBinding | null,
      vision: vision === VISION_OFF ? VISION_OFF : known(vision),
      quick: known(quick),
    },
  };
}

// ── the file ─────────────────────────────────────────────────────────────────

let memory: { value: unknown } | null = null;

function memoryHandle(): StoreHandle {
  const mem = (memory ??= { value: undefined });
  return {
    get: async <T>(key: string) => (key === KEY ? (mem.value as T) : undefined),
    set: async (key: string, value: unknown) => {
      if (key === KEY) mem.value = value;
    },
    delete: async (key: string) => {
      const had = key === KEY && mem.value !== undefined;
      if (key === KEY) mem.value = undefined;
      return had;
    },
    has: async (key: string) => key === KEY && mem.value !== undefined,
    keys: async () => (mem.value !== undefined ? [KEY] : []),
    save: async () => {},
  };
}

/** The file through `atomic-store.ts` in the app, or when a test installs a store backend. */
function usesFileStore(): boolean {
  return isTauriRuntime() || (globalThis as Record<string, unknown>).__pagewiseStoreBackend != null;
}

const runtime = createStoreRuntime<StoreHandle>(() => (usesFileStore() ? createAtomicStore(MODELS_FILE) : memoryHandle()));

/** The last config read or written; `EMPTY_CONFIG` until the first read. */
let current: ModelConfig = EMPTY_CONFIG;
let loaded = false;
let loading: Promise<ModelConfig> | null = null;
const listeners = new Set<(config: ModelConfig) => void>();
/** Told when what was learnt about a connection is stale (`discovery.ts` registers, lazily loaded). */
const invalidators = new Set<(connectionId: string) => void>();

/** Called with a connection's id when its URL changes or it is removed. Returns the unsubscribe. */
export function onConnectionInvalidated(fn: (connectionId: string) => void): () => void {
  invalidators.add(fn);
  return () => invalidators.delete(fn);
}

function invalidate(connectionId: string): void {
  for (const fn of invalidators) {
    try {
      fn(connectionId);
    } catch {
      /* ignore */
    }
  }
}

function publish(next: ModelConfig): void {
  const changed = next !== current || !loaded;
  current = next;
  loaded = true;
  if (!changed) return;
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      /* a listener's bug is not the store's */
    }
  }
}

/** The file could not be read, which says nothing of what is in it: read again before anything is written (53.0). */
let readFailed = false;

async function readFile(): Promise<ModelConfig> {
  try {
    const s = await runtime.store();
    const config = parseModelConfig(await s.get<unknown>(KEY));
    readFailed = false;
    return config;
  } catch (err) {
    readFailed = !(err instanceof StoreUnreadableError);
    // Damaged (reported by atomic-store): the reader sets up again.
    return EMPTY_CONFIG;
  }
}

/** The stored config, read once per session and kept current by every write here. */
export function loadModelConfig(): Promise<ModelConfig> {
  if (loaded && !readFailed) return Promise.resolve(current);
  loading ??= readFile().then((config) => {
    loading = null;
    if (!loaded || config !== EMPTY_CONFIG) publish(config);
    return current;
  });
  return loading;
}

/** Read the file again (another window may have written it). */
export async function reloadModelConfig(): Promise<ModelConfig> {
  loaded = false;
  loading = null;
  return loadModelConfig();
}

/** The config as last read or written; `EMPTY_CONFIG` before `loadModelConfig` settles. */
export function getModelConfig(): ModelConfig {
  return current;
}

/** Whether the file has been read this session. */
export function modelConfigLoaded(): boolean {
  return loaded;
}

async function writeFile(config: ModelConfig): Promise<void> {
  const s = await runtime.store();
  try {
    await s.set(KEY, config);
    await s.save();
  } catch (err) {
    if (!(err instanceof StoreUnreadableError)) throw err;
    // An unreadable models.json reads as empty (the spec), and the reader has
    // just set up again: that file is replaced, the way the setup asked for.
    await deleteStoreFiles([MODELS_FILE]);
    runtime.resetStore();
    const fresh = await runtime.store();
    await fresh.set(KEY, config);
    await fresh.save();
  }
}

/**
 * Change the config: `fn` gets the current one and returns the next, which is
 * validated, written and broadcast. Serialised with every other change.
 */
export function updateModelConfig(fn: (config: ModelConfig) => ModelConfig): Promise<ModelConfig> {
  return runtime.withStoreLock(async () => {
    const base = await loadModelConfig();
    // What was set up before is in that file: a change made without it would replace it.
    if (readFailed) throw new Error(`${MODELS_FILE} could not be read`);
    const proposed = fn(base);
    const next = parseModelConfig(proposed);
    // A change that does not validate is refused, never written as an empty file.
    if (next === EMPTY_CONFIG && proposed.connections.length > 0) throw new Error("Invalid model configuration");
    await writeFile(next);
    publish(next);
    return next;
  });
}

/** Replace the whole config. */
export function saveModelConfig(config: ModelConfig): Promise<ModelConfig> {
  return updateModelConfig(() => config);
}

/** Called with the new config after every change. Returns the unsubscribe. */
export function subscribeModelConfig(listener: (config: ModelConfig) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── connections and roles ────────────────────────────────────────────────────

/** A fresh connection id matching `CONNECTION_ID_RE`, unused in `taken`. */
export function newConnectionId(taken: Iterable<string> = current.connections.map((c) => c.id)): string {
  const used = new Set(taken);
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = `c_${Array.from(bytes, (b) => (b % 36).toString(36)).join("")}`;
    if (!used.has(id)) return id;
  }
}

/**
 * A pasted base URL reduced to the API root: no trailing slashes, no
 * `/chat/completions` (the SDK appends it), and a bare Ollama host
 * (`http://localhost:11434`) gets the `/v1` its OpenAI-compatible API lives under.
 */
export function normalizeBaseURL(kind: ConnectionKind, raw: string): string {
  let url = raw.trim().replace(/\/+$/, "");
  url = url.replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
  if (kind === "ollama" && /^https?:\/\/[^/]+:11434$/i.test(url)) url += "/v1";
  return url;
}

/** The origin of a base URL, or "" when it is not a URL. */
export function originOf(baseURL: string): string {
  try {
    return new URL(baseURL).origin;
  } catch {
    return "";
  }
}

/** Keep only what a connection of `kind` may carry. */
function shaped(c: Connection): Connection {
  const out: Connection = { id: c.id, kind: c.kind, label: c.label.trim(), baseURL: normalizeBaseURL(c.kind, c.baseURL) };
  if (c.kind === "openai-compatible") {
    const headers = c.headers ? parseHeaders(c.headers) : undefined;
    if (headers && Object.keys(headers).length > 0) out.headers = headers;
    if (c.declared) out.declared = c.declared;
  }
  return out;
}

export type NewConnection = Omit<Connection, "id"> & { id?: string };

/** Add a connection; returns it as stored (with its id). */
export async function addConnection(input: NewConnection): Promise<Connection> {
  let added: Connection | null = null;
  await updateModelConfig((config) => {
    const id = input.id && CONNECTION_ID_RE.test(input.id) && !config.connections.some((c) => c.id === input.id)
      ? input.id
      : newConnectionId(config.connections.map((c) => c.id));
    added = shaped({ ...input, id });
    return { ...config, connections: [...config.connections, added] };
  });
  return added!;
}

/**
 * Change a connection. Its kind and id never change. A base URL on another
 * origin forgets the key: a stored key is bound to the origin it was saved for.
 */
export async function updateConnection(
  id: string,
  patch: Partial<Omit<Connection, "id" | "kind">>,
): Promise<Connection> {
  let before: Connection | undefined;
  let after: Connection | undefined;
  await updateModelConfig((config) => {
    before = config.connections.find((c) => c.id === id);
    if (!before) throw new Error(`No connection ${id}`);
    after = shaped({ ...before, ...patch, id: before.id, kind: before.kind });
    return { ...config, connections: config.connections.map((c) => (c.id === id ? after! : c)) };
  });
  if (before && after) {
    invalidate(id);
    if (originOf(before.baseURL) !== originOf(after.baseURL)) await deleteKey(after);
  }
  return after!;
}

/** Remove a connection, every role that uses it, and its key. */
export async function removeConnection(id: string): Promise<void> {
  await updateModelConfig((config) => ({
    ...config,
    connections: config.connections.filter((c) => c.id !== id),
    roles: {
      assistant: config.roles.assistant?.connection === id ? null : config.roles.assistant,
      vision: boundRole(config, "vision")?.connection === id ? null : config.roles.vision,
      quick: config.roles.quick?.connection === id ? null : config.roles.quick,
    },
  }));
  invalidate(id);
  await deleteKey({ id });
}

/** Set some role bindings; the others stay. A binding to an unknown connection is cleared. */
export function setRoles(patch: Partial<ModelConfig["roles"]>): Promise<ModelConfig> {
  return updateModelConfig((config) => ({ ...config, roles: { ...config.roles, ...patch } }));
}

/** Change the assistant's reasoning or answer length; no-op without an assistant. */
export function setAssistantOptions(patch: Partial<Pick<AssistantBinding, "reasoning" | "verbosity">>): Promise<ModelConfig> {
  return updateModelConfig((config) =>
    config.roles.assistant ? { ...config, roles: { ...config.roles, assistant: { ...config.roles.assistant, ...patch } } } : config,
  );
}

/** Find a connection in the current config. */
export function connectionById(id: string, config: ModelConfig = current): Connection | undefined {
  return config.connections.find((c) => c.id === id);
}

/**
 * Tests: forget the cached config and the store handle. With `seed`, the
 * in-memory file starts with that value (any shape: it is validated on read).
 */
export function __resetModelStoreForTests(seed?: unknown): void {
  memory = { value: seed };
  current = EMPTY_CONFIG;
  loaded = false;
  readFailed = false;
  loading = null;
  listeners.clear();
  runtime.resetStore();
  runtime.resetLock();
}

/** Tests: the raw in-memory file. */
export function __peekModelStoreForTests(): unknown {
  return memory?.value;
}
