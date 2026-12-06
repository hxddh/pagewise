/**
 * The `fetch` every model request goes through (39.0): the AI SDK's, the scan
 * model's, the connection tests'.
 *
 * In the app it does not touch the network. It hands the request to Rust
 * (`model_request`, `model_proxy.rs`), which adds the API key only for the
 * provider's own host and streams the answer back through a channel: the status
 * and headers first — so an error body still reaches `llm-errors.ts` — then the
 * body as it arrives, then an end or an error. The key never enters the
 * webview, and the CSP no longer lets the page reach other hosts.
 *
 * Outside the Tauri shell (unit tests, `vite` in a browser tab) there is no
 * Rust to ask, so it falls back to the page's own `fetch` with the key the
 * settings hold. The shell always defines `__TAURI_INTERNALS__`, so the app
 * never takes that path.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { isRealKey } from "./api-key-store";
import { coerceInvokeBytes } from "./invoke-cmd";
import { isTauriRuntime } from "./runtime";
import type { LlmSettings } from "./types";

type KeyedSettings = Pick<LlmSettings, "provider" | "apiKey">;

interface Head {
  status: number;
  statusText?: string;
  headers?: [string, string][];
}

let sequence = 0;

/** The `fetch` for one provider's requests. */
export function modelFetch(settings: KeyedSettings): typeof fetch {
  return (input, init) => (isTauriRuntime() ? viaRust(settings, input, init) : direct(settings, input, init));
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

async function viaRust(settings: KeyedSettings, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  if (signal?.aborted) throw abortReason(signal);
  const headers: [string, string][] = [];
  requestHeaders(input, init).forEach((value, name) => headers.push([name, value]));
  const request = {
    id: `${Date.now().toString(36)}-${(sequence += 1).toString(36)}`,
    url: requestUrl(input),
    method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(),
    headers,
    body: await bodyText(init?.body ?? (input instanceof Request && input.body !== null ? await input.clone().text() : null)),
    provider: settings.provider,
    // A key typed but not yet saved (a connection test); the stored one stays in Rust.
    apiKey: isRealKey(settings.apiKey) ? settings.apiKey.trim() : null,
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

function direct(settings: KeyedSettings, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = requestHeaders(input, init);
  if (isRealKey(settings.apiKey)) headers.set("Authorization", `Bearer ${settings.apiKey.trim()}`);
  else if (settings.provider === "ollama") headers.set("Authorization", "Bearer ollama");
  else headers.delete("Authorization");
  return globalThis.fetch(input, { ...init, headers });
}
