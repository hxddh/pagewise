/**
 * What is kept of one document, over the stores it is kept in: marks, record, conversation, unsent words, and a running
 * checklist (61.0). Its name and its content say whose it is. Where neither does any more, its text is asked:
 *
 * - another document was saved under its name: the record is parked before anything of it is read, so that none of it is
 *   shown or sent as this document's. The reader says whether to keep it here (`takeRecord`) or to begin anew.
 * - it may be another, or the same edited (62.0): next year's edition, the next contract from one form. What is kept stays
 *   in place, and the reader is asked; `declineRecord` parks it then.
 * - it was edited and moved while the app was closed: the record whose file is gone is offered (`lostRecord`), one at most,
 *   and nothing is done without the reader.
 */
import { adoptChat, chatPaths, followChat, parkChat, questionsIn } from "../chat/persist";
import { moveChecklistTask, restoreChecklistTask } from "./checklist-task";
import { keptText, keptTexts, putTexts, type KeptText } from "./document-texts";
import { draftOf, loadDrafts, moveDrafts } from "./drafts";
import { fileIdentity, surelyGone } from "./file-identity";
import { adoptFindings, followFindingContent, getFindings, parkFindings, storedFindings, subscribeFindings } from "./finding-store";
import { adoptMarks, followMarkContent, getMarks, marksComplete, parkMarks, storedMarks, subscribeMarks } from "./mark-store";
import { memoryOnly } from "./memory-only";
import { followPlace } from "./recent-files";
import { holdRecord, parkedName, unparked } from "./record-hold";
import { compareText, inDoubt, readText, runsOf, sampleText, shareFound, unchanged, type ReadText } from "./text-sample";
import type { LoadedDocument } from "./types";

/** A record the reader is asked about. */
export interface FoundRecord {
  /** `replaced`: another file was saved under its name. `changed`: one that may be another was, and has it for now. `lost`: its file is gone, and the open one reads like it. */
  kind: "replaced" | "changed" | "lost";
  /** Where it is kept: for `takeRecord` and `declineRecord`. */
  from: string;
  /** The name its file had. */
  name: string;
  marks: number;
  findings: number;
  questions: number;
}

/**
 * The open document's file was saved again: everything kept of it is found by the new content from now on, whenever the
 * file itself is read again. That waits for an answer being written, and the file renamed meanwhile opened with
 * nothing. Returns the new fingerprint, or "" when the file is not there to be read.
 */
export async function followContent(path: string, known?: string): Promise<string> {
  const identity = known ?? (await fileIdentity(path));
  if (!identity) return "";
  await Promise.allSettled(
    [followMarkContent, followFindingContent, followChat, loadDrafts, restoreChecklistTask, followPlace].map(async (follow) => follow(path, identity)),
  );
  return identity;
}

const nameOf = (path: string) => (unparked(path) ?? path).split(/[/\\]/).pop() ?? path;
type Opened = Pick<LoadedDocument, "path" | "identity" | "totalPages" | "title" | "pages">;

const STORES = { chat: parkChat, marks: parkMarks, findings: parkFindings, drafts: moveDrafts, checklist: moveChecklistTask };

/**
 * Move everything kept under `from` to `to`, where nobody reads it. Each store in one write, and one that cannot be
 * written keeps no other back. Returns those not moved, which alone are to be tried again: under the old name the others
 * have by then what is the next document's.
 */
async function park(from: string, to: string, identity: string, stores: readonly string[] = Object.keys(STORES)): Promise<string[]> {
  const left: string[] = [];
  for (const [name, move] of Object.entries(STORES)) {
    if (stores.includes(name)) await move(from, to, identity).catch(() => left.push(name));
  }
  return left;
}

