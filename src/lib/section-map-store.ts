/**
 * Section maps, kept (38.0): `section-maps.json`.
 *
 * A map costs one model call per section, so it is written once per document
 * and reused: keyed by the file's content fingerprint when there is one (a
 * renamed or moved file keeps its map), else by path and freshness stamp (a
 * rewritten file gets a new one). It is a cache — losing it costs a rebuild,
 * never the reader's work — so a store that cannot be read is answered with
 * "no map", and Settings' "Clear cached page text" clears it too.
 */
import { createAtomicStore, deleteStoreFiles, writeAnew } from "./atomic-store";
import { createStoreRuntime } from "./json-store";
import { memoryOnly } from "./memory-only";
import { migrateStored, preserveNewer, type Migration } from "./store-migrate";
import type { MappedSection } from "../document/section-map";

const STORE_PATH = "section-maps.json";
const KEY = "maps";
const VERSION = 1;
const MIGRATIONS: readonly Migration[] = [];
/** Maps kept; the least recently saved go first. */
export const MAX_SECTION_MAPS = 60;

interface StoredMap {
  path: string;
  identity?: string;
  stamp?: string;
  savedAt: number;
  sections: MappedSection[];
}

const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));
/** A damaged file is begun again (60.0): until it was, no map was ever kept. */
const locked = <T>(fn: () => Promise<T>): Promise<T> => runtime.withStoreLock(() => writeAnew(STORE_PATH, runtime, fn));
/** Maps of documents opened this session, by path, with the snapshot each was made from. */
interface HeldMap {
  identity?: string;
  stamp?: string;
  sections: MappedSection[];
}
const byPath = new Map<string, HeldMap>();
const listeners = new Set<() => void>();

function isSection(v: unknown): v is MappedSection {
  if (!v || typeof v !== "object") return false;
  const s = v as Partial<MappedSection>;
  return (
    typeof s.title === "string" &&
    typeof s.summary === "string" &&
    Number.isInteger(s.from) &&
    Number.isInteger(s.to) &&
    s.from! >= 1 &&
    s.to! >= s.from!
  );
}

export function sanitizeStoredMaps(raw: unknown): StoredMap[] {
  const outcome = migrateStored(raw, VERSION, MIGRATIONS);
  if (outcome.status !== "current" && outcome.status !== "migrated") return [];
  const maps = (outcome.value as { maps?: unknown }).maps;
  if (!Array.isArray(maps)) return [];
  return maps.flatMap((m): StoredMap[] => {
    if (!m || typeof m !== "object") return [];
    const e = m as Partial<StoredMap>;
    if (typeof e.path !== "string" || !e.path || typeof e.savedAt !== "number" || !Array.isArray(e.sections)) return [];
    const sections = e.sections.filter(isSection);
    if (sections.length === 0) return [];
    return [{
      path: e.path,
      ...(typeof e.identity === "string" ? { identity: e.identity } : {}),
      ...(typeof e.stamp === "string" ? { stamp: e.stamp } : {}),
      savedAt: e.savedAt,
      sections,
    }];
  });
}

async function read(): Promise<{ maps: StoredMap[]; newer: boolean }> {
  const s = await runtime.store();
  const raw = await s.get<unknown>(KEY);
  if (migrateStored(raw, VERSION, MIGRATIONS).status === "newer") {
    await preserveNewer(s, KEY, raw).catch(() => {});
    return { maps: [], newer: true };
  }
  return { maps: sanitizeStoredMaps(raw), newer: false };
}

function matches(m: StoredMap, path: string, identity?: string, stamp?: string): boolean {
  if (identity && m.identity) return m.identity === identity;
  return m.path === path && (m.stamp ?? "") === (stamp ?? "");
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // A view's bug is not the store's to surface.
    }
  }
}

/**
 * The map held for an open document, or null — also null when the file has
 * changed since (a hot reload keeps the path but not the content).
 */
