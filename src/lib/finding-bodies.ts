/**
 * The reader's kept answers, one file per finding.
 *
 * A finding is a claim, its evidence and — when the reader keeps a whole answer
 * — the answer itself, up to 20,000 characters. All of it used to live in
 * `findings.json`, one document array per file: at the caps it had until 57.0 (5,000
 * findings across documents) the file measured ~104 MB, and *every* edit
 * rewrote all of it on a 400 ms debounce. Keeping one answer re-serialised the
 * four thousand others with it.
 *
 * So the body moves out. `findings.json` keeps the index — claim, evidence,
 * pages, flags — and each body gets its own file under `finding-bodies/`, named
 * by the finding's id. A body edit then writes one ~20 KB file instead of
 * ~104 MB, and the index a flush rewrites is the part that is actually shared.
 *
 * Three rules keep the two copies honest:
 *
 *   - the index holds a body only while the sidecar does not. `externalize`
 *     writes the bodies first and strips them from what it returns, so a crash
 *     between the two writes leaves a body nothing points at, never a finding
 *     pointing at nothing;
 *   - a body that is already beside the index is never re-written. `stored` is
 *     only ids this session has read or written, so a session's first flush
 *     costs one file per body at most — not one per body per flush;
 *   - an inline body in a document this session has not opened is left exactly
 *     where it is. Old files keep loading, and the move happens the first time
 *     their document is opened (that is `hydrateBodies`), so upgrading never
 *     rewrites a store the reader did not touch.
 *
 * Nothing here decides what a body means; the store does. This module only
 * knows ids, bytes and the two places they may be.
 */
import {
  BODIES_DIR,
  backupFileNames,
  bodyFileName,
  deleteStoreFiles,
  listStoreDir,
  readStoreFile,
  writeStoreFile,
} from "./atomic-store";
import { clearStoreUnreadable, reportStoreUnreadable } from "./store-health";
import type { Finding } from "./finding-store";

/** Ids whose body this session has read from, or written to, the sidecar. */
const stored = new Set<string>();
/** Ids whose body has to be written there: new, or moved out of the index. */
const pending = new Set<string>();

const ID_SUFFIX = ".json";

function idOf(name: string): string {
  return name.slice(BODIES_DIR.length + 1, -ID_SUFFIX.length);
}

/** A finding's body must reach the sidecar, even if this id was written before (v31 R-06). */
export function markBodyPending(id: string): void {
  stored.delete(id);
  pending.add(id);
}

/**
 * Attach the bodies already kept beside the index, and mark the ones that still
 * have to move out of it.
 *
 * Called when a document is loaded, which is the moment its record is read —
 * and the moment its inline bodies (written before the split) are worth moving.
 * A sidecar that cannot be read keeps nothing else back: the document opens with
 * what could be, the reader is told which file it was, and `missing` says to read
 * again (54.0; one file held by another program left every kept answer without its
 * text, and nothing said so).
 */
export async function hydrateBodies(findings: Finding[]): Promise<{ findings: Finding[]; missing: boolean }> {
  let missing = false;
  try {
    const present = new Set((await listStoreDir(BODIES_DIR)).map(idOf));
    const wanted = findings.filter((f) => present.has(f.id));
    const bodies = new Map<string, string>();
    // Chunked so a document with hundreds of kept answers does not open with
    // hundreds of concurrent IPC calls.
    for (let i = 0; i < wanted.length; i += 8) {
      const chunk = wanted.slice(i, i + 8);
      const texts = await Promise.all(
        chunk.map(async (f) => {
          const name = bodyFileName(f.id);
          try {
            const text = await readStoreFile(name);
            clearStoreUnreadable(name);
            return text;
          } catch (err) {
            missing = true;
            reportStoreUnreadable(name, String(err), false);
            return null;
          }
        }),
      );
      for (let j = 0; j < chunk.length; j += 1) {
        const raw = texts[j];
        if (typeof raw !== "string") continue;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed !== "string") continue;
          bodies.set(chunk[j]!.id, parsed);
          stored.add(chunk[j]!.id);
        } catch {
          // A body file that cannot be parsed is not a body: the index's copy,
          // if it still has one, stays the authoritative one.
        }
      }
    }
    const hydrated = findings.map((f) => {
      const body = bodies.get(f.id);
      if (body !== undefined) return { ...f, body };
      if (f.body) pending.add(f.id);
      return f;
    });
    clearStoreUnreadable(BODIES_DIR);
    return { findings: hydrated, missing };
  } catch (err) {
    reportStoreUnreadable(BODIES_DIR, String(err), false);
    return { findings, missing: true };
  }
}

