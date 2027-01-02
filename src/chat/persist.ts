import type { UIMessage } from "ai";
import {
  CHATS_DIR,
  backupFileNames,
  chatFileName,
  createAtomicStore,
  deleteStoreFiles,
  listStoreDir,
  readStoreFile,
  restoreStoreFile,
  setStoreFileAside,
  writeAnew,
  writeStoreFile,
  type StoreHandle,
} from "../lib/atomic-store";
import { memoryOnly } from "../lib/memory-only";
import { holdsQuotes, prepareMessagesForPersist } from "../lib/persist-messages";
import { hydrateChatMessages, normalizeUIMessages } from "../lib/messages-utils";
import { createStoreRuntime } from "../lib/json-store";
import { clearStoreUnreadable, reportStoreUnreadable, reportWriteFailed, reportWriteSucceeded } from "../lib/store-health";
import { stillThere } from "../lib/file-identity";
import { recordFree } from "../lib/record-hold";

interface ChatSidecarRef {
  sidecar: string;
  /** The content the document had when this was last saved or opened (54.0). */
  identity?: string;
  /** Contents it had before, and the last message of the conversation held on each. */
  past?: Record<string, string>;
  /** The file it had before, with text that has to go, until that is removed (59.0). */
  replaces?: string;
  /** No page's text is in it, nor in its backups: of an encrypted document, begun or cleaned since 59.0. */
  bare?: boolean;
}

function isSidecarRef(value: unknown): value is ChatSidecarRef {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { sidecar?: unknown }).sidecar === "string" &&
    (value as ChatSidecarRef).sidecar.length >= 8
  );
}

async function resolveStoredPayload(raw: unknown): Promise<unknown> {
  if (!isSidecarRef(raw)) return raw;
  const name = chatFileName(raw.sidecar);
  // A read that fails is not a damaged file: no older copy goes over it, and it is not an empty conversation (53.0).
  const text = await readStoreFile(name).catch((err) => {
    reportStoreUnreadable(name, String(err), false);
    throw err;
  });
  clearStoreUnreadable(name);
  const parsed = typeof text === "string" ? parseChat(text) : undefined;
  if (parsed !== undefined) return parsed;
  // A conversation file that is missing or corrupt is put back
  // from its newest good backup (39.0/40.0), the damaged one kept beside it.
  const restored = await restoreStoreFile(name).catch(() => null);
  if (!restored) {
    if (text === null) return [];
    // A backup may be good: nothing is begun over it.
    if (restored === null) throw new Error(`${name} is damaged`);
    // Nothing to put back: its bytes go beside it, where the next question is not written over them (59.0).
    await setStoreFileAside(name);
    reportStoreUnreadable(name, "not a conversation");
    return [];
  }
  const after = await readStoreFile(name);
  return (typeof after === "string" ? parseChat(after) : undefined) ?? [];
}

/** A conversation file's messages array; undefined when it does not parse as an array. */
function parseChat(text: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const STORE_PATH = "pagewise-v3-chats.json";
/**
 * Fingerprint → path, kept beside the chats. A chat is keyed by path because
 * everything in the app addresses a document by path; this index is what lets
 * a renamed file find the chat it had. See `file-identity.ts`.
 */
const IDENTITY_INDEX_KEY = "pagewise:identity-index";

/** Path → when its chat was last saved: kept from 16.0 to 51.0, to drop the oldest by. */
const SAVED_AT_KEY = "pagewise:saved-at";
const RESERVED_KEYS = new Set([IDENTITY_INDEX_KEY, SAVED_AT_KEY]);

function chatKey(path: string): string {
  return path;
}

async function readIdentityIndex(store: StoreHandle): Promise<Record<string, string>> {
  const raw = await store.get<unknown>(IDENTITY_INDEX_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v) out[k] = v;
  }
  return out;
}

/**
 * Serializes every mutation so a 500ms autosave, a document-switch save, a
 * close-flush, and a clear can't interleave their set/delete + save cycles and
 * resurrect a just-cleared chat via last-write-wins.
 */
const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

/**
 * Conversations that are on disk and could not be read when their document opened (53.0). A save puts what was
 * asked since after them, never in their place; null until a save has read what is there.
 */
