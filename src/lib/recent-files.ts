import type { RecentPathStatus } from "./allowed-paths";
import { createAtomicStore, writeAnew } from "./atomic-store";
import { stillThere } from "./file-identity";
import { createStoreRuntime } from "./json-store";
import type { ZoomMode } from "./zoom";

const STORE_PATH = "recent.json";
const KEY = "files";
const MAX_RECENT = 10;
const PLACES_KEY = "places";
const MAX_PLACES = 400;

export interface RecentFile {
  path: string;
  name: string;
  kind: "pdf" | "image";
  openedAt: number;
  /**
   * Where the reader was, and what they had. All optional — entries written
   * before 12.0 have none — and all best-effort: the row in the library reads
   * "page 37 of 120 · 6 in the record · 2 to re-check" from these, and the
   * document reopens at `lastPage` instead of at 1.
   */
  lastPage?: number;
  /** How far down `lastPage` the top of the view was, as a part of the page; below 0 when it began above it (54.0). */
  lastTop?: number;
  /** How it opens next (55.0), for macOS to draw it before the web view can: its zoom, and whether it has a conversation. */
  opens?: { zoom: ZoomMode; talked: boolean };
  totalPages?: number;
  findingCount?: number;
  /** Findings the reader has been asked to re-check — see `finding-trust.ts`. */
  openCount?: number;
  /** True when the file's external drive / share is currently offline (kept, not pruned). */
  offline?: boolean;
}

export type RecentProgress = Pick<
  RecentFile,
  "lastPage" | "lastTop" | "opens" | "totalPages" | "findingCount" | "openCount"
>;

/** Where a document was left. Its row in the list goes after ten others; this stays, and follows a rename (59.0). */
export type Place = Pick<RecentFile, "lastPage" | "lastTop" | "opens" | "totalPages">;
interface StoredPlace extends Place {
  path: string;
  identity?: string;
  at: number;
}

/**
 * Serializes every store mutation through a single promise chain so concurrent
 * read-modify-write cycles (e.g. startup restore racing a user opening a file)
 * can't interleave and drop entries via last-write-wins.
 */
const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));
/** A damaged list is begun again (60.0): until it was, nothing opened was ever on it, nor where it was left. */
const locked = <T>(fn: () => Promise<T>): Promise<T> => runtime.withStoreLock(() => writeAnew(STORE_PATH, runtime, fn));

/** Unlocked read — callers hold the lock (or accept a snapshot) themselves. */
async function readRecentFiles(): Promise<RecentFile[]> {
  const s = await runtime.store();
  return sanitizeRecentFiles(await s.get<unknown>(KEY));
}

function isValidRecentFile(value: unknown): value is RecentFile {
  if (!value || typeof value !== "object") return false;
  const f = value as Partial<RecentFile>;
  return (
    typeof f.path === "string" &&
    typeof f.name === "string" &&
    (f.kind === "pdf" || f.kind === "image") &&
    typeof f.openedAt === "number" &&
    Number.isFinite(f.openedAt)
  );
}

const PROGRESS_KEYS = ["lastPage", "totalPages", "findingCount", "openCount"] as const;

/** A whole positive count, or nothing. A corrupt progress field costs the field, not the row. */
function wholeOrUndefined(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
}

function sanitizeProgress(f: RecentFile): RecentFile {
  const out: RecentFile = {
    path: f.path,
    name: f.name,
    kind: f.kind,
    openedAt: f.openedAt,
    ...(f.offline === true ? { offline: true } : {}),
  };
  for (const k of PROGRESS_KEYS) {
    const v = wholeOrUndefined((f as unknown as Record<string, unknown>)[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof f.lastTop === "number" && Math.abs(f.lastTop) <= 1) out.lastTop = f.lastTop;
  if (f.opens && /^(number|string)$/.test(typeof f.opens.zoom)) out.opens = { zoom: f.opens.zoom, talked: f.opens.talked === true };
  return out;
}

/** Drop malformed entries so corrupt stored data can't flow into the UI. */
function sanitizeRecentFiles(raw: unknown): RecentFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidRecentFile).map(sanitizeProgress);
}

/** The places kept, and those of `rows` that are newer: from before 59.0, or a while back in an earlier version. */
async function readPlaces(rows: readonly RecentFile[]): Promise<Map<string, StoredPlace>> {
  const raw = await (await runtime.store()).get<unknown>(PLACES_KEY);
  const places = new Map<string, StoredPlace>();
  for (const p of (Array.isArray(raw) ? raw : []) as (StoredPlace | null)[]) {
    if (typeof p?.path !== "string" || typeof p.at !== "number") continue;
    places.set(p.path, { ...placeIn(sanitizeProgress(p as unknown as RecentFile)), path: p.path, at: p.at, identity: p.identity });
  }
  for (const row of rows) {
    const kept = places.get(row.path);
    if (row.lastPage && !(kept && kept.at >= row.openedAt)) places.set(row.path, { ...placeIn(row), path: row.path, at: row.openedAt, identity: kept?.identity });
  }
  return places;
}

const placeIn = ({ lastPage, lastTop, opens, totalPages }: Place): Place => ({ lastPage, lastTop, opens, totalPages });

/** The place of the document at `path`: its own, or the one it had under a name it no longer has, or has on a drive that is away. */
async function findPlace(places: ReadonlyMap<string, StoredPlace>, path: string, identity?: string): Promise<StoredPlace | undefined> {
  const own = places.get(path);
  if (own || !identity) return own;
  let away: StoredPlace | undefined;
  for (const p of places.values()) {
    if (p.identity !== identity) continue;
    if (!(await stillThere(p.path, undefined, path))) return p;
    if (!(await stillThere(p.path, identity))) away ??= p;
  }
  return away;
}