/** The same the other way: with what the open document has, once it is read. False while some of it is not on disk. */
async function adopt(from: string, path: string, identity: string): Promise<boolean> {
  try {
    if (!(await adoptMarks(from, path)) || !(await adoptFindings(from, path))) return false;
    await moveDrafts(from, path, identity);
    await moveChecklistTask(from, path, identity);
    await restoreChecklistTask(path, identity);
    await adoptChat(from, path, identity);
    return true;
  } catch {
    return false;
  }
}

interface Checking {
  /** The sample kept of the document that was last at this path, when this is another content. */
  before: Promise<KeptText | undefined>;
  done: () => void;
}
const checking = new Map<string, Checking>();
const AGAIN_MS = 300;
/** Documents open over a record that is another's and could not be parked, or not all of it: what is said of it stays, to be done at the next opening. */
const notParked = new Set<string>();

/** Documents open with what may be another's, by the sample of that one: until the reader says, theirs is not written over it. */
const changed = new Map<string, KeptText>();

/**
 * A document is opening, or is read again. Before its stores are asked: what is kept under its name waits for
 * `settleRecord` when the file there has other content than it had. Returns what ends the waiting when the opening
 * failed, or was given up.
 */
export function checkRecord(path: string, identity: string): () => void {
  dropCheck(path);
  notParked.delete(path);
  if (!identity) return () => {};
  let done = () => {};
  const decided = new Promise<void>((resolve) => (done = resolve));
  const before = keptTexts().then(
    async (texts) => {
      // A move that was cut short: nothing of it is this document's.
      for (const text of texts.filter((t) => t.from === path)) {
        // It has something of its own: the move was done, and only that it was not noted.
        if (!texts.some((t) => t.path === path)) {
          notParked.add(path);
          const left = await park(path, text.path, text.identity, text.left);
          if (left.length > 0) {
            await putTexts([text.path], [{ ...text, left }]);
            continue;
          }
          notParked.delete(path);
        }
        const { from: _from, left: _left, ...rest } = text;
        await putTexts([text.path], [rest]);
      }
      const kept = texts.find((t) => t.path === path);
      return kept && kept.identity !== identity ? kept : undefined;
    },
  ).catch(() => undefined);
  const check = { before, done };
  checking.set(path, check);
  holdRecord(path, before.then((kept) => (kept ? decided : undefined)));
  return () => dropCheck(path, check);
}

function dropCheck(path: string, check = checking.get(path)): void {
  check?.done();
  if (checking.get(path) === check) checking.delete(path);
}

/**
 * The document's text is there. True when it is another document than the one the record was kept of: that is parked.
 * `leave`: what has to be saved as the other's first. `live`: it was saved again while it is open, and is the same unless
 * it is surely another.
 */
export async function settleRecord(doc: Opened, leave: () => Promise<void> = async () => {}, live = false): Promise<boolean> {
  const check = checking.get(doc.path);
  if (!check) return false;
  const waiting = changed.has(doc.path);
  changed.delete(doc.path);
  try {
    const before = await check.before;
    if (!before) return false;
    const now = await readText(doc, (runs) => unchanged(before, runs));
    if (compareText(before, now) !== "other") {
      if (inDoubt(before, now) && (!live || waiting)) changed.set(doc.path, before);
      return false;
    }
    notParked.add(doc.path);
    await leave();
    const to = parkedName(doc.path, before.identity);
    await putTexts([doc.path, to], [{ ...before, path: to, from: doc.path, asked: true }]);
    let left = await park(doc.path, to, before.identity);
    if (left.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
      left = await park(doc.path, to, before.identity, left);
    }
    if (left.length > 0) {
      // What was moved is asked about; the rest is as it was before 61.0, and is moved at the next opening.
      await putTexts([to], [{ ...before, path: to, from: doc.path, asked: true, left }]);
      return true;
    }
    notParked.delete(doc.path);
    await putTexts([to], [{ ...before, path: to, asked: true }]).catch(() => {});
    return true;
  } catch {
    return false;
  } finally {
    dropCheck(doc.path, check);
  }
}

