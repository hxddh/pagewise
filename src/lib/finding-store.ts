/**
 * What the agent worked out about the document.
 *
 * PageWise's six document tools are all retrieval — outline, search, and four
 * readers. Nothing wrote anything down, so every question started from zero:
 * the agent read page 12, answered, and six questions later read page 12 again
 * from scratch. `compact-run-messages.ts` made that forgetting cheap without
 * making it rare. A finding is the other half: a claim, the pages it came from,
 * and the evidence that supports it, kept after the run ends.
 *
 * Anchored on page numbers, not geometry — the opposite choice from a mark, and
 * for the same underlying reason. A mark is made by dragging over a rectangle,
 * so a rectangle is what the reader actually pointed at. A finding is made by
 * reading page text, and the agent has no coordinates: it never sees the page
 * as a picture. Pinning a claim to a rectangle it did not choose would be an
 * invented anchor, which is worse than a coarse honest one.
 *
 * This is also why findings are not `Mark`s. `addMark` rejects an empty
 * `rects`, correctly — a mark with no rectangle cannot be drawn — and a finding
 * has none to give.
 *
 * SEPARATE STORE FILE, deliberately. At 9.0, adding findings to `marks.json`
 * meant bumping its version, and `sanitizeStoredMarks` returned [] when the
 * version did not match: every existing reader's marks would have been
 * silently discarded on first launch. 12.0 gave both stores a migration chain
 * (`store-migrate.ts`) so a version can change without that; the two files
 * stay separate because they are different things, not because merging them
 * would still be destructive.
 *
 * APPEND AND REVISE, never edit. A finding is never rewritten in place. When
 * later reading contradicts an earlier claim, a new finding is written carrying
 * `supersedes` and `why`, and the old text stays exactly as it was. An agent
 * that can only append accumulates contradictions; one that can silently
 * overwrite leaves no trace of having been wrong. Both are worse than a record
 * that says what it changed its mind about.
 */
import { createAtomicStore } from "./atomic-store";
import { migrateStored, type Migration } from "./store-migrate";
import { createDocumentStore } from "./document-store";
import { createPathListeners, createStoreRuntime } from "./json-store";
import {
  externalizeBodies,
  hydrateBodies,
  markBodyPending,
  pruneBodies,
  __resetFindingBodiesForTests,
} from "./finding-bodies";

const STORE_PATH = "findings.json";
const KEY = "findings";
/**
 * Written as 2. 42.0 wrote 3 for its optional Playbook / Matrix fields
 * (`group`, `key`, `verdict`, `value`), but those are optional additions a 41
 * build already accepts — and a 41 build treats a v3 file as written by a
 * later PageWise, hides every finding and refuses every write. So the file
 * stays at 2, and a v3 file 42.0 already wrote is read as 2 (`READS_AS_CURRENT`).
 */
const VERSION = 2;
/** Later versions whose shape is exactly a v2 blob's with optional fields added. */
const READS_AS_CURRENT = new Set([3]);

/** A v3 blob (42.0) is a v2 blob with optional fields: read it as current. */
export function normalizeFindingsBlob(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const v = (raw as { version?: unknown }).version;
  if (typeof v === "number" && READS_AS_CURRENT.has(v)) {
    return { ...(raw as Record<string, unknown>), version: VERSION };
  }
  return raw;
}

const MIGRATIONS: readonly Migration[] = [
  // 1 → 2: `body`, `source`, `confirmedAt` on a finding and `identity` on a
  // document are all optional additions. A v1 blob is a valid v2 blob.
  { from: 1, migrate: (raw) => raw },
];

export type FindingVerdict = "ok" | "risk" | "missing" | "info";
const VALID_VERDICTS = new Set<string>(["ok", "risk", "missing", "info"]);

/**
 * Findings the assistant may bring one document to, and it is told when it has. A defence against runaway state,
 * not a policy: what the reader keeps is never refused, nor is anything already stored left out (57.0).
 */
export const MAX_FINDINGS_PER_DOC = 500;
/** Longest claim the assistant may record. One sentence is the intent; this is the backstop. */
export const MAX_CLAIM_TEXT = 500;
/** Longest evidence quote stored, matching the mark snapshot cap. */
export const MAX_EVIDENCE_TEXT = 1_000;
/**
 * Longest full answer a reader may keep. The claim is one sentence and the
 * body is the whole answer it was cut from; a body longer than this is a
 * transcript, and the transcript already exists.
 */