const unread = new Map<string, UIMessage[] | null>();
/**
 * What could not be saved: tried again until it is, or its conversation is cleared. Any failed save since 54.0:
 * the last answer was dropped when the reader went on to another document. `whole`: it is the whole conversation,
 * not only what was asked since one that could not be read.
 */
const waiting = new Map<string, { messages: UIMessage[]; identity?: string; whole: boolean }>();
const SAVE_AGAIN_MS = 5_000;
let saveAgainTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSaveAgain(): void {
  saveAgainTimer ??= setTimeout(() => {
    saveAgainTimer = undefined;
    // What waits when its turn comes, not now: a save under way may hold something newer.
    for (const path of waiting.keys()) void save(path, () => waiting.get(path)).catch(() => {});
    if (notFollowed.length > 0) void runtime.withStoreLock(async () => follow(await runtime.store())).catch(() => {});
    if (indexWaits) void runtime.withStoreLock(async () => saveIndex(await runtime.store())).catch(() => {});
  }, SAVE_AGAIN_MS);
}

/** The index says a document's new content, and its save failed: after a restart a rename lost the conversation (60.0). */
let indexWaits = false;

async function saveIndex(store: StoreHandle): Promise<void> {
  indexWaits = false;
  await store.save().catch(() => {
    indexWaits = true;
    scheduleSaveAgain();
  });
}

/**
 * Openings at which no conversation could be read, so that what was held under an earlier name or content was not noted
 * to be of this one: done as soon as it can be, in their order, or the next rename or save lost it (60.0).
 */
let notFollowed: { path: string; identity: string }[] = [];

/** Those that can be. Rejects when one before `path`'s own, or of its content, cannot: done out of order, its conversation went to another. */
async function follow(store: StoreHandle, path?: string, identity?: string): Promise<void> {
  const left: typeof notFollowed = [];
  const after = (path?: string, identity?: string) => left.some((l) => l.path === path || l.identity === identity);
  for (const next of notFollowed) {
    if (after(next.path, next.identity) || !(await findStored(store, next.path, next.identity).then(() => true, () => false))) left.push(next);
  }
  notFollowed = left;
  if (left.length > 0) scheduleSaveAgain();
  if (after(path, identity)) throw new Error("the conversation could not be read");
}

/** `earlier`, then what of `messages` it does not have; a message in both is as `messages` has it. */
function joined(earlier: UIMessage[], messages: UIMessage[]): UIMessage[] {
  const ids = new Set(messages.map((m) => m.id));
  return [...earlier.filter((m) => !ids.has(m.id)), ...messages];
}

/**
 * The stored conversation for a document: under its path, or under the one it had before it was renamed. When neither
 * was held on this content, what was held on it elsewhere is put with it (54.0), see `findByContent`.
 */
async function findStored(store: StoreHandle, path: string, identity?: string): Promise<unknown> {
  const found = await store.get<unknown>(chatKey(path));
  if (!identity) return found;
  const index = await readIdentityIndex(store);
  const oldPath = index[identity];
  // A conversation cleared here is not brought back from elsewhere either.
  if (oldPath === path) return found;
  const fresh = found === null || found === undefined;
  const ref = isSidecarRef(found) ? found : undefined;
  const elsewhere = oldPath !== undefined && (await stillThere(oldPath, undefined, path));
  if (ref?.identity === identity && elsewhere) return found;
  const known = ref !== undefined && (ref.identity === identity || ref.past?.[identity] !== undefined);
  const other = known ? null : await findByContent(store, path, identity, oldPath);
  if (fresh && !other) return found;

  let next: unknown = ref ? await renewed(ref, identity) : found;
  if (other?.movedFrom && fresh) next = isSidecarRef(other.raw) ? { ...other.raw, identity } : other.raw;
  else if (other) {
    const mine = normalizeUIMessages(await resolveStoredPayload(found));
    const sidecar = ref?.sidecar ?? crypto.randomUUID();
    await writeStoreFile(chatFileName(sidecar), JSON.stringify(joined(mine, other.messages)));
    // What was joined to it may have such text.
    next = { ...(next as object | null), sidecar, identity, bare: undefined };
  }
  if (other?.movedFrom) await store.delete(chatKey(other.movedFrom));
  await store.set(chatKey(path), next);
  // The file's content changed since it was saved: its new fingerprint finds it after a rename (53.0).
  if (other || !elsewhere) await store.set(IDENTITY_INDEX_KEY, { ...index, [identity]: path });
  if (other) await store.save();
  else await saveIndex(store);
  return next;
}