export async function placeOf(path: string, identity?: string): Promise<Place | undefined> {
  // After what is being written: the document left a moment ago may be this one, under another name (60.0).
  return locked(async () => findPlace(await readPlaces(await readRecentFiles()), path, identity));
}

async function save(rows: RecentFile[], places: ReadonlyMap<string, StoredPlace>): Promise<RecentFile[]> {
  const s = await runtime.store();
  await s.set(KEY, rows);
  await s.set(PLACES_KEY, [...places.values()].sort((a, b) => b.at - a.at).slice(0, MAX_PLACES));
  await s.save();
  return rows;
}

export async function getRecentFiles(): Promise<RecentFile[]> {
  return locked(readRecentFiles);
}

/**
 * Recent entries the app can still open (PDF or supported image). An entry is
 * only written after the file opened, and since 24.0 that is decided by its
 * content, so its recorded kind is the answer: a PDF saved without an
 * extension, or named `.docx`, opened and has to be reopenable from here too.
 */
export function isOpenableRecent(file: RecentFile): boolean {
  return file.kind === "pdf" || file.kind === "image";
}

export function openableRecentFiles(files: RecentFile[]): RecentFile[] {
  return files.filter(isOpenableRecent);
}

export async function addRecentFile({ identity, ...entry }: Omit<RecentFile, "openedAt"> & { identity?: string }): Promise<RecentFile[]> {
  return locked(async () => {
    const existing = await readRecentFiles();
    const places = await readPlaces(existing);
    const place = await findPlace(places, entry.path, identity);
    const from = place && place.path !== entry.path && !(await stillThere(place.path, undefined, entry.path)) ? place.path : undefined;
    if (place) {
      if (from) places.delete(from);
      places.set(entry.path, { ...place, path: entry.path, ...(identity ? { identity } : {}) });
    }
    const previous = existing.find((f) => f.path === entry.path);
    // Reopening keeps the progress the last visit left, unless the caller
    // says otherwise: "where was I" is the reason the entry exists.
    const next: RecentFile = { ...previous, ...(place && placeIn(place)), ...entry, offline: undefined, openedAt: Date.now() };
    // The row of the name it had stays, but not the place: it would be put back from there.
    const moved = (f: RecentFile) => (f.path === from ? { ...f, ...placeIn({}) } : f);
    const others = existing.filter((f) => f.path !== entry.path).map(moved);
    // Renamed by letter case only: this document, under a spelling it no longer has.
    const respelled = others.find((f) => f.path.toLowerCase() === entry.path.toLowerCase());
    if (respelled && !(await stillThere(respelled.path, undefined, entry.path))) others.splice(others.indexOf(respelled), 1);
    return save([next, ...others].slice(0, MAX_RECENT), places);
  });
}

/**
 * Where the reader is in a document, and what they have. Merged into the
 * existing entry; a document not in the list is not added by this — it is
 * progress on something, not a visit.
 */
export async function updateRecentProgress(
  path: string,
  { identity, ...progress }: RecentProgress & { identity?: string },
): Promise<RecentFile[]> {
  return locked(async () => {
    const existing = await readRecentFiles();
    const index = existing.findIndex((f) => f.path === path);
    if (index < 0) return existing;
    const current = existing[index]!;
    const merged = sanitizeProgress({ ...current, ...progress });
    // A place on another page is not one on this.
    if (progress.lastTop === undefined && merged.lastPage !== current.lastPage) delete merged.lastTop;
    let same =
      merged.lastTop === current.lastTop &&
      merged.opens?.zoom === current.opens?.zoom &&
      merged.opens?.talked === current.opens?.talked;
    for (const k of PROGRESS_KEYS) if (merged[k] !== current[k]) same = false;
    if (same) return existing;
    const updated = existing.slice();
    updated[index] = merged;
    const places = await readPlaces(existing);
    places.set(path, { ...placeIn(merged), path, at: Date.now(), identity: identity ?? places.get(path)?.identity });
    return save(updated, places);
  });
}

/** The document's file has other content now: its place is found by that one (61.0). */
export async function followPlace(path: string, identity: string): Promise<void> {
  await locked(async () => {
    const rows = await readRecentFiles();
    const places = await readPlaces(rows);
    const place = places.get(path);
    if (place && place.identity !== identity) await save(rows, places.set(path, { ...place, identity }));
  });
}

export async function reconcileRecentFiles(
  statuses: ReadonlyMap<string, RecentPathStatus>,
): Promise<RecentFile[]> {
  return locked(async () => {
    const existing = await readRecentFiles();
    if (statuses.size === 0) return existing;
    let changed = false;
    const updated: RecentFile[] = [];
    for (const f of existing) {
      const status = statuses.get(f.path);
      if (status === "denied") {
        changed = true;
        continue;
      }
      if (status === "unknown") {
        updated.push(f);
        continue;
      }
      const wantOffline = status === "offline" ? true : undefined;
      if ((f.offline ? true : undefined) !== wantOffline) {
        changed = true;
        const { offline: _drop, ...rest } = f;
        updated.push(wantOffline ? { ...rest, offline: true } : rest);
      } else {
        updated.push(f);
      }
    }
    return changed ? save(updated, await readPlaces(existing)) : existing;
  });
}

export async function removeRecentFile(path: string): Promise<RecentFile[]> {
  return locked(async () => {
    const existing = await readRecentFiles();
    const places = await readPlaces(existing);
    // The reader wants no trace of it here.
    places.delete(path);
    return save(existing.filter((f) => f.path !== path), places);
  });
}
