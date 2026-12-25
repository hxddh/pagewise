import { Channel, invoke, type InvokeArgs } from "@tauri-apps/api/core";

let pageDrawnTold = false;

// PROBE (temporary, not for release): where the time to the first page goes.
type Probe = { marks: [string, number][]; gaps: [number, number][] };
const probe: Probe = ((globalThis as unknown as { __pw?: Probe }).__pw ??= { marks: [], gaps: [] });
export function mark(name: string): void {
  probe.marks.push([name, Math.round(performance.timeOrigin + performance.now())]);
}
mark("js:first-module");
{
  let last = performance.now();
  const id = setInterval(() => {
    const now = performance.now();
    if (now - last > 60) probe.gaps.push([Math.round(performance.timeOrigin + last), Math.round(now - last)]);
    last = now;
  }, 10);
  setTimeout(() => clearInterval(id), 15000);
  requestAnimationFrame(() => mark("js:first-frame"));
  document.addEventListener("visibilitychange", () => mark(`js:visibility-${document.visibilityState}`));
  mark(`js:visibility-at-start-${document.visibilityState}`);
}
function sendProbe(): void {
  const entries = performance.getEntriesByType("resource").map((e) => {
    const r = e as PerformanceResourceTiming;
    return [r.name.replace(/^.*\//, "").slice(0, 50), Math.round(performance.timeOrigin + r.startTime), Math.round(r.duration)];
  });
  void invoke("probe_report_cmd", { report: JSON.stringify({ origin: Math.round(performance.timeOrigin), ...probe, entries }) });
}

/** The first page this app has drawn, told once: what the check of the installed app times (52.0, `note_time`). */
export function notePageDrawn(): void {
  if (pageDrawnTold) return;
  pageDrawnTold = true;
  mark("js:page-painted");
  requestAnimationFrame(() => { mark("js:page-frame"); void invokeCmd("page_drawn_cmd").catch(() => {}); setTimeout(sendProbe, 0); });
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
  const at = performance.now();
  try {
    const out = await invoke<T>(cmd, args);
    if (!pageDrawnTold) mark(`ipc:${cmd}:${Math.round(performance.now() - at)}ms`);
    return out;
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