export const MAX_BODY_TEXT = 20_000;
/** Most pages one finding may cite. A claim spanning more is not one claim. */
export const MAX_FINDING_PAGES = 20;
/**
 * Coalesce a burst of writes into one flush, as the mark store does.
 *
 * Longer than the mark store's 400 ms since 20.0, deliberately: this file is
 * the big one. A flush rewrites the whole index — 393 bytes a finding as
 * measured in `store-write-amplification.test.ts`, so ~2 MB at the
 * 5,000-finding cap with ordinary claims and evidence, ~8 MB if every one were
 * at the 1,500-character caps — and the reader's bodies, the other ~100 MB of
 * the old single file, are written per finding beside it now
 * (`finding-bodies.ts`). Waiting 1.5 s costs nothing a reader can see: the
 * record is served from memory, and document close, document switch and window
 * unload all flush without waiting.
 */
const FLUSH_DELAY_MS = 1500;

export interface Finding {
  id: string;
  /** 1-based, ascending, deduplicated. Never empty — see `addFinding`. */
  pages: number[];
  /** What was established. */
  claim: string;
  /** What on those pages supports it. */
  evidence: string;
  /** The id this finding replaces, when it is a revision. */
  supersedes?: string;
  /** Why the earlier claim was wrong. Only meaningful beside `supersedes`. */
  why?: string;
  /** The reader struck this out. It never re-enters the agent's context. */
  struck?: boolean;
  /**
   * Who wrote it. Absent means the assistant, which is every finding written
   * before 9.2 and most of them after — so the common case stores nothing
   * extra, the same way a text mark omits `kind`.
   *
   * It is not cosmetic. A reader keeping an answer and the assistant recording
   * an inference are different acts, and a record that cannot tell them apart
   * is the failure mode this whole thing has to avoid.
   */
  author?: "reader";
  createdAt: number;
  /** The file's stamp when it was written — see `findingsAreStale`. */
  stamp: string;
  /** The content it was written on: a file only touched or copied keeps its record current, as with marks (53.0). */
  identity?: string;
  /**
   * The whole answer this was kept from, as Markdown. Only a reader's kept
   * answer has one; the claim is its one-line summary. Until 12.0 the first
   * 500 characters of the answer WERE the record of it, and a table, a list,
   * or the qualifying sentence at the end were simply gone.
   */
  body?: string;
  /** The answer it came from, so the record can lead back to it. */
  source?: { messageId: string };
  /**
   * When the reader said "I checked this". Set by editing the claim or by
   * confirming it outright; it is the one trust state only a person can
   * grant — see `finding-trust.ts`.
   */
  confirmedAt?: number;
  /** Optional Playbook / Matrix section group (e.g. "Liability", "Profitability", 42.0). */
  group?: string;
  /** Optional Playbook / Matrix field name (e.g. "Liability Cap", "Revenue", 42.0). */
  key?: string;
  /** Optional review verdict for structured extraction matrices (42.0). */
  verdict?: FindingVerdict;
  /** Optional short extracted value shown in Matrix view (42.0). */
  value?: string;
  /**
   * Where an entry came from when it was neither the assistant's reading nor
   * the reader's own words (v42.1). Kept apart from `author` on purpose: a 41
   * build only accepts an absent or `"reader"` author, and drops a finding
   * whose author it does not know — so the origin rides in a field 41 ignores.
   *
   *   - `sample`: seeded on the bundled sample document; no model ran.
   *   - `pdf-annotation`: a note somebody wrote in the PDF, kept by the reader.
   */
  origin?: FindingOrigin;
  /** Who wrote the PDF annotation, as the file says (`origin: "pdf-annotation"`). */
  originAuthor?: string;
  /** Identifies the PDF annotation this was kept from — page, rect, contents — for dedupe. */
  annotationRef?: string;
}

export type FindingOrigin = "sample" | "pdf-annotation";
const VALID_ORIGINS = new Set<string>(["sample", "pdf-annotation"]);

interface StoredDoc {
  path: string;
  /**
   * Content fingerprint of the file these were written on — see
   * `file-identity.ts`. Lets a renamed or moved file find its record again.
   * Absent for documents last opened before 12.0.
   */
  identity?: string;
  findings: Finding[];
}

interface StoredFindings {
  version: number;
  docs: StoredDoc[];
}

const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

/** The content and stamp each open document was loaded with. */
const openFile = new Map<string, { identity?: string; stamp?: string }>();

/** The content fingerprint that goes with `stamp`, when that is the open file's. */
function contentOf(path: string, stamp: string): { identity?: string } {
  const open = openFile.get(path);
  return { identity: open?.stamp === stamp ? open.identity : undefined };
}

/**
 * Findings are the agent's record of the document: an unserialized
 * read-modify-write loses entries to last-write-wins, and a write that fails
 * must not drop what the record has not saved yet. The shared store owns both.
 */
