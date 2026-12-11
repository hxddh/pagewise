/**
 * The `fetch` every model request goes through: the AI SDK's, model lists,
 * Ollama's `/api/show` and `/api/ps`, the connection test.
 *
 * In the app it does not touch the network. It hands the request to Rust
 * (`model_request`), naming the connection by its id; Rust looks the
 * connection up in `models.json`, refuses any origin but its `baseURL`'s, adds
 * the stored key for that origin and streams the answer back through a
 * channel: the status and headers first — so an error body still reaches
 * `llm-errors.ts` — then the body as it arrives, then an end or an error. A
 * stored key never enters the webview.
 *
 * `apiKey` is sent only for a session-only key (the OS store refused it,
 * `keys.ts`) or a key typed for a test; Rust holds it to the same origin rule.
 * Ollama connections never send one.
 *
 * Outside the Tauri shell (unit tests, `vite` in a browser tab) there is no
 * Rust to ask, so it falls back to the page's own `fetch` with the session key.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { coerceInvokeBytes } from "../lib/invoke-cmd";
import { isTauriRuntime } from "../lib/runtime";
import { sessionKey } from "./keys";
import type { Connection } from "./types";

interface Head {
  status: number;
  statusText?: string;
  headers?: [string, string][];
}

export interface ModelFetchOptions {
  /** A key typed for a test before it is saved; otherwise the session-only key, if any. */
  apiKey?: string;
}

let sequence = 0;

/** The key this request carries itself, or null: a stored key is added by Rust. */
function carriedKey(connection: Pick<Connection, "id" | "kind">, opts?: ModelFetchOptions): string | null {
  if (connection.kind === "ollama") return null;
  const typed = opts?.apiKey?.trim();
  if (typed) return typed;
  return sessionKey(connection.id) ?? null;
}

/**
 * The `fetch` for one connection's requests. An OpenAI-compatible
 * connection's own headers go on every request — model lists and tests as
 * well as the SDK's — unless the request already sets them.
 */
export function modelFetch(
  connection: Pick<Connection, "id" | "kind" | "headers">,
  opts?: ModelFetchOptions,
): typeof fetch {
  const extra = connection.kind === "openai-compatible" ? Object.entries(connection.headers ?? {}) : [];
  return (input, init) => {
    if (extra.length > 0) {
      const headers = requestHeaders(input, init);
      for (const [name, value] of extra) if (!headers.has(name)) headers.set(name, value);
      init = { ...init, headers };
    }
    return isTauriRuntime() ? viaRust(connection, opts, input, init) : direct(connection, opts, input, init);
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  return new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
}

async function bodyText(body: BodyInit | null | undefined): Promise<string | null> {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return body;
  return new Response(body).text();
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

/** A failure the way `fetch` reports one, so `llm-errors.ts` words it as it did. */
function networkError(detail: string): TypeError {
  return new TypeError(`Failed to fetch: ${detail}`);
}

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

async function viaRust(
  connection: Pick<Connection, "id" | "kind">,
  opts: ModelFetchOptions | undefined,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  if (signal?.aborted) throw abortReason(signal);
  const headers: [string, string][] = [];
  // The SDK writes a stand-in Authorization header; Rust adds the real one.
  requestHeaders(input, init).forEach((value, name) => {
    if (name.toLowerCase() !== "authorization") headers.push([name, value]);
  });
  const key = carriedKey(connection, opts);
  const request = {
    id: `${Date.now().toString(36)}-${(sequence += 1).toString(36)}`,
    url: requestUrl(input),
    method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(),
    headers,
    body: await bodyText(init?.body ?? (input instanceof Request && input.body !== null ? await input.clone().text() : null)),
    connection: connection.id,
    ...(key ? { apiKey: key } : {}),
  };
  if (signal?.aborted) throw abortReason(signal);
  const cancel = () => void invoke("model_request_cancel", { id: request.id }).catch(() => {});

  return new Promise<Response>((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let responded = false;
    let finished = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      // The reader stopped reading (the SDK gave up on the stream): stop in Rust too.
      cancel: () => {
        if (finished) return;
        finish();
        cancel();
      },
    });
    const finish = () => {
      finished = true;
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (err: unknown) => {
      if (finished) return;
      finish();
      if (!responded) reject(err);
      else controller?.error(err);
    };
    const onAbort = () => {
      cancel();
      fail(abortReason(signal!));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const onEvent = new Channel<unknown>((message) => {
      if (finished) return;
      if (message instanceof ArrayBuffer || ArrayBuffer.isView(message) || Array.isArray(message)) {
        controller?.enqueue(coerceInvokeBytes(message));
        return;
      }
      const event = (message ?? {}) as Partial<Head> & { end?: boolean; error?: string };
      if (typeof event.error === "string") {
        fail(networkError(event.error));
      } else if (event.end) {
        finish();
        controller?.close();
      } else if (typeof event.status === "number" && !responded) {
        responded = true;
        const status = event.status >= 200 && event.status <= 599 ? event.status : 502;
        resolve(
          new Response(NULL_BODY_STATUS.has(status) ? null : body, {
            status,
            statusText: event.statusText ?? "",
            headers: event.headers ?? [],
          }),
        );
      }
    });
    invoke("model_request", { request, onEvent }).catch((err: unknown) =>
      fail(networkError(err instanceof Error ? err.message : String(err))),
    );
  });
}

function direct(
  connection: Pick<Connection, "id" | "kind">,
  opts: ModelFetchOptions | undefined,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const headers = requestHeaders(input, init);
  const key = carriedKey(connection, opts);
  if (key) headers.set("Authorization", `Bearer ${key}`);
  else headers.delete("Authorization");
  return globalThis.fetch(input, { ...init, headers });
}
