import { Channel, invoke, type InvokeArgs } from "@tauri-apps/api/core";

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
    if (isLengthHeader(message)) {
      s.out = new Uint8Array(Number(message.len) || 0);
    } else {
      const chunk = coerceInvokeBytes(message);
      if (!s.out || s.filled + chunk.byteLength > s.out.byteLength) {
        s.failure = new Error("IPC sent more bytes than it announced");
      } else {
        s.out.set(chunk, s.filled);
        s.filled += chunk.byteLength;
      }
    }
    if (s.failure || (s.out && s.filled === s.out.byteLength)) arrived();
  });
  const result = await invokeCmd<unknown>(cmd, { ...args, onChunk });
  if (typeof result !== "number") return coerceInvokeBytes(result);
  if (result === 0) return new Uint8Array(0);
  // Channel messages may land after the command resolves; the length says when all have.
  if (s.filled < result && !s.failure) await allArrived;
  if (s.failure) throw s.failure;
  if (!s.out || s.filled !== result) throw new Error("IPC byte stream ended early");
  return s.out;
}
