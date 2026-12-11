/**
 * The reader's own checklists, kept across documents (v44).
 *
 * Until v44 a pasted checklist lived in the Record panel's state and was gone
 * when the panel closed: a lawyer reviewing contract #12 pasted the same list
 * twelve times. Running one now keeps it, newest first, and the panel offers
 * it beside the built-in playbooks.
 *
 * `reader-context.json`, not a per-document store: a checklist is the
 * reader's, not the document's — the file the reader-context notes in the
 * agent-native report (§3) would also live in. Small on purpose: a few lists,
 * each a few thousand characters, so it never needs paging or a settings row.
 */
import { createAtomicStore } from "./atomic-store";
import { createStoreRuntime } from "./json-store";

export interface SavedChecklist {
  id: string;
  /** What the panel shows: the first heading or line of the text. */
  name: string;
  /** The checklist as the reader pasted it. */
  text: string;
  savedAt: number;
}

/** Most checklists kept; the oldest run falls off. */
export const MAX_SAVED_CHECKLISTS = 12;
/** Longest checklist kept, in characters — the parser reads 24 items anyway. */
export const MAX_CHECKLIST_TEXT = 4_000;

const STORE_PATH = "reader-context.json";
const KEY = "checklists";
const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

/** A checklist's name: its first heading or line, without list or heading marks. */
export function checklistName(text: string): string {
  const first = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return first.replace(/^(?:#{1,6}\s+|[-*•]\s*(?:\[[ xX]?\]\s*)?|\d+[.)]\s+)/, "").slice(0, 60);
}

/** Stored data as checklists; anything malformed is dropped, never thrown. */
export function sanitizeChecklists(raw: unknown): SavedChecklist[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (c): c is SavedChecklist =>
        !!c &&
        typeof c === "object" &&
        typeof (c as SavedChecklist).id === "string" &&
        typeof (c as SavedChecklist).text === "string" &&
        (c as SavedChecklist).text.trim().length > 0 &&
        typeof (c as SavedChecklist).savedAt === "number",
    )
    .map((c) => ({
      id: c.id,
      text: c.text.slice(0, MAX_CHECKLIST_TEXT),
      name: typeof c.name === "string" && c.name ? c.name.slice(0, 60) : checklistName(c.text),
      savedAt: c.savedAt,
    }))
    .slice(0, MAX_SAVED_CHECKLISTS);
}

async function read(): Promise<SavedChecklist[]> {
  return sanitizeChecklists(await (await runtime.store()).get<unknown>(KEY));
}

async function write(list: SavedChecklist[]): Promise<void> {
  const s = await runtime.store();
  await s.set(KEY, list);
  await s.save();
}

/** The saved checklists, newest first; none when the file cannot be read. */
export async function loadChecklists(): Promise<SavedChecklist[]> {
  return read().catch(() => []);
}

/**
 * Keep a checklist the reader just ran. The same text again moves to the top
 * rather than being kept twice. Returns the list as stored.
 */
export function saveChecklist(text: string, now = Date.now()): Promise<SavedChecklist[]> {
  const body = text.trim().slice(0, MAX_CHECKLIST_TEXT);
  return runtime.withStoreLock(async () => {
    const current = await read();
    if (!body) return current;
    const same = current.find((c) => c.text.trim() === body);
    const entry: SavedChecklist = same
      ? { ...same, savedAt: now }
      : { id: `cl-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: checklistName(body), text: body, savedAt: now };
    const next = [entry, ...current.filter((c) => c.id !== entry.id)].slice(0, MAX_SAVED_CHECKLISTS);
    await write(next);
    return next;
  });
}

/** Forget one saved checklist. Returns the list as stored. */
export function removeChecklist(id: string): Promise<SavedChecklist[]> {
  return runtime.withStoreLock(async () => {
    const next = (await read()).filter((c) => c.id !== id);
    await write(next);
    return next;
  });
}

/** Drop the handle and lock — tests only. */
export function __resetChecklistStoreForTests(): void {
  runtime.resetStore();
  runtime.resetLock();
}