/** `ref` for the content its document has now, with how far its conversation had come on the one before. */
async function renewed(ref: ChatSidecarRef, identity: string): Promise<ChatSidecarRef> {
  if (!ref.identity || ref.identity === identity) return { ...ref, identity };
  const last = normalizeUIMessages(await resolveStoredPayload(ref)).at(-1)?.id ?? "";
  const { [identity]: _again, ...past } = { ...ref.past, [ref.identity]: last };
  return { ...ref, identity, past };
}

/**
 * The conversation held on this content under another path (54.0): moved from there when its file is gone, for this is
 * that file, renamed. Copied when the file there has other content now: the old "contract.pdf" kept as "contract-v1.pdf",
 * a new one saved under its name, which keeps the conversation too. Null when the same content is still there: this is a copy.
 */
async function findByContent(
  store: StoreHandle,
  path: string,
  identity: string,
  indexed?: string,
): Promise<{ raw: unknown; messages: UIMessage[]; movedFrom?: string } | null> {
  let replaced: { raw: unknown; at?: string; last?: string } | undefined;
  let copied = false;
  for (const p of await store.keys()) {
    if (p === path || RESERVED_KEYS.has(p)) continue;
    const raw = await store.get<unknown>(chatKey(p));
    const ref = isSidecarRef(raw) ? raw : undefined;
    const last = ref?.past?.[identity];
    if (ref?.identity === identity || (p === indexed && !ref?.identity)) {
      if (!(await stillThere(p, undefined, path))) return { raw, messages: normalizeUIMessages(await resolveStoredPayload(raw)), movedFrom: p };
      if (await stillThere(p, identity)) copied = true;
      // All of it, before what another had of it once (60.0).
      else if (!replaced || replaced.last) replaced = { raw, at: p };
    } else if (last) replaced ??= { raw, last };
  }
  if (copied || !replaced) return null;
  const { raw, at, last } = replaced;
  const unsaved = at === undefined ? undefined : waiting.get(at);
  const stored = unsaved?.whole ? [] : normalizeUIMessages(await resolveStoredPayload(raw));
  const all = unsaved ? joined(stored, unsaved.messages) : stored;
  const end = all.findIndex((m) => m.id === last);
  const messages = end < 0 ? all : all.slice(0, end + 1);
  return messages.length > 0 ? { raw, messages } : null;
}

/**
 * The chat for a document — by path, then by fingerprint.
 *
 * A chat found under another path for a file with this content is moved to
 * the path the file has now, so a renamed document opens with its own
 * conversation rather than an empty one.
 */
export async function loadChat(path: string, identity?: string): Promise<UIMessage[]> {
  await recordFree(path);
  try {
    const raw = await runtime.withStoreLock(async () => {
      // What waits is of the content the document has now: written with the one before, a rename lost it. Only here:
      // a save under way may hold something newer, or fail and wait too (60.0).
      const mine = waiting.get(path);
      if (mine && identity) waiting.set(path, { ...mine, identity });
      // Not saved yet when its file was renamed: it goes on under the new name, not the old (59.0). First: what
      // follows can fail as the save did.
      for (const [old, kept] of waiting) {
        if (!identity || kept.identity !== identity || waiting.has(path) || (await stillThere(old, undefined, path))) continue;
        waiting.delete(old);
        waiting.set(path, kept);
        scheduleSaveAgain();
        break;
      }
      const store = await runtime.store();
      await follow(store, path, identity);
      const found = await findStored(store, path, identity);
      return resolveStoredPayload(memoryOnly(path) ? await withoutPages(store, path).catch(() => found) : found);
    });
    let messages = normalizeUIMessages(raw);
    unread.delete(path);
    const unsaved = waiting.get(path);
    if (unsaved) {
      messages = unsaved.whole ? unsaved.messages : joined(messages, unsaved.messages);
      waiting.set(path, { ...unsaved, messages });
    }
    if (messages.length === 0) return [];
    return hydrateChatMessages(messages);
  } catch {
    if (identity) {
      const last = notFollowed.filter((l) => l.path === path).at(-1);
      if (last?.identity !== identity) notFollowed = [...notFollowed, { path, identity }];
      scheduleSaveAgain();
    }
    const kept = waiting.get(path);
    if (kept?.whole) return hydrateChatMessages(kept.messages);
    unread.set(path, null);
    return kept?.messages ?? [];
  }
}