/** The document open now, and its sample once something is kept of it. */
let open: { doc: Opened; kept: boolean } | null = null;

/** The document is open, and its record is read: its text is remembered as soon as anything is kept of it. */
export function recordOpened(doc: Opened): void {
  open = { doc, kept: false };
  if (getMarks(doc.path).length > 0 || getFindings(doc.path).length > 0) void recordKept(doc.path);
  else void questionsIn(doc.path).then((n) => (n > 0 ? recordKept(doc.path) : undefined), () => {});
}

/** Something was kept of the open document. */
export async function recordKept(path: string): Promise<void> {
  const mine = open;
  if (mine?.doc.path !== path || mine.kept || !mine.doc.identity || memoryOnly(path) || checking.has(path) || notParked.has(path) || changed.has(path)) return;
  mine.kept = true;
  try {
    const { doc } = mine;
    const before = await keptText(path);
    if (before?.identity === doc.identity) return;
    const sample = await sampleText(doc);
    // A scan that took the place of text: by the text it is known, when it is recognised.
    if (before && sample.runs.length === 0 && before.runs.length > 0) return;
    if (open === mine) await putTexts([path], [{ ...sample, path, identity: doc.identity!, at: Date.now() }]);
  } catch {
    mine.kept = false;
  }
}
subscribeMarks((path) => void (getMarks(path).length > 0 && recordKept(path)));
subscribeFindings((path) => void (getFindings(path).length > 0 && recordKept(path)));

async function found(kind: FoundRecord["kind"], from: string): Promise<FoundRecord | null> {
  const [marks, findings, questions] = await Promise.all([
    storedMarks().then((docs) => docs.find((d) => d.path === from)?.marks.length ?? 0),
    storedFindings().then((docs) => docs.find((d) => d.path === from)?.findings.length ?? 0),
    questionsIn(from).catch(() => 0),
  ]);
  return marks + findings + questions > 0 ? { kind, from, name: nameOf(from), marks, findings, questions } : null;
}

/** The record of the document that had this one's name, while the reader has not said what it is. */
export async function replacedRecord(path: string): Promise<FoundRecord | null> {
  const asked = (await keptTexts()).filter((t) => t.asked && unparked(t.path) === path).sort((a, b) => b.at - a.at)[0];
  if (asked) return found("replaced", asked.path);
  if (!changed.has(path)) return null;
  const mine = await found("changed", path);
  // Nothing is kept of it after all: what will be is this document's.
  if (!mine) changed.delete(path);
  return mine;
}

/** Of a record from before 61.0 there is no sample: what was marked and quoted is looked for. */
const MIN_QUOTED = 12;
const QUOTED_FOUND = 0.6;
const LIKELY = 0.6;
const LIKELY_AT_LENGTH = 0.3;
const SAYS_NOTHING = /^(untitled|document|scan|title|microsoft word|文档|无标题)|^.{0,5}$/i;

/**
 * The record of a document that reads like the open one and whose file is gone, when nothing is kept of the open one. To
 * be asked once the page is on the screen: it reads the stores, and the open document's text in parts. Never done by
 * itself: `takeRecord` after the reader said so.
 */