/**
 * Write the bodies a flush is about to store, and return the documents as the
 * index should hold them: without the bodies that are now beside it.
 */
export async function externalizeBodies<T extends { findings: Finding[] }>(docs: T[]): Promise<T[]> {
  const writes: [string, string][] = [];
  for (const doc of docs) {
    for (const finding of doc.findings) {
      if (!finding.body) continue;
      if (stored.has(finding.id)) continue;
      if (!pending.has(finding.id)) continue;
      writes.push([finding.id, finding.body]);
    }
  }
  for (let i = 0; i < writes.length; i += 8) {
    await Promise.all(
      writes
        .slice(i, i + 8)
        .map(([id, body]) => writeStoreFile(bodyFileName(id), JSON.stringify(body))),
    );
  }
  for (const [id] of writes) {
    stored.add(id);
    pending.delete(id);
  }
  // A document with nothing to take out is returned as it is, so that its text is not made again (`atomic-store.ts`).
  const beside = (f: Finding) => f.body !== undefined && stored.has(f.id);
  return docs.map((doc) => (doc.findings.some(beside) ? { ...doc, findings: doc.findings.map((f) => (beside(f) ? withoutBody(f) : f)) } : doc));
}

/**
 * Drop the bodies no kept document references any more — nor the last good
 * copy of the record (38.0): restoring it must bring back its kept answers too.
 */
export async function pruneBodies<T extends { findings: Finding[] }>(docs: T[]): Promise<void> {
  const keep = new Set<string>();
  for (const doc of docs) for (const finding of doc.findings) keep.add(finding.id);
  // Every generation a restore could bring back (39.0 keeps five).
  for (const name of backupFileNames(FINDINGS_FILE)) {
    const backup = await readStoreFile(name).catch(() => null);
    // A backup that cannot be read or parsed protects nothing, and stops nothing.
    if (typeof backup !== "string") continue;
    try {
      collectFindingIds(JSON.parse(backup), keep);
    } catch {
      // Not JSON: the backup is skipped, as a restore would skip it.
    }
  }
  const names = await listStoreDir(BODIES_DIR);
  const orphans = names.filter((name) => !keep.has(idOf(name)));
  if (orphans.length === 0) return;
  const results = await Promise.allSettled(orphans.map((name) => deleteStoreFiles([name])));
  for (let i = 0; i < orphans.length; i += 1) {
    if (results[i]?.status !== "fulfilled") continue;
    const id = idOf(orphans[i]!);
    stored.delete(id);
    pending.delete(id);
  }
}

/** The record, whose backups (`store_io.rs`, `keep_last_good`) may still name a body. */
const FINDINGS_FILE = "findings.json";

/** Every finding id in a stored record, wherever its documents sit in the file. */
function collectFindingIds(value: unknown, into: Set<string>, depth = 0): void {
  if (depth > 8 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const v of value) collectFindingIds(v, into, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.findings)) {
    for (const f of obj.findings) {
      const id = (f as { id?: unknown } | null)?.id;
      if (typeof id === "string") into.add(id);
    }
  }
  for (const [k, v] of Object.entries(obj)) if (k !== "findings" || !Array.isArray(v)) collectFindingIds(v, into, depth + 1);
}

function withoutBody(finding: Finding): Finding {
  const { body: _stored, ...rest } = finding;
  return rest;
}

/** Test seam — forget what this session knows about the sidecar. */
export function __resetFindingBodiesForTests(): void {
  stored.clear();
  pending.clear();
}
