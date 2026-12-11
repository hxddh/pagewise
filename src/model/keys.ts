/**
 * API keys, as the webview may know them: whether one is stored for a
 * connection, never the key itself (Rust adds it to requests, `fetch.ts`).
 *
 * A key is saved with `set_api_key`, bound to the origin of the connection's
 * base URL at that moment. When the OS store refuses it, the key is kept here,
 * in memory, for this session only, and sent with each request as `apiKey`;
 * nothing is written in plaintext. Docs: docs/MODEL-CONFIG.md.
 */
import { invoke } from "@tauri-apps/api/core";
import { KIND_PRESETS, type Connection, type KeyState } from "./types";

/** `has_api_key` answers, per connection id. Absent = not asked yet. */
const stored = new Map<string, boolean>();
/** Keys the OS store refused, kept for this session only. */
const session = new Map<string, string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* a listener's bug is not the key store's */
    }
  }
}

/** Whether a connection's requests need a key at all (Ollama: never). */
export function needsKey(connection: Pick<Connection, "kind">): boolean {
  return connection.kind !== "ollama" && KIND_PRESETS[connection.kind].keyRequired;
}

/**
 * How the key reaches this connection's requests, from what is known now:
 * `"missing"` until `refreshKeyState` has heard back from the OS store.
 */
export function keyState(connection: Pick<Connection, "id" | "kind">): KeyState {
  if (!needsKey(connection)) return "none";
  if (session.has(connection.id)) return "session";
  return stored.get(connection.id) ? "stored" : "missing";
}

/** Whether the OS store has been asked about this connection this session. */
export function keyStateKnown(connection: Pick<Connection, "id" | "kind">): boolean {
  return !needsKey(connection) || session.has(connection.id) || stored.has(connection.id);
}

/** Ask the OS store whether a key is stored for `connection`. Never throws. */
export async function refreshKeyState(connection: Pick<Connection, "id" | "kind">): Promise<KeyState> {
  if (!needsKey(connection)) return "none";
  let has = false;
  try {
    has = (await invoke<boolean>("has_api_key", { connection: connection.id })) === true;
  } catch {
    has = false;
  }
  if (stored.get(connection.id) !== has) {
    stored.set(connection.id, has);
    notify();
  } else {
    stored.set(connection.id, has);
  }
  return keyState(connection);
}

/** `refreshKeyState` for every connection, in parallel. */
export async function refreshKeyStates(connections: readonly Pick<Connection, "id" | "kind">[]): Promise<void> {
  await Promise.all(connections.map((c) => refreshKeyState(c)));
}

/**
 * Save a key for `connection`, bound to its base URL's origin. `"stored"` when
 * the OS store took it, `"session"` when it refused and the key is kept in
 * memory for this session. An empty key deletes.
 */
export async function saveKey(connection: Pick<Connection, "id" | "kind" | "baseURL">, key: string): Promise<KeyState> {
  const trimmed = key.trim();
  if (!needsKey(connection)) return "none";
  if (!trimmed) {
    await deleteKey(connection);
    return keyState(connection);
  }
  try {
    await invoke("set_api_key", { connection: connection.id, key: trimmed, baseUrl: connection.baseURL });
    session.delete(connection.id);
    stored.set(connection.id, true);
  } catch {
    session.set(connection.id, trimmed);
  }
  notify();
  return keyState(connection);
}

/** Forget a connection's key, stored and session-only. Never throws. */
export async function deleteKey(connection: Pick<Connection, "id">): Promise<void> {
  session.delete(connection.id);
  try {
    await invoke("delete_api_key", { connection: connection.id });
  } catch {
    /* the OS store may be unreachable; nothing of the key is left here */
  }
  stored.set(connection.id, false);
  notify();
}

/** The session-only key for a connection, for `fetch.ts`. */
export function sessionKey(connectionId: string): string | undefined {
  return session.get(connectionId);
}

/** Whether any key lives only in memory this session (the UI says so). */
export function hasSessionKeys(): boolean {
  return session.size > 0;
}

/** Called whenever a key state changes. Returns the unsubscribe. */
export function subscribeKeys(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests: forget everything. */
export function __resetKeysForTests(): void {
  stored.clear();
  session.clear();
  listeners.clear();
}