/** The open document's file has other content now, and is not read again yet: its conversation is found by that one (61.0). */
export async function followChat(path: string, identity: string): Promise<void> {
  await runtime.withStoreLock(async () => {
    const unsaved = waiting.get(path);
    if (unsaved) waiting.set(path, { ...unsaved, identity });
    const store = await runtime.store();
    const ref = await store.get<unknown>(chatKey(path));
    if (!isSidecarRef(ref) || ref.identity === identity) return;
    await store.set(chatKey(path), await renewed(ref, identity).catch(() => ({ ...ref, identity })));
    await store.set(IDENTITY_INDEX_KEY, { ...(await readIdentityIndex(store)), [identity]: path });
    await saveIndex(store);
  });
}

/** The index as it is changed to, or as it was: on disk and in memory. */
async function saveEntries(store: StoreHandle, next: Record<string, unknown>): Promise<void> {
  const put = async (entries: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(entries)) await (value === undefined ? store.delete(key) : store.set(key, value));
  };
  const before: Record<string, unknown> = {};
  for (const key of Object.keys(next)) before[key] = await store.get<unknown>(key);
  await put(next);
  await store.save().catch(async (err) => {
    await put(before);
    throw err;
  });
}

/**
 * The conversation of `path` goes under `to`, as one held on this content: the document there now is another (61.0).
 * Rejects, with nothing changed, when it cannot be written.
 */
export async function parkChat(path: string, to: string, identity: string): Promise<void> {
  await runtime.withStoreLock(async () => {
    const store = await runtime.store();
    const unsaved = waiting.get(path);
    if (unsaved) {
      await writeChat(path, unsaved.messages, unsaved.identity);
      waiting.delete(path);
    }
    const raw = await store.get<unknown>(chatKey(path));
    unread.delete(path);
    if (raw === undefined || raw === null) return;
    const { [identity]: _again, ...past } = (isSidecarRef(raw) && raw.past) || {};
    const index = Object.entries(await readIdentityIndex(store)).filter(([, at]) => at !== path);
    await saveEntries(store, {
      [chatKey(to)]: isSidecarRef(raw) ? { ...raw, identity, past } : raw,
      [chatKey(path)]: undefined,
      [IDENTITY_INDEX_KEY]: { ...Object.fromEntries(index), [identity]: to },
    });
  });
}

/** The conversation stored under `from` goes before that of the open document, and is taken from there once it is (61.0). */
export async function adoptChat(from: string, path: string, identity: string): Promise<void> {
  await runtime.withStoreLock(async () => {
    const store = await runtime.store();
    const raw = await store.get<unknown>(chatKey(from));
    if (raw === undefined || raw === null) return;
    if (unread.has(path) || waiting.has(path)) throw new Error("the conversation is not saved yet");
    const own = await store.get<unknown>(chatKey(path));
    const mine = normalizeUIMessages(await resolveStoredPayload(own ?? []));
    let next: unknown = isSidecarRef(raw) ? await renewed(raw, identity) : raw;
    if (mine.length > 0) {
      const earlier = normalizeUIMessages(await resolveStoredPayload(raw));
      const sidecar = isSidecarRef(own) ? own.sidecar : crypto.randomUUID();
      await writeStoreFile(chatFileName(sidecar), JSON.stringify(prepareMessagesForPersist(joined(earlier, mine), memoryOnly(path))));
      next = { ...(next as object), ...(isSidecarRef(own) ? own : {}), sidecar, identity, bare: undefined };
    }
    const index = await readIdentityIndex(store);
    await saveEntries(store, { [chatKey(path)]: next, [chatKey(from)]: undefined, [IDENTITY_INDEX_KEY]: { ...index, [identity]: path } });
  });
}

/** The documents with a conversation, and how many questions are in one. */
export const chatPaths = () => runtime.withStoreLock(async () => (await (await runtime.store()).keys()).filter((path) => !RESERVED_KEYS.has(path)));
export const questionsIn = (path: string) =>
  runtime.withStoreLock(async () =>
    normalizeUIMessages(await resolveStoredPayload((await (await runtime.store()).get<unknown>(chatKey(path))) ?? [])).filter((m) => m.role === "user").length,
  );