const findings = createDocumentStore<StoredDoc, Finding>(runtime, {
  file: STORE_PATH,
  writeKind: "findings",
  key: KEY,
  version: VERSION,
  migrations: MIGRATIONS,
  normalizeRaw: normalizeFindingsBlob,
  flushDelayMs: FLUSH_DELAY_MS,
  sanitize: sanitizeStoredFindings,
  entriesOf: (doc) => doc.findings,
  build: (path, entries, identity) => ({ path, findings: entries, ...(identity ? { identity } : {}) }),
  sort: sortFindings,
  copy: (entries) => {
    const ids = new Map(entries.map((f) => [f.id, crypto.randomUUID()] as const));
    return entries.map((f) => {
      const id = ids.get(f.id)!;
      if (f.body) markBodyPending(id, f.body);
      return { ...f, id, ...(f.supersedes ? { supersedes: ids.get(f.supersedes) ?? f.supersedes } : {}) };
    });
  },
  onRead: (path) => {
    const { identity, stamp } = openFile.get(path) ?? {};
    // An entry from before 53.0 has no fingerprint; one with the file's own stamp was written on these bytes.
    const behind = (f: Finding) => (f.identity === identity ? f.stamp !== stamp : !f.identity && f.stamp === stamp);
    if (identity && stamp && getFindings(path).some(behind)) {
      mutate(path, getFindings(path).map((f) => (behind(f) ? { ...f, identity, stamp } : f)));
    } else listeners.notify(path);
  },
  // The bodies live beside the index, one file per finding — see
  // `finding-bodies.ts` for why, and for the two rules that keep the two
  // copies from disagreeing.
  sidecar: { externalize: externalizeBodies, prune: pruneBodies },
});

/** Ascending, deduplicated, whole, ≥ 1, and capped. */
export function normalizePages(raw: readonly number[]): number[] {
  const seen = new Set<number>();
  for (const n of raw) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) continue;
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b).slice(0, MAX_FINDING_PAGES);
}

function isValidFinding(value: unknown): value is Finding {
  if (!value || typeof value !== "object") return false;
  const f = value as Partial<Finding>;
  return (
    typeof f.id === "string" &&
    f.id.length > 0 &&
    Array.isArray(f.pages) &&
    f.pages.length > 0 &&
    f.pages.every((p) => typeof p === "number" && Number.isInteger(p) && p >= 1) &&
    typeof f.claim === "string" &&
    f.claim.length > 0 &&
    typeof f.evidence === "string" &&
    typeof f.createdAt === "number" &&
    Number.isFinite(f.createdAt) &&
    typeof f.stamp === "string" &&
    (f.identity === undefined || typeof f.identity === "string") &&
    (f.supersedes === undefined || typeof f.supersedes === "string") &&
    (f.why === undefined || typeof f.why === "string") &&
    (f.struck === undefined || typeof f.struck === "boolean") &&
    (f.author === undefined || f.author === "reader") &&
    (f.body === undefined || typeof f.body === "string") &&
    (f.source === undefined ||
      (typeof f.source === "object" &&
        f.source !== null &&
        typeof (f.source as { messageId?: unknown }).messageId === "string")) &&
    (f.confirmedAt === undefined ||
      (typeof f.confirmedAt === "number" && Number.isFinite(f.confirmedAt))) &&
    (f.group === undefined || typeof f.group === "string") &&
    (f.key === undefined || typeof f.key === "string") &&
    (f.verdict === undefined || (typeof f.verdict === "string" && VALID_VERDICTS.has(f.verdict))) &&
    (f.value === undefined || typeof f.value === "string") &&
    (f.origin === undefined || (typeof f.origin === "string" && VALID_ORIGINS.has(f.origin))) &&
    (f.originAuthor === undefined || typeof f.originAuthor === "string") &&
    (f.annotationRef === undefined || typeof f.annotationRef === "string")
  );
}

/**
 * Coerce arbitrary stored data into findings.
 *
 * Corrupt state must never block a document from opening. A finding with no
 * pages is dropped rather than kept: an unanchored claim is the one thing this
 * record must never show, because the reader cannot check it against anything.
 */
export function sanitizeStoredFindings(raw: unknown): StoredDoc[] {
  const outcome = migrateStored(normalizeFindingsBlob(raw), VERSION, MIGRATIONS);
  if (outcome.status !== "current" && outcome.status !== "migrated") return [];
  const parsed = outcome.value as Partial<StoredFindings>;
  if (!Array.isArray(parsed.docs)) return [];
  const out: StoredDoc[] = [];
  for (const doc of parsed.docs) {
    if (!doc || typeof doc !== "object") continue;
    const d = doc as Partial<StoredDoc>;
    if (typeof d.path !== "string" || !d.path || !Array.isArray(d.findings)) continue;
    const findings = d.findings.filter(isValidFinding);
    if (findings.length === 0) continue;
    out.push({
      path: d.path,
      findings,
      ...(typeof d.identity === "string" && d.identity ? { identity: d.identity } : {}),
    });
  }
  return out;
}

