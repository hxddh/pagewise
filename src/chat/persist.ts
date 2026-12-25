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
import { reportWriteFailed, reportWriteSucceeded } from "../lib/store-health";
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
  const text = await readStoreFile(name).catch(() => undefined);
  const parsed = typeof text === "string" ? parseChat(text) : undefined;
  if (parsed !== undefined) return parsed;
  // A conversation file that is missing, unreadable, or corrupt is put back
  // from its newest good backup (39.0/40.0), the damaged one kept beside it.
  const restored = await restoreStoreFile(name).catch(() => false);
  if (!restored) return [];
  const after = await readStoreFile(name).catch(() => null);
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
 * The chat for a document — by path, then by fingerprint.
 *
 * A chat found under another path for a file with this content is moved to
 * the path the file has now, so a renamed document opens with its own
 * conversation rather than an empty one.
 */
export async function loadChat(path: string, identity?: string): Promise<UIMessage[]> {
  try {
    const raw = await runtime.withStoreLock(async () => {
      const store = await runtime.store();
      let found = await store.get<unknown>(chatKey(path));
      if ((found === null || found === undefined) && identity) {
        const index = await readIdentityIndex(store);
        const oldPath = index[identity];
        if (oldPath && oldPath !== path && !(await stillThere(oldPath))) {
          const moved = await store.get<unknown>(chatKey(oldPath));
          if (moved !== null && moved !== undefined) {
            found = moved;
            await store.set(chatKey(path), moved);
            await store.delete(chatKey(oldPath));
            await store.set(IDENTITY_INDEX_KEY, { ...index, [identity]: path });
            await store.save();
          }
        }
      }
      return found;
    });
    const messages = normalizeUIMessages(await resolveStoredPayload(raw));
    if (messages.length === 0) return [];
    return hydrateChatMessages(messages);
  } catch {
    return [];
  }
}

export async function saveChat(
  path: string,
  messages: UIMessage[],
  identity?: string,
): Promise<void> {
  try {
    await writeChat(path, messages, identity);
  } catch (err) {
    reportWriteFailed(STORE_PATH, "conversation");
    throw err;
  }
  reportWriteSucceeded(STORE_PATH);
}

function writeChat(path: string, messages: UIMessage[], identity?: string): Promise<void> {
  return runtime.withStoreLock(async () => {
    const store = await runtime.store();
    const existing = await store.get<unknown>(chatKey(path));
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
  });
}

export async function clearChat(path: string): Promise<void> {
  try {
    await removeChat(path);
  } catch (err) {
    reportWriteFailed(STORE_PATH, "conversation");
    throw err;
  }
  reportWriteSucceeded(STORE_PATH);
}

function removeChat(path: string): Promise<void> {
  return runtime.withStoreLock(async () => {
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
