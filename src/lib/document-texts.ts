/**
 * Of each document something is kept of, a sample of its text (61.0): by it a document is known again when neither its
 * name nor its content is what it was. Written only for those: it is no list of what was opened. Of an encrypted
 * document none is written.
 */
import { createAtomicStore, writeAnew } from "./atomic-store";
import { createStoreRuntime } from "./json-store";
import { memoryOnly } from "./memory-only";
import type { TextSample } from "./text-sample";

const FILE = "document-texts.json";
const KEY = "docs";
/** What is not known again for being past this is still found by its name and its content. */
const MAX_TEXTS = 1_000;

export interface KeptText extends TextSample {
  /** The path the record is under. */
  path: string;
  identity: string;
  at: number;
  /** The record is on its way from this path: a move cut short is finished when that is next opened. */
  from?: string;
  /** Of that move, the stores not moved yet, where the others were: those have the other document's own since. */
  left?: readonly string[];
  /** Another document took its name, and the reader has not said yet whether it is a version of it. */
  asked?: true;
  /** Contents of documents the reader said this is not the record of. */
  not?: string[];
}

const runtime = createStoreRuntime(() => createAtomicStore(FILE));

const good = (t: Partial<KeptText> | null): t is KeptText =>
  typeof t?.path === "string" && typeof t.identity === "string" && typeof t.pages === "number" && typeof t.withText === "number" && typeof t.words === "number" &&
  Array.isArray(t.runs) && t.runs.every((page) => Array.isArray(page) && page.every((run) => typeof run === "number"));

async function read(): Promise<KeptText[]> {
  const raw = await (await runtime.store()).get<unknown>(KEY);
  return Array.isArray(raw) ? raw.filter(good) : [];
}

export const keptTexts = (): Promise<KeptText[]> => runtime.withStoreLock(read);

export async function keptText(path: string): Promise<KeptText | undefined> {
  return (await keptTexts()).find((t) => t.path === path);
}

/** Replace what is kept under `paths` by `next`. */
export async function putTexts(paths: readonly string[], next: readonly KeptText[] = []): Promise<void> {
  await runtime.withStoreLock(() =>
    writeAnew(FILE, runtime, async () => {
      const before = await read();
      const kept = [...before.filter((t) => !paths.includes(t.path)), ...next.filter((t) => !memoryOnly(t.path))];
      const store = await runtime.store();
      await store.set(KEY, kept.sort((a, b) => b.at - a.at).slice(0, MAX_TEXTS));
      try {
        await store.save();
      } catch (err) {
        await store.set(KEY, before);
        throw err;
      }
    }),
  );
}