/**
 * Findings changed for a document — the sidebar redraws.
 *
 * The open document's findings are served from memory, so the sidebar never
 * awaits disk; the store is the durable copy.
 */
const listeners = createPathListeners();

type FindingListener = (path: string) => void;

export function subscribeFindings(listener: FindingListener): () => void {
  return listeners.subscribe(listener);
}

/** Every finding for `path`, oldest first — including struck and superseded. */
/**
 * `asOf` is unused here: the store revision a memoized caller read at, passed so
 * the React Compiler sees the read depends on it (47.0).
 */
export function getFindings(path: string, asOf?: unknown): Finding[] {
  void asOf;
  return findings.cached(path) ?? [];
}

const supersededCache = new WeakMap<readonly Finding[], Set<string>>();

/** True when some later finding replaced this one — O(1) amortized via WeakMap (41.0). */
export function isSuperseded(list: readonly Finding[], id: string): boolean {
  let set = supersededCache.get(list);
  if (!set) {
    set = new Set<string>();
    for (const f of list) {
      if (f.supersedes) set.add(f.supersedes);
    }
    supersededCache.set(list, set);
  }
  return set.has(id);
}

/**
 * How many leading characters of an id identify a finding to the agent.
 *
 * `record (replaces)` takes an id, and nothing ever gave the agent one. Within a
 * single run `record` returns it, so the agent can correct what it just
 * wrote; across runs — which is the only reason this store is on disk — the
 * record note listed claims and pages and no identifier at all, while ending
 * with "use record (replaces) to correct it". The instruction was unfollowable.
 *
 * A full `crypto.randomUUID()` is 36 characters. Spending 38 of a 2,000-char
 * record budget per line on an identifier would take roughly a fifth of the
 * record away from the claims it exists to carry — and that budget is paid on
 * every question. Six hex characters is 16.7M values against a 500-finding
 * per-document cap, and `resolveFindingId` refuses an ambiguous one rather than
 * guessing, so the short form costs a handful of characters and can never
 * silently revise the wrong claim.
 */
export const FINDING_HANDLE_LEN = 6;

/** The short form of an id, as the agent is shown it. */
export function findingHandle(id: string): string {
  return id.replace(/-/g, "").slice(0, FINDING_HANDLE_LEN);
}

/**
 * Turn what the agent said back into a finding id.
 *
 * Exact ids still work — the agent has one for anything `record` returned
 * in this run — so the short handle is an addition, not a replacement. A prefix
 * matching more than one finding resolves to null: revising the wrong claim is
 * worse than refusing, because the record is what the next run is told.
 */
export function resolveFindingId(path: string, handle: string): string | null {
  const wanted = handle.trim();
  if (!wanted) return null;
  const all = getFindings(path);
  if (all.some((f) => f.id === wanted)) return wanted;
  const folded = wanted.replace(/-/g, "").toLowerCase();
  if (!folded) return null;
  const matches = all.filter((f) => f.id.replace(/-/g, "").toLowerCase().startsWith(folded));
  return matches.length === 1 ? matches[0]!.id : null;
}

/**
 * What the agent is entitled to be told on the next turn.
 *
 * Struck findings are excluded because the reader said they were wrong, and a
 * memory the reader cannot correct is a liability rather than a feature.
 * Superseded ones are excluded because the revision replaced them — both are
 * still shown in the sidebar, where the history is the point.
 */
export function activeFindings(path: string): Finding[] {
  const all = getFindings(path);
  return all.filter((f) => !f.struck && !isSuperseded(all, f.id));
}

const NO_FINDINGS: readonly Finding[] = Object.freeze([]);
const activeCache = new WeakMap<readonly Finding[], readonly Finding[]>();

/**
 * `activeFindings` as a store snapshot (47.0): the same array until the
 * document's findings change, so a component can read it with
 * `useSyncExternalStore(subscribeFindings, …)` instead of a revision counter.
 */
export function activeFindingsSnapshot(path: string): readonly Finding[] {
  const all = findings.cached(path);
  if (!all || all.length === 0) return NO_FINDINGS;
  let active = activeCache.get(all);
  if (!active) {
    active = all.filter((f) => !f.struck && !isSuperseded(all, f.id));
    activeCache.set(all, active);
  }
  return active;
}

export function findingsOnPage(path: string, page: number): Finding[] {
  return getFindings(path).filter((f) => f.pages.includes(page));
}

/**
 * Findings written against a different version of the file than the one open.
 *
 * Kept and flagged rather than discarded, exactly as marks are: the page a
 * claim cites may have moved, but the claim and its evidence still say what was
 * read, and only the reader can judge whether that still holds.
 */
