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
  writeStoreFile,
  type StoreHandle,
} from "../lib/atomic-store";
import { prepareMessagesForPersist } from "../lib/persist-messages";
import { hydrateChatMessages, normalizeUIMessages } from "../lib/messages-utils";
import { createStoreRuntime } from "../lib/json-store";
import { clearStoreUnreadable, reportStoreUnreadable, reportWriteFailed, reportWriteSucceeded } from "../lib/store-health";
import { stillThere } from "../lib/file-identity";

interface ChatSidecarRef {
  sidecar: string;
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
  const restored = await restoreStoreFile(name).catch(() => false);
  if (!restored) return [];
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
  }, SAVE_AGAIN_MS);
}

/** `earlier`, then what of `messages` it does not have; a message in both is as `messages` has it. */
function joined(earlier: UIMessage[], messages: UIMessage[]): UIMessage[] {
  const ids = new Set(messages.map((m) => m.id));
  return [...earlier.filter((m) => !ids.has(m.id)), ...messages];
}

/** What the index holds for a document: under its path, or under the one it had before it was renamed. */
async function findStored(store: StoreHandle, path: string, identity?: string): Promise<unknown> {
  const found = await store.get<unknown>(chatKey(path));
  if (!identity) return found;
  const index = await readIdentityIndex(store);
  const oldPath = index[identity];
  if (oldPath === path) return found;
  if (found !== null && found !== undefined) {
    // The file's content changed since it was saved: its new fingerprint finds it after a rename (53.0).
    if (!oldPath || !(await stillThere(oldPath))) {
      await store.set(IDENTITY_INDEX_KEY, { ...index, [identity]: path });
      await store.save().catch(() => {});
    }
    return found;
  }
  if (!oldPath || (await stillThere(oldPath))) return found;
  const moved = await store.get<unknown>(chatKey(oldPath));
  if (moved === null || moved === undefined) return found;
  await store.set(chatKey(path), moved);
  await store.delete(chatKey(oldPath));
  await store.set(IDENTITY_INDEX_KEY, { ...index, [identity]: path });
  await store.save();
  return moved;
}

/**
 * The chat for a document — by path, then by fingerprint.
 *
 * A chat found under another path for a file with this content is moved to
 * the path the file has now, so a renamed document opens with its own
 * conversation rather than an empty one.
 */
export async function loadChat(path: string, identity?: string): Promise<UIMessage[]> {
  const kept = waiting.get(path);
  if (kept?.whole) return hydrateChatMessages(kept.messages);
  try {
    const raw = await runtime.withStoreLock(async () => {
      return findStored(await runtime.store(), path, identity);
    });
    let messages = normalizeUIMessages(await resolveStoredPayload(raw));
    unread.delete(path);
    const unsaved = waiting.get(path);
    if (unsaved) {
      messages = joined(messages, unsaved.messages);
      waiting.set(path, { ...unsaved, messages });
    }
    if (messages.length === 0) return [];
    return hydrateChatMessages(messages);
  } catch {
    unread.set(path, null);
    return waiting.get(path)?.messages ?? [];
  }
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
  const existing = unread.has(path) ? await findStored(store, path, identity) : await store.get<unknown>(chatKey(path));
  if (unread.has(path)) {
    const earlier = unread.get(path) ?? normalizeUIMessages(await resolveStoredPayload(existing));
    unread.set(path, earlier);
    messages = joined(earlier, messages);
  }
  const sidecar = isSidecarRef(existing) ? existing.sidecar : crypto.randomUUID();
  const prepared = prepareMessagesForPersist(messages);
  await writeStoreFile(chatFileName(sidecar), JSON.stringify(prepared));
  await store.set(chatKey(path), { sidecar });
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
