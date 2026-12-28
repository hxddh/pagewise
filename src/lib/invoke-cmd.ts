import { Channel, invoke, type InvokeArgs } from "@tauri-apps/api/core";

let pageDrawnTold = false;

/**
 * The first page this app has drawn, told once: what the check of the installed app times (52.0, `note_time`), and
 * when macOS takes its own drawing of it away (54.0). `drawn` false: a password or an error is shown instead of one.
 */
export function notePageDrawn(drawn = true): void {
  if (pageDrawnTold) return;
  pageDrawnTold = drawn;
  requestAnimationFrame(() => void invokeCmd<number>("page_drawn_cmd", { drawn }).then(scrollOn).catch(() => {}));
}

/** The reader scrolled the drawing before this page was there (56.0): on to where they got. */
function scrollOn(moved: number): void {
  if (moved) document.querySelector(".pdf-scroller")?.scrollBy({ top: moved, behavior: "instant" });
}

/**
 * invoke() wrapper that normalizes rejections to `Error`.
 *
 * Tauri v2 rejects the invoke promise with the raw deserialized command error,
 * which for our `Result<_, String>` commands is a plain **string**, not an
 * `Error`. Call sites that do `err instanceof Error ? err.message : …` (cancel
 * detection, the document-load catch) would otherwise mis-handle every
 * Rust-side error — collapsing "Encrypted PDF requires a password", "File too
 * large", "PDF extract cancelled", etc. into an empty/unclassified value.
 * Routing file-touching commands through here guarantees callers always see an
 * `Error` whose `.message` is the real Rust cause.
 */
export async function invokeCmd<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e instanceof Error) throw e;
    throw new Error(typeof e === "string" ? e : String(e));
  }
}

/** Bytes as any Tauri IPC path or test double may hand them over. */
export function coerceInvokeBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (Array.isArray(raw)) return new Uint8Array(raw);
  throw new Error("IPC returned an unexpected byte payload");
}

function isLengthHeader(message: unknown): message is { len: number } {
  return !!message && typeof message === "object" && !ArrayBuffer.isView(message) && !(message instanceof ArrayBuffer) && "len" in message;
}

/** Safety timeout for remaining channel chunks after the command itself has resolved. */
const STREAM_SETTLE_TIMEOUT_MS = 30_000;

/**
 * A command that streams bytes through an `onChunk` channel (39.0): a header
 * `{ len }`, then the bytes in order, and the command resolves with the length.
 * The buffer is allocated once from the header, so the file is never held
 * twice here either. A command (or test double) that returns the bytes whole is
 * accepted as before.
 */
export async function invokeBytes(cmd: string, args: Record<string, unknown>): Promise<Uint8Array> {
  const s: { out: Uint8Array | null; filled: number; failure: Error | null } = { out: null, filled: 0, failure: null };
  let arrived: () => void = () => {};
  const allArrived = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const onChunk = new Channel<unknown>((message) => {
    if (s.failure) return;
    try {
      if (isLengthHeader(message)) {
        if (s.out !== null) {
          s.failure = new Error("IPC sent a duplicate length header");
        } else {
          const len = Number(message.len);
          if (!Number.isFinite(len) || len < 0) {
            s.failure = new Error("IPC announced an invalid byte length");
          } else {
            s.out = new Uint8Array(len);
          }
        }
      } else {
        const chunk = coerceInvokeBytes(message);
        if (!s.out || s.filled + chunk.byteLength > s.out.byteLength) {
          s.failure = new Error("IPC sent more bytes than it announced");
        } else {
          s.out.set(chunk, s.filled);
          s.filled += chunk.byteLength;
        }
      }
    } catch (err) {
      s.failure = err instanceof Error ? err : new Error(String(err));
    }
    if (s.failure || (s.out && s.filled === s.out.byteLength)) arrived();
  });
  const result = await invokeCmd<unknown>(cmd, { ...args, onChunk });
  if (typeof result !== "number") return coerceInvokeBytes(result);
  if (result === 0) return new Uint8Array(0);
  // Channel messages may land after the command resolves; bound the wait so a
  // dropped or truncated stream never hangs the loader forever (40.0).
  if (s.filled < result && !s.failure) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      allArrived,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (!s.failure && s.filled < result) {
            s.failure = new Error("IPC byte stream timed out before all bytes arrived");
          }
          resolve();
        }, STREAM_SETTLE_TIMEOUT_MS);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }
  if (s.failure) throw s.failure;
  if (!s.out || s.filled !== result) throw new Error("IPC byte stream ended early");
  return s.out;
}