export function findingsAreStale(path: string, stamp: string): boolean {
  if (!stamp) return false;
  return getFindings(path).some((f) => f.stamp !== stamp);
}

/** Oldest first: a record is read as a history, not as a page index. */
function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Load a document's findings into memory. Call once per open.
 *
 * Looked up by path first, then by content fingerprint. A record found under
 * another path with this file's fingerprint belongs to this file — it was
 * renamed or moved — and is re-keyed to the path it now has. Until 12.0 a
 * rename left the record stranded under the old path, which the reader saw as
 * "my notes are gone" though nothing on disk had been touched.
 */
/** Whether this document's findings are in memory (loaded, or edited since). */
export function findingsLoaded(path: string): boolean {
  return findings.cached(path) !== null;
}

/** Whether it is all in memory, the stored entries included (53.0). */
export function findingsComplete(path: string): boolean {
  return findings.complete(path);
}

export async function loadFindings(path: string, identity?: string, stamp?: string): Promise<Finding[]> {
  openFile.set(path, { identity, stamp });
  // Before the unsaved early return, as marks are (55.0).
  findings.identify(path, identity);
  const unsaved = findings.reopen(path);
  if (unsaved) return unsaved;
  return findings.load(path, async () => {
    const read = await hydrateBodies(sortFindings((await findings.locate(path, identity))?.findings ?? []));
    // A copy made without its text would never have it.
    if (read.missing && findings.copying(path)) throw new Error("kept answers could not be read");
    if (read.missing) readBodiesAgain(path);
    return read.findings;
  });
}

const BODIES_AGAIN_MS = 2_000;
const MAX_BODIES_AGAIN_MS = 30_000;
const bodyTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** The kept answers' text that could not be read when the document opened, once it can be (54.0). */
function readBodiesAgain(path: string, wait = BODIES_AGAIN_MS): void {
  clearTimeout(bodyTimers.get(path));
  bodyTimers.set(
    path,
    setTimeout(() => {
      bodyTimers.delete(path);
      if (findings.cached(path) === null) return;
      const without = getFindings(path).filter((f) => !f.body);
      void hydrateBodies(without).then((read) => {
        const bodies = new Map(read.findings.flatMap((f) => (f.body ? [[f.id, f.body] as const] : [])));
        if (findings.cached(path) !== null && bodies.size > 0) {
          mutate(path, getFindings(path).map((f) => (!f.body && bodies.has(f.id) ? { ...f, body: bodies.get(f.id) } : f)));
        }
        if (read.missing) readBodiesAgain(path, Math.min(wait * 2, MAX_BODIES_AGAIN_MS));
      });
    }, wait),
  );
}

/**
 * Whether the bundled sample was already seeded once, keyed by its content
 * fingerprint (v42.1). Kept beside the record in the same file under its own
 * key — a 41 build ignores it — so deleting every seeded entry, which removes
 * the document's entry, does not bring them back on the next open.
 */
const SAMPLE_SEEDED_KEY = "sampleSeeded";

export async function sampleWasSeeded(fingerprint: string): Promise<boolean> {
  try {
    const s = await runtime.store();
    const list = await s.get<unknown>(SAMPLE_SEEDED_KEY);
    return Array.isArray(list) && list.includes(fingerprint);
  } catch {
    return false;
  }
}

export async function markSampleSeeded(fingerprint: string): Promise<void> {
  if (await findings.newer()) return;
  await runtime.withStoreLock(async () => {
    const s = await runtime.store();
    const raw = await s.get<unknown>(SAMPLE_SEEDED_KEY);
    const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    if (list.includes(fingerprint)) return;
    await s.set(SAMPLE_SEEDED_KEY, [...list, fingerprint].slice(-20));
    await s.save();
  });
}

/** See `DocumentStore.park`. */
export async function parkFindings(path: string, to: string, identity: string): Promise<void> {
  await findings.park(path, to, identity);
  listeners.notify(path);
}
export const adoptFindings = (from: string, path: string) =>
  findings.adopt(from, path, async (entries) => {
    const read = await hydrateBodies(entries);
    if (read.missing) throw new Error("kept answers could not be read");
    return read.findings;
  });
export const storedFindings = () => findings.documents();

export const followFindingContent = (path: string, identity: string) => findings.follow(path, identity);

/** Write pending changes now (document close, app quit). */
export async function flushFindingStore(): Promise<void> {
  await findings.flush();
}

export const flushFindings = flushFindingStore;

function mutate(path: string, next: Finding[]): void {
  findings.replace(path, sortFindings(next));
  listeners.notify(path);
}