/**
 * Take the first lines of the pages read out of a stored conversation: of an encrypted document, written before 59.0.
 * Under a new name whether it has any or not, for its backups may, and go with the old one. The index names that one
 * until it is gone: a removal that failed, or was cut short, is finished the next time.
 */
async function withoutPages(store: StoreHandle, path: string): Promise<unknown> {
  const raw = await withoutReplaced(store, path);
  const messages = normalizeUIMessages(await resolveStoredPayload(raw));
  if (messages.length === 0 || (isSidecarRef(raw) && raw.bare && !holdsQuotes(messages))) return raw;
  const sidecar = crypto.randomUUID();
  await writeStoreFile(chatFileName(sidecar), JSON.stringify(prepareMessagesForPersist(messages, true)));
  await store.set(chatKey(path), { ...(isSidecarRef(raw) ? { ...raw, replaces: raw.sidecar } : {}), sidecar, bare: true });
  await store.save();
  return withoutReplaced(store, path);
}

async function withoutReplaced(store: StoreHandle, path: string): Promise<unknown> {
  const raw = await store.get<unknown>(chatKey(path));
  if (!isSidecarRef(raw) || !raw.replaces) return raw;
  const { replaces, ...next } = raw;
  await deleteStoreFiles([chatFileName(replaces)]);
  // The index's own backups still know it by that name.
  const text = await readStoreFile(chatFileName(next.sidecar)).catch(() => null);
  if (text) await writeStoreFile(chatFileName(replaces), text).catch(() => {});
  await store.set(chatKey(path), next);
  await store.save();
  return next;
}

export const clearChatPages = (path: string) => runtime.withStoreLock(async () => withoutPages(await runtime.store(), path));

/** The documents with a stored conversation. One whose old file is still to go was found to be encrypted already. */
export async function storedChats(): Promise<{ path: string; identity?: string }[]> {
  const store = await runtime.store();
  const found: { path: string; identity?: string }[] = [];
  for (const path of await store.keys()) {
    if (RESERVED_KEYS.has(path)) continue;
    const raw = await runtime.withStoreLock(() => withoutReplaced(store, path));
    if (!isSidecarRef(raw) || !raw.bare) found.push({ path, identity: isSidecarRef(raw) ? raw.identity : undefined });
  }
  return found;
}

/** What was learnt of an answer after its conversation was left (62.0): put with it where it is kept, and nowhere when it is not. */
export async function noteOnMessage(path: string, id: string, kept: object): Promise<void> {
  await runtime.withStoreLock(async () => {
    const noted = (messages: UIMessage[]) => messages.map((m) => (m.id === id ? { ...m, metadata: { ...(m.metadata as object | undefined), ...kept } } : m));
    const unsaved = waiting.get(path);
    if (unsaved) waiting.set(path, { ...unsaved, messages: noted(unsaved.messages) });
    const raw = await (await runtime.store()).get<unknown>(chatKey(path));
    if (!isSidecarRef(raw)) return;
    const messages = normalizeUIMessages(await resolveStoredPayload(raw));
    if (messages.some((m) => m.id === id)) await writeStoreFile(chatFileName(raw.sidecar), JSON.stringify(noted(messages)));
  });
}

export async function saveChat(path: string, messages: UIMessage[], identity?: string): Promise<void> {
  return save(path, () => ({ messages, identity }));
}

async function save(path: string, take: () => { messages: UIMessage[]; identity?: string } | undefined): Promise<void> {
  try {
    // What waits changes under the lock too: a clear made during this save comes after all of it (Codex on #268).
    await runtime.withStoreLock(async () => {
      const what = take();
      if (!what) return;
      try {
        // Damaged, with no good backup: begun again, or no conversation is ever saved after it (61.0).
        await writeAnew(STORE_PATH, runtime, async () => (await runtime.store()).keys());
        await writeChat(path, what.messages, what.identity);
        waiting.delete(path);
      } catch (err) {
        waiting.set(path, { ...what, whole: !unread.has(path) });
        scheduleSaveAgain();
        throw err;
      }
    });
  } catch (err) {
    reportWriteFailed(STORE_PATH, "conversation");
    throw err;
  }
  if (waiting.size === 0) reportWriteSucceeded(STORE_PATH);
}

