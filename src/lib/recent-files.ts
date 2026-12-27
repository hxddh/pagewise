import type { RecentPathStatus } from "./allowed-paths";
import { createAtomicStore } from "./atomic-store";
import { createStoreRuntime } from "./json-store";
import type { ZoomMode } from "./zoom";

const STORE_PATH = "recent.json";
const KEY = "files";
const MAX_RECENT = 10;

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

/**
 * Serializes every store mutation through a single promise chain so concurrent
 * read-modify-write cycles (e.g. startup restore racing a user opening a file)
 * can't interleave and drop entries via last-write-wins.
 */
const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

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

export async function getRecentFiles(): Promise<RecentFile[]> {
  return runtime.withStoreLock(readRecentFiles);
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

export async function addRecentFile(entry: Omit<RecentFile, "openedAt">): Promise<RecentFile[]> {
  return runtime.withStoreLock(async () => {
    const s = await runtime.store();
    const existing = await readRecentFiles();
    const previous = existing.find((f) => f.path === entry.path);
    // Reopening keeps the progress the last visit left, unless the caller
    // says otherwise: "where was I" is the reason the entry exists.
    const next: RecentFile = { ...(previous ?? {}), ...entry, offline: undefined, openedAt: Date.now() };
    const filtered = existing.filter((f) => f.path !== entry.path);
    const updated = [next, ...filtered].slice(0, MAX_RECENT);
    await s.set(KEY, updated);
    await s.save();
    return updated;
  });
}

/**
 * Where the reader is in a document, and what they have. Merged into the
 * existing entry; a document not in the list is not added by this — it is
 * progress on something, not a visit.
 */
export async function updateRecentProgress(
  path: string,
  progress: RecentProgress,
): Promise<RecentFile[]> {
  return runtime.withStoreLock(async () => {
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
    const s = await runtime.store();
    await s.set(KEY, updated);
    await s.save();
    return updated;
  });
}

export async function reconcileRecentFiles(
  statuses: ReadonlyMap<string, RecentPathStatus>,
): Promise<RecentFile[]> {
  return runtime.withStoreLock(async () => {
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
    if (!changed) return existing;
    const s = await runtime.store();
    await s.set(KEY, updated);
    await s.save();
    return updated;
  });
}

export async function removeRecentFile(path: string): Promise<RecentFile[]> {
  return runtime.withStoreLock(async () => {
    const s = await runtime.store();
    const existing = await readRecentFiles();
    const updated = existing.filter((f) => f.path !== path);
    await s.set(KEY, updated);
    await s.save();
    return updated;
  });
}