export interface NewFinding {
  pages: number[];
  claim: string;
  evidence?: string;
  stamp: string;
  /** Set when this replaces an earlier finding. */
  supersedes?: string;
  why?: string;
  /** Omit for the assistant's own findings. */
  author?: "reader";
  /** The whole answer, when a reader keeps one. See `Finding.body`. */
  body?: string;
  source?: { messageId: string };
  group?: string;
  key?: string;
  verdict?: FindingVerdict;
  value?: string;
  origin?: FindingOrigin;
  originAuthor?: string;
  annotationRef?: string;
}

/** The live (unstruck, unrevised) finding kept from this PDF annotation, if any (v42.1). */
export function findingForAnnotation(
  path: string,
  annotationRef: string,
  struck = false,
): Finding | null {
  const all = getFindings(path);
  return (
    all.find(
      (f) => f.annotationRef === annotationRef && !!f.struck === struck && !isSuperseded(all, f.id),
    ) ?? null
  );
}

/**
 * The live finding that already says exactly this — same claim, same quoted
 * words, same pages, in the same document — or null (24.0).
 *
 * Compared as `addFinding` would store them, so whitespace and page order do
 * not make a copy look new. A superseded entry does not count: the revision
 * overturned it, and saying it again is a new statement, not a copy. A struck
 * one does: the reader already ruled on those exact words.
 */
export function duplicateFinding(
  path: string,
  input: Pick<NewFinding, "claim" | "evidence" | "pages">,
  /** Look among the entries the reader struck out instead (v31.4). */
  struck = false,
): Finding | null {
  const claim = input.claim.trim().slice(0, MAX_CLAIM_TEXT);
  const evidence = (input.evidence ?? "").trim().slice(0, MAX_EVIDENCE_TEXT);
  const pages = normalizePages(input.pages).join(",");
  const all = getFindings(path);
  return (
    all.find(
      (f) =>
        !!f.struck === struck &&
        f.claim === claim &&
        f.evidence === evidence &&
        f.pages.join(",") === pages &&
        !isSuperseded(all, f.id),
    ) ?? null
  );
}

export function keptFromMessage(path: string, messageId: string): Finding[] {
  const all = getFindings(path);
  return all.filter(
    (f) =>
      !f.struck &&
      f.author === "reader" &&
      f.source?.messageId === messageId &&
      !isSuperseded(all, f.id),
  );
}

export function addFinding(path: string, input: NewFinding): Finding | null {
  const existing = getFindings(path);
  const claim = input.claim.trim().slice(0, MAX_CLAIM_TEXT);
  if (!claim) return null;
  const pages = normalizePages(input.pages);
  if (pages.length === 0) return null;
  if (duplicateFinding(path, input)) return null;
  if (input.annotationRef && findingForAnnotation(path, input.annotationRef)) return null;

  const evidence = (input.evidence ?? "").trim().slice(0, MAX_EVIDENCE_TEXT);
  const struckMatch = duplicateFinding(path, input, true);
  // Only the reader lifts their own ruling: the assistant noting it again leaves it struck (v31.4).
  if (struckMatch && input.author !== "reader") return null;
  if (struckMatch) {
    const nextBody = input.body?.trim()
      ? input.body.trim().slice(0, MAX_BODY_TEXT)
      : struckMatch.body;
    const revived: Finding = {
      ...struckMatch,
      struck: undefined,
      createdAt: Date.now(),
      stamp: input.stamp,
      ...contentOf(path, input.stamp),
      ...(input.author ? { author: input.author } : {}),
      ...(nextBody ? { body: nextBody } : {}),
      ...(input.source?.messageId ? { source: { messageId: input.source.messageId } } : {}),
    };
    if (revived.body && revived.body !== struckMatch.body) markBodyPending(revived.id, revived.body);
    mutate(
      path,
      existing.map((f) => (f.id === struckMatch.id ? revived : f)),
    );
    return revived;
  }

  const readers = input.author === "reader" || input.origin === "pdf-annotation";
  // Nor a correction, which leaves no more claims standing than before.
  if (existing.length >= MAX_FINDINGS_PER_DOC && !readers && !input.supersedes) return null;

  const group = input.group?.trim().slice(0, 64);
  const key = input.key?.trim().slice(0, 80);
  const value = input.value?.trim().slice(0, 160);
  const verdict = input.verdict && VALID_VERDICTS.has(input.verdict) ? input.verdict : undefined;

  const finding: Finding = {
    id: crypto.randomUUID(),
    pages,
    claim,
    evidence,
    createdAt: Date.now(),
    stamp: input.stamp,
    ...contentOf(path, input.stamp),
    ...(input.supersedes ? { supersedes: input.supersedes } : {}),
    ...(input.author ? { author: input.author } : {}),
    ...(input.why ? { why: input.why.trim().slice(0, MAX_CLAIM_TEXT) } : {}),
    ...(input.body?.trim() ? { body: input.body.trim().slice(0, MAX_BODY_TEXT) } : {}),
    ...(input.source?.messageId ? { source: { messageId: input.source.messageId } } : {}),
    ...(group ? { group } : {}),
    ...(key ? { key } : {}),
    ...(verdict ? { verdict } : {}),
    ...(value ? { value } : {}),
    ...(input.origin && VALID_ORIGINS.has(input.origin) ? { origin: input.origin } : {}),
    ...(input.originAuthor?.trim() ? { originAuthor: input.originAuthor.trim().slice(0, 80) } : {}),
    ...(input.annotationRef ? { annotationRef: input.annotationRef.slice(0, 200) } : {}),
  };
  if (finding.body) markBodyPending(finding.id, finding.body);
  mutate(path, [...existing, finding]);
  return finding;
}