/** Under the store lock. */
async function writeChat(path: string, messages: UIMessage[], identity?: string): Promise<void> {
  const store = await runtime.store();
  await follow(store, path, identity);
  const existing = unread.has(path) ? await findStored(store, path, identity) : await store.get<unknown>(chatKey(path));
  if (unread.has(path)) {
    const earlier = unread.get(path) ?? normalizeUIMessages(await resolveStoredPayload(existing));
    unread.set(path, earlier);
    messages = joined(earlier, messages);
  }
  const ref: ChatSidecarRef = isSidecarRef(existing) ? { ...existing, bare: (existing.bare && memoryOnly(path)) || undefined } : { sidecar: crypto.randomUUID(), bare: memoryOnly(path) || undefined };
  // The content changed while it was open: what was said before belongs to the one before (54.0).
  const next = identity ? await renewed(ref, identity).catch(() => ({ ...ref, identity })) : ref;
  const prepared = prepareMessagesForPersist(messages, memoryOnly(path));
  await writeStoreFile(chatFileName(next.sidecar), JSON.stringify(prepared));
  await store.set(chatKey(path), next);
  if (identity) {
    const index = await readIdentityIndex(store);
    if (index[identity] !== path) {
      await store.set(IDENTITY_INDEX_KEY, { ...index, [identity]: path });
    }
  }
  await store.save();
}

export async function clearChat(path: string): Promise<void> {
  try {
    await removeChat(path);
  } catch (err) {
    reportWriteFailed(STORE_PATH, "conversation");
    throw err;
  }
  if (waiting.size === 0) reportWriteSucceeded(STORE_PATH);
}

async function removeChat(path: string): Promise<void> {
  return runtime.withStoreLock(async () => {
    waiting.delete(path);
    // What the reader clears is what they see: the conversation that could not be read stays (53.0).
    if (unread.has(path)) return unread.get(path) ? writeChat(path, []) : undefined;
    const store = await runtime.store();
    const existing = await store.get<unknown>(chatKey(path));
    await store.delete(chatKey(path));
    await store.save();
    if (isSidecarRef(existing)) {
      await deleteStoreFiles([chatFileName(existing.sidecar)]).catch(() => {});
    }
  });
}

/**
 * Delete the chat files nothing names any more, left behind by an interrupted
 * write. Best-effort: a failure must never block startup.
 *
 * Conversations themselves are never dropped (52.0). Past the hundredth the
 * oldest was deleted without a word, from the days when every chat sat in one
 * file that each save rewrote; each has had a file of its own since 40.0.
 */
export async function sweepChatFiles(): Promise<void> {
  try {
    await runtime.withStoreLock(async () => {
      const store = await runtime.store();
      // A sidecar an index backup still names is kept too (40.0).
      const liveKeys = (await store.keys()).filter((k) => !RESERVED_KEYS.has(k));
      // The index knows nothing, or was put back from a backup: a conversation it does not name is one begun
      // since that copy, not one left behind (53.0).
      if (liveKeys.length === 0 || (await readStoreFile(`${STORE_PATH}.damaged`)) !== null) return;
      const referenced = new Set<string>();
      for (const k of liveKeys) {
        const val = await store.get<unknown>(k);
        if (isSidecarRef(val)) referenced.add(chatFileName(val.sidecar));
      }
      for (const backupName of backupFileNames(STORE_PATH)) {
        const rawBackup = await readStoreFile(backupName).catch(() => null);
        if (typeof rawBackup !== "string") continue;
        try {
          const parsed = JSON.parse(rawBackup) as Record<string, unknown>;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
          for (const [k, v] of Object.entries(parsed)) {
            if (!RESERVED_KEYS.has(k) && isSidecarRef(v)) {
              referenced.add(chatFileName(v.sidecar));
            }
          }
        } catch {
          // Corrupt backup is skipped, as a restore would skip it.
        }
      }
      const present = await listStoreDir(CHATS_DIR);
      const orphans = present.filter((name) => !referenced.has(name));
      if (orphans.length > 0) {
        await deleteStoreFiles(orphans).catch(() => {});
      }
    });
  } catch {
    /* best-effort cleanup */
  }
}