export function sectionMapFor(path: string, identity?: string, stamp?: string): MappedSection[] | null {
  const held = byPath.get(path);
  if (!held) return null;
  if (identity && held.identity) return held.identity === identity ? held.sections : null;
  if (stamp !== undefined && (held.stamp ?? "") !== stamp) return null;
  return held.sections;
}

function hold(path: string, identity: string | undefined, stamp: string | undefined, sections: MappedSection[]): void {
  byPath.set(path, { ...(identity ? { identity } : {}), ...(stamp ? { stamp } : {}), sections });
}

/** Read the stored map for a document into memory; null when there is none. */
export async function loadSectionMap(path: string, identity?: string, stamp?: string): Promise<MappedSection[] | null> {
  try {
    const { maps } = await locked(read);
    const found = maps.find((m) => matches(m, path, identity, stamp));
    if (found) {
      hold(path, identity, stamp, found.sections);
      notify();
      return found.sections;
    }
  } catch {
    // A cache that cannot be read is a cache miss.
  }
  // Whatever was held for this path belongs to another version of the file.
  // (One just built for this very version, not yet written, stays.)
  const held = byPath.get(path);
  if (held && sectionMapFor(path, identity, stamp ?? "") === null) {
    byPath.delete(path);
    notify();
  }
  return held && byPath.has(path) ? held.sections : null;
}

export async function saveSectionMap(
  path: string,
  identity: string | undefined,
  stamp: string | undefined,
  sections: MappedSection[],
): Promise<void> {
  hold(path, identity, stamp, sections);
  notify();
  // Best-effort: the map stays in memory for this session.
  if (!memoryOnly(path)) await write(path, identity, stamp, sections).catch(() => {});
}

export const storedMaps = async () => (await locked(read)).maps;

export const forgetStoredMap = (path: string, identity?: string) => write(path, identity, undefined);

/** `sections` in place of what is stored for the document; without them, nothing. */
async function write(path: string, identity: string | undefined, stamp: string | undefined, sections?: MappedSection[]): Promise<void> {
  await locked(async () => {
    const { maps, newer } = await read();
    if (newer) return;
    const others = maps.filter((m) => !matches(m, path, identity, stamp) && m.path !== path).sort((a, b) => b.savedAt - a.savedAt);
    if (!sections && others.length === maps.length) return;
    // Room is made for a map only when there is one to put in.
    const next: StoredMap[] = sections
      ? [{ path, ...(identity ? { identity } : {}), ...(stamp ? { stamp } : {}), savedAt: Date.now(), sections }, ...others.slice(0, MAX_SECTION_MAPS - 1)]
      : others;
    const s = await runtime.store();
    await s.set(KEY, { version: VERSION, maps: next });
    await s.save();
  });
}

/** How many maps are stored (Settings' cached page text row). */
export async function getSectionMapCount(): Promise<number> {
  try {
    return (await locked(read)).maps.length;
  } catch {
    return 0;
  }
}

const clearListeners = new Set<() => void>();

export function onSectionMapsCleared(fn: () => void): () => void {
  clearListeners.add(fn);
  return () => clearListeners.delete(fn);
}

/** Drop every map (Settings' clear cached page text). */
export async function clearSectionMaps(): Promise<void> {
  byPath.clear();
  for (const fn of clearListeners) fn();
  notify();
  // When it fails there is nothing to do about it.
  await locked(async () => {
    const s = await runtime.store();
    await s.set(KEY, { version: VERSION, maps: [] });
    await s.save();
  }).catch(() => {});
  await deleteStoreFiles([`${STORE_PATH}.damaged`]).catch(() => {});
}

/** A closed document's map leaves memory; the stored copy stays. */
export function forgetSectionMap(path: string): void {
  if (byPath.delete(path)) notify();
}

export function subscribeSectionMaps(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Test seam. */
export function __resetSectionMapsForTests(): void {
  byPath.clear();
  listeners.clear();
  runtime.resetStore();
  runtime.resetLock();
}