/**
 * Replace an earlier finding with a corrected one.
 *
 * The old record is untouched. What makes this a revision rather than a second
 * opinion is `supersedes`, which takes the old claim out of `activeFindings`
 * while leaving it on screen with the reason it was overturned.
 */
/**
 * Written or confirmed by the reader: not the assistant's to revise (v32). A
 * PDF annotation the reader kept is somebody's note, not the assistant's to
 * rewrite either (v42.1).
 */
export function readerOwns(
  f: Pick<Finding, "author" | "confirmedAt"> & Partial<Pick<Finding, "origin">>,
): boolean {
  return f.author === "reader" || !!f.confirmedAt || f.origin === "pdf-annotation";
}

export function reviseFinding(
  path: string,
  id: string,
  input: Omit<NewFinding, "supersedes">,
): Finding | null {
  const existing = getFindings(path);
  const target = existing.find((f) => f.id === id);
  if (!target) return null;
  // The reader's own entries, and ones they vouched for, are theirs to change — checked at the write,
  // so a confirmation that lands while the assistant's evidence is read still holds (v32, Codex on #208).
  if (readerOwns(target)) return null;
  // Revising something already revised would fork the history into two live
  // claims, and this record is a single timeline by design.
  if (isSuperseded(existing, id)) return null;
  // A revision corrects the claim; it does not move the entry out of its
  // Matrix row. Group and key carry over unless the revision names new ones.
  return addFinding(path, {
    ...input,
    group: input.group?.trim() ? input.group : target.group,
    key: input.key?.trim() ? input.key : target.key,
    supersedes: id,
  });
}

/**
 * The reader's correction. Struck findings stay visible and stop being told to
 * the agent — see `activeFindings`.
 */
export function setFindingStruck(path: string, id: string, struck: boolean): void {
  const existing = getFindings(path);
  let changed = false;
  const next = existing.map((f) => {
    if (f.id !== id || Boolean(f.struck) === struck) return f;
    changed = true;
    return struck ? { ...f, struck: true } : { ...f, struck: undefined };
  });
  if (changed) mutate(path, next);
}

/**
 * The assistant takes back one of its own entries (v44): the same strike the
 * reader makes, so it stays in the record, crossed out, with `why` beside it,
 * and the reader can lift it. Never an entry the reader wrote, confirmed or
 * kept from the PDF, nor a seeded sample: those are not the assistant's.
 * Returns why it was refused, or null once struck.
 */
export function withdrawFinding(path: string, id: string, why?: string): string | null {
  const existing = getFindings(path);
  const target = existing.find((f) => f.id === id);
  if (!target) return "no such entry";
  if (readerOwns(target) || target.origin === "sample") return "the reader wrote or confirmed that entry";
  if (isSuperseded(existing, id)) return "that entry was already replaced";
  if (target.struck) return "that entry is already struck out";
  const reason = why?.trim().slice(0, MAX_CLAIM_TEXT);
  mutate(
    path,
    existing.map((f) => (f.id === id ? { ...f, struck: true, ...(reason ? { why: reason } : {}) } : f)),
  );
  return null;
}

/**
 * The reader says a claim is right — or rewrites it so that it is.
 *
 * Either way the entry becomes theirs to vouch for, which is the one trust
 * state no lookup can grant: the page can confirm that the wording exists,
 * and only a person can confirm that the claim follows from it. A rewritten
 * claim keeps its body, evidence and pages; only the sentence changes.
 *
 * `stamp` is the open file's. Checking an entry against the file that is
 * open is exactly what "re-check" asks for when the file has changed, so a
 * confirmation carries the entry forward to that version. Without it the
 * entry would stay flagged as stale with the reader's confirmation on it,
 * and the control that put it there would have visibly done nothing.
 */
