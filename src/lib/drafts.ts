import { useCallback, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { createAtomicStore, writeAnew } from "./atomic-store";
import { stillThere } from "./file-identity";
import { createStoreRuntime } from "./json-store";
import { splitQuote } from "./quoted-draft";
import { recordFree, recordHeld } from "./record-hold";
import { reportWriteFailed, reportWriteSucceeded } from "./store-health";

/**
 * What the reader has typed and not sent or saved yet (57.0): the question in the ask box, an earlier question being
 * edited, a conclusion being rewritten. Kept with its document and shown again where it was typed. Never sent, and
 * never made the question or the conclusion, by anything but the reader.
 */
export type DraftKind = "ask" | "question" | "claim";

export const DRAFTS_FILE = "drafts.json";
const KEY = "docs";
/** While typing goes on, it is written this often. */
const WRITE_MS = 2_000;
const MAX_RETRY_MS = 60_000;

interface StoredDrafts {
  path: string;
  /** The file's content, by which a renamed one is known again. */
  identity?: string;
  /** By `slot`. */
  text: Record<string, string>;
  /** They came from the same file on a drive that was away (60.0): kept when empty, or each start would bring what was sent since again. */
  taken?: true;
}

const runtime = createStoreRuntime(() => createAtomicStore(DRAFTS_FILE));
const texts = new Map<string, Record<string, string>>();
const identities = new Map<string, string>();
/** Documents whose stored drafts are in memory. */
const read = new Set<string>();
const dirty = new Set<string>();
/** Where the words of a document renamed while it was open went. */
const moved = new Map<string, string>();
const taken = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;
let writing: Promise<void> = Promise.resolve();

/** `id`: of the message or the conclusion. */
const slot = (kind: DraftKind, id = "") => (kind === "ask" ? kind : `${kind} ${id}`);
/** A passage the ask box took from the page, with nothing said about it, is not something typed. */
const worthKeeping = (key: string, text: string) => (key === "ask" ? splitQuote(text).rest : text).trim() !== "";

function notify(): void {
  for (const listener of listeners) listener();
}

export function draftOf(path: string, kind: DraftKind, id?: string): string | undefined {
  return texts.get(path)?.[slot(kind, id)];
}

/** `undefined`: sent, saved or given up. */
export function setDraft(path: string, kind: DraftKind, text: string | undefined, id?: string): void {
  const key = slot(kind, id);
  const { [key]: was, ...rest } = texts.get(path) ?? {};
  if (was === text) return;
  put(path, text === undefined ? rest : { ...rest, [key]: text });
}

function put(path: string, next: Record<string, string>): void {
  texts.set(path, next);
  // Without a document there is nothing to keep it with.
  if (path) {
    dirty.add(path);
    schedule(WRITE_MS);
  }
  notify();
}

function schedule(ms: number): void {
  timer ??= setTimeout(() => {
    timer = null;
    void flushDrafts();
  }, ms);
}

/** Put a document's stored drafts under what was typed in it before they were read. */
function take(path: string, stored: Record<string, string> | undefined): void {
  read.add(path);
  if (!stored) return;
  const mine = texts.get(path) ?? {};
  const both = { ...stored, ...Object.fromEntries(Object.entries(mine).filter(([key, text]) => worthKeeping(key, text) || !stored[key])) };
  if (stored.ask && mine.ask?.trim() && mine.ask !== stored.ask) both.ask = `${stored.ask}\n${mine.ask}`;
  texts.set(path, both);
}

async function storedDrafts(): Promise<StoredDrafts[]> {
  const raw = await (await runtime.store()).get<unknown>(KEY);
  const good = (d: Partial<StoredDrafts> | null) => typeof d?.path === "string" && Boolean(d.text) && typeof d.text === "object" && Object.values(d.text!).every((t) => typeof t === "string");
  return Array.isArray(raw) ? raw.filter(good) : [];
}

/** Bring a document's drafts into memory, from where it was before it was renamed too. Once per document. */
export async function loadDrafts(path: string, identity?: string): Promise<void> {
  await recordFree(path);
  // Saved again while it was open: by its new content it is found after a rename (60.0).
  const before = identities.get(path);
  if (identity) identities.set(path, identity);
  if (identity && before !== identity && texts.has(path)) {
    dirty.add(path);
    schedule(WRITE_MS);
  }
  // Renamed back to a name it had before in this session: what it has is under the other one (59.0).
  const back = moved.delete(path);
  // Other content, and no words here: those of this content may be under another name (61.0).
  const other = before !== undefined && identity !== undefined && before !== identity && Object.keys(texts.get(path) ?? {}).length === 0;
  if (read.has(path) && !back && !other) return;
  // A renamed one may have words of this session not written yet.
  if (dirty.size > 0) await flushDrafts();
  try {
    await runtime.withStoreLock(async () => {
      const docs = new Map((await storedDrafts()).map((d) => [d.path, d] as const));
      // As they are, where the disk refused the last words.
      for (const p of dirty) {
        if (!read.has(p)) take(p, docs.get(p)?.text);
        docs.set(p, { path: p, identity: identities.get(p) ?? docs.get(p)?.identity, text: texts.get(p) ?? {} });
      }
      let found = back ? undefined : docs.get(path);
      if (found && identity && found.identity !== identity) {
        dirty.add(path);
        schedule(WRITE_MS);
      }
      if (!found && identity) {
        for (const d of docs.values()) {
          if (d.path === path || d.identity !== identity) continue;
          if (await stillThere(d.path, undefined, path)) {
            if (found || (await stillThere(d.path, identity))) continue;
            found = d;
            taken.add(path);
            dirty.add(path);
            schedule(WRITE_MS);
            continue;
          }
          found = d;
          read.add(d.path);
          moved.set(d.path, path);
          texts.delete(d.path);
          taken.delete(path);
          dirty.add(d.path).add(path);
          schedule(WRITE_MS);
          break;
        }
      }
      take(path, found?.text);
    });
  } catch {
    // Read again when something is written.
    return;
  }
  notify();
}

async function write(paths: readonly string[]): Promise<void> {
  const docs = new Map((await storedDrafts()).map((d) => [d.path, d] as const));
  for (const path of paths) {
    if (!read.has(path)) take(path, docs.get(path)?.text);
    const text = Object.fromEntries(Object.entries(texts.get(path) ?? {}).filter(([key, t]) => worthKeeping(key, t)));
    const identity = identities.get(path) ?? docs.get(path)?.identity;
    const copied = taken.has(path) || docs.get(path)?.taken;
    if (Object.keys(text).length > 0 || copied) docs.set(path, { path, ...(identity ? { identity } : {}), text, ...(copied ? { taken: true } : {}) });
    else docs.delete(path);
  }
  const store = await runtime.store();
  await store.set(KEY, [...docs.values()]);
  await store.save();
}

/** Write what is not in the file yet: when the document or the app is left, and while typing goes on. */
export function flushDrafts(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  // Under a name whose record may be another document's, when that is known.
  const paths = [...dirty].filter((path) => !recordHeld(path));
  if (paths.length < dirty.size) schedule(WRITE_MS);
  if (paths.length === 0) return writing;
  for (const path of paths) dirty.delete(path);
  writing = runtime
    .withStoreLock(() =>
      // Unfinished words only: a damaged file is begun again, as the settings are.
      writeAnew(DRAFTS_FILE, runtime, () => write(paths)),
    )
    .then(
      () => {
        failures = 0;
        reportWriteSucceeded(DRAFTS_FILE);
        notify();
      },
      () => {
        for (const path of paths) dirty.add(path);
        failures += 1;
        reportWriteFailed(DRAFTS_FILE, "conversation");
        schedule(Math.min(WRITE_MS * 2 ** Math.min(failures, 20), MAX_RETRY_MS));
      },
    );
  return writing;
}

/** Words stored under `from` go under `to`, with what is there (61.0); `identity`: of their document. Rejects when they cannot be written. */
export async function moveDrafts(from: string, to: string, identity?: string): Promise<void> {
  await flushDrafts();
  await runtime.withStoreLock(async () => {
    const before = await storedDrafts();
    const docs = new Map(before.map((d) => [d.path, d] as const));
    // As they are in memory, where they are: on hold, the last words were not written.
    const live = read.has(from) ? texts.get(from) : undefined;
    const found = live && Object.keys(live).length > 0 ? { text: live } : docs.get(from);
    if (!found) {
      read.delete(from);
      return;
    }
    const mine = texts.get(to) ?? docs.get(to)?.text;
    texts.set(to, mine ?? {});
    take(to, found.text);
    docs.delete(from);
    docs.set(to, { path: to, ...(identity ? { identity } : {}), text: texts.get(to)! });
    const store = await runtime.store();
    await store.set(KEY, [...docs.values()]);
    try {
      await store.save();
    } catch (err) {
      await store.set(KEY, before);
      if (mine) texts.set(to, mine);
      else texts.delete(to);
      throw err;
    }
    // One whose record is on hold has words typed in the other document only.
    if (read.delete(from)) texts.delete(from);
  });
  notify();
}

/** The document is left: a passage its ask box took by itself does not wait there for it to come back. */
export function leaveDrafts(path: string): void {
  const ask = draftOf(path, "ask");
  if (ask !== undefined && !worthKeeping("ask", ask)) setDraft(path, "ask", undefined);
  const to = moved.get(path);
  const late = texts.get(path);
  if (!to || !late || Object.keys(late).length === 0) return;
  // Typed under the old name while the file was opening under its new one (59.0).
  const had = texts.get(to);
  texts.set(to, late);
  take(to, had);
  put(to, texts.get(to)!);
  put(path, {});
}

/** `messageIds`: the conversation as it was read. A question edited that is not in it any more has its words in the ask box. */
export function keepQuestionDrafts(path: string, messageIds: readonly string[]): void {
  // One that is empty may not have been readable.
  if (messageIds.length === 0) return;
  const known = new Set(messageIds.map((id) => slot("question", id)));
  for (const [key, text] of Object.entries(texts.get(path) ?? {})) {
    if (!key.startsWith("question ") || known.has(key)) continue;
    const { [key]: _moved, ...rest } = texts.get(path)!;
    put(path, { ...rest, ask: rest.ask?.trim() ? `${rest.ask}\n${text}` : text });
  }
}

/** The conversation was cleared, and what was being edited in it. */
export function clearQuestionDrafts(path: string): void {
  const all = Object.entries(texts.get(path) ?? {});
  const rest = all.filter(([key]) => !key.startsWith("question "));
  if (rest.length < all.length) put(path, Object.fromEntries(rest));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useDraft(path: string, kind: DraftKind, id?: string): string | undefined {
  return useSyncExternalStore(subscribe, () => draftOf(path, kind, id));
}

/** The ask box's words. The setter stays with its document: a question that could not be sent after another was opened goes back to its own. */
export function useAskDraft(path: string): [string, Dispatch<SetStateAction<string>>] {
  const text = useDraft(path, "ask") ?? "";
  const set = useCallback(
    (next: SetStateAction<string>) => setDraft(path, "ask", (typeof next === "function" ? next(draftOf(path, "ask") ?? "") : next) || undefined),
    [path],
  );
  return [text, set];
}

if (typeof window !== "undefined") {
  window.addEventListener("focus", () => {
    if (failures > 0) void flushDrafts();
  });
  // The page goes away without the close path having run.
  window.addEventListener("pagehide", () => void flushDrafts());
}

export function __resetDraftsForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  failures = 0;
  writing = Promise.resolve();
  for (const state of [texts, identities, read, dirty, moved, taken]) state.clear();
  listeners.clear();
  runtime.resetStore();
}