export async function lostRecord(doc: Opened): Promise<FoundRecord | null> {
  const { path, identity } = doc;
  const empty = async () => marksComplete(path) && getMarks(path).length === 0 && getFindings(path).length === 0 && !draftOf(path, "ask")?.trim() && (await questionsIn(path)) === 0;
  if (!identity || memoryOnly(path) || !(await empty())) return null;
  const [texts, marks, findings, chats] = await Promise.all([keptTexts(), storedMarks(), storedFindings(), chatPaths()]);
  const samples = new Map(texts.map((t) => [t.path, t] as const));
  const quotes = new Map<string, string[]>();
  const quoted = (at: string, text: string) => void (quotes.get(at) ?? quotes.set(at, []).get(at)!).push(text);
  for (const d of marks) for (const m of d.marks) quoted(d.path, m.text);
  for (const d of findings) for (const f of d.findings) quoted(d.path, f.evidence);
  const others = [...new Set([...quotes.keys(), ...chats])].filter((at) => at !== path && !samples.get(at)?.not?.includes(identity));
  if (others.length === 0) return null;

  let now: ReadText | null = null;
  const likely: { at: string; share: number }[] = [];
  for (const at of others) {
    const known = samples.get(at);
    const sample = known && known.pages > 0 ? known : undefined;
    const runs = sample?.runs ?? [(quotes.get(at) ?? []).flatMap((text) => [...runsOf(text).runs])];
    const count = runs.flat().length;
    if (sample && count === 0) {
      // Scans: nothing to read, so all that can be seen of them has to be the same.
      now ??= await readText(doc);
      const named = sample.title !== undefined && !SAYS_NOTHING.test(sample.title) && sample.title === now.title;
      if (now.withText === 0 && sample.pages === now.pages && (named || nameOf(at) === nameOf(path))) likely.push({ at, share: LIKELY });
      continue;
    }
    if (count < MIN_QUOTED) continue;
    now ??= await readText(doc);
    const share = shareFound(runs, now.runs);
    const alike = sample !== undefined && (sample.pages === now.pages || (sample.title !== undefined && !SAYS_NOTHING.test(sample.title) && sample.title === now.title));
    if (share >= (sample ? (alike ? LIKELY_AT_LENGTH : LIKELY) : QUOTED_FOUND)) likely.push({ at, share });
  }
  for (const { at } of likely.sort((a, b) => b.share - a.share)) {
    if (!(await surelyGone(at))) continue;
    const record = await found("lost", at);
    if (record) return (await empty()) ? record : null;
  }
  return null;
}

/**
 * The reader says it is this document's: it is put with what the open one has. Until it is written there it stays where it
 * was. False when it could not be done; to be tried again.
 */
export async function takeRecord(record: FoundRecord, doc: Opened): Promise<boolean> {
  if (record.kind === "changed") {
    changed.delete(doc.path);
    if (open?.doc.path === doc.path) open.kept = false;
    await recordKept(doc.path);
    return true;
  }
  if (!doc.identity || !(await adopt(record.from, doc.path, doc.identity))) return false;
  await putTexts([record.from]).catch(() => {});
  notParked.delete(doc.path);
  if (open?.doc.path === doc.path) open.kept = false;
  await recordKept(doc.path);
  return true;
}

/**
 * The reader says it is not. It stays as it is, and comes back with its own file under any name; of this document it is
 * not offered again.
 */
export async function declineRecord(record: FoundRecord, doc: Opened): Promise<void> {
  const other = record.kind === "changed" ? changed.get(doc.path) : undefined;
  if (other) {
    const to = parkedName(doc.path, other.identity);
    const text = { ...other, path: to, not: [...(other.not ?? []), ...(doc.identity ? [doc.identity] : [])].slice(-20) };
    await putTexts([doc.path, to], [{ ...text, from: doc.path }]);
    changed.delete(doc.path);
    notParked.add(doc.path);
    const left = await park(doc.path, to, other.identity);
    if (left.length === 0) notParked.delete(doc.path);
    await putTexts([to], [left.length > 0 ? { ...text, from: doc.path, left } : text]);
    return;
  }
  const before = await keptText(record.from);
  const { asked: _asked, ...text } = before ?? { path: record.from, identity: "", at: Date.now(), pages: 0, withText: 0, words: 0, runs: [] };
  await putTexts([record.from], [{ ...text, not: [...(text.not ?? []), ...(doc.identity ? [doc.identity] : [])].slice(-20) }]);
}

export function __resetDocumentRecordForTests(): void {
  for (const path of checking.keys()) dropCheck(path);
  open = null;
  notParked.clear();
  changed.clear();
}