export function confirmFinding(
  path: string,
  id: string,
  confirmed = true,
  stamp?: string,
): void {
  const existing = getFindings(path);
  let changed = false;
  const next = existing.map((f) => {
    if (f.id !== id) return f;
    if (!confirmed) {
      if (!f.confirmedAt) return f;
      changed = true;
      const { confirmedAt: _dropped, ...rest } = f;
      return rest;
    }
    const restamped = stamp && f.stamp !== stamp;
    if (f.confirmedAt && !restamped) return f;
    changed = true;
    return { ...f, confirmedAt: Date.now(), ...(restamped ? { stamp, ...contentOf(path, stamp) } : {}) };
  });
  if (changed) mutate(path, next);
}

/** What a batch confirmation changed on one entry, so it can be undone (v42.1). */
export interface ConfirmationSnapshot {
  id: string;
  confirmedAt?: number;
  stamp: string;
  identity?: string;
}

export function confirmationSnapshot(path: string, ids: readonly string[]): ConfirmationSnapshot[] {
  const wanted = new Set(ids);
  return getFindings(path)
    .filter((f) => wanted.has(f.id))
    .map((f) => ({ id: f.id, stamp: f.stamp, identity: f.identity, ...(f.confirmedAt ? { confirmedAt: f.confirmedAt } : {}) }));
}

/** Put entries' confirmation and stamp back as a snapshot recorded them (Undo, v42.1). */
export function restoreConfirmations(path: string, snapshot: readonly ConfirmationSnapshot[]): number {
  const byId = new Map(snapshot.map((s) => [s.id, s]));
  let count = 0;
  const next = getFindings(path).map((f) => {
    const prev = byId.get(f.id);
    if (!prev) return f;
    if (f.confirmedAt === prev.confirmedAt && f.stamp === prev.stamp) return f;
    count += 1;
    const { confirmedAt: _dropped, ...rest } = f;
    return { ...rest, stamp: prev.stamp, identity: prev.identity, ...(prev.confirmedAt ? { confirmedAt: prev.confirmedAt } : {}) };
  });
  if (count > 0) mutate(path, next);
  return count;
}

/** Confirm multiple findings in a single atomic mutation (42.0). */
export function confirmFindingsBatch(
  path: string,
  ids: readonly string[],
  stamp?: string,
): number {
  if (ids.length === 0) return 0;
  const wanted = new Set(ids);
  const existing = getFindings(path);
  const now = Date.now();
  let count = 0;
  const next = existing.map((f) => {
    if (!wanted.has(f.id) || f.struck) return f;
    const restamped = stamp && f.stamp !== stamp;
    if (f.confirmedAt && !restamped) return f;
    count += 1;
    return { ...f, confirmedAt: now, ...(restamped ? { stamp, ...contentOf(path, stamp) } : {}) };
  });
  if (count > 0) mutate(path, next);
  return count;
}

export function setFindingClaim(
  path: string,
  id: string,
  claim: string,
  stamp?: string,
): boolean {
  // The reader's own words, kept whole (59.0): the end of a long one was cut off without a word.
  const trimmed = claim.trim();
  if (!trimmed) return false;
  const existing = getFindings(path);
  let changed = false;
  const next = existing.map((f) => {
    if (f.id !== id) return f;
    const restamped = stamp && f.stamp !== stamp;
    if (f.claim === trimmed && f.confirmedAt && !restamped) return f;
    changed = true;
    // The model's short `value` was cut from the old claim. Once the reader
    // rewrites the claim it may say something else, and the Matrix and CSV
    // would keep showing the old figure as if it were theirs (v42.1).
    const { value: oldValue, ...rest } = f;
    const keepValue = f.claim === trimmed && oldValue !== undefined;
    return {
      ...rest,
      claim: trimmed,
      confirmedAt: Date.now(),
      ...(keepValue ? { value: oldValue } : {}),
      ...(restamped ? { stamp, ...contentOf(path, stamp) } : {}),
    };
  });
  if (changed) mutate(path, next);
  return changed;
}

export function removeFinding(path: string, id: string): void {
  const existing = getFindings(path);
  const next = existing.filter((f) => f.id !== id);
  if (next.length !== existing.length) mutate(path, next);
}

/**
 * Drop a closed document's in-memory copy. While it has changes a write has
 * not yet stored — the last one failed — the copy stays until one does: it is
 * the only copy of them (16.0).
 */
export function forgetFindings(path: string): void {
  findings.forget(path);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    void flushFindingStore();
  });
}

/** Reset module state between tests. */
export function __resetFindingStoreForTests(): void {
  findings.reset();
  openFile.clear();
  for (const timer of bodyTimers.values()) clearTimeout(timer);
  bodyTimers.clear();
  listeners.clear();
  __resetFindingBodiesForTests();
}
