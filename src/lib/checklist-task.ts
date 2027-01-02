import { buildPlaybookPrompt, itemLine, localizedItem, type Playbook, type PlaybookItem } from "./playbooks";
import { taskOf, type AskedTask } from "./asked-task";
import type { TranslateFn } from "./llm-errors";
import { docCache } from "./doc-cache";
import { stillThere } from "./file-identity";
import type { Finding } from "./finding-store";
import { readerContextStore } from "./reader-context-store";
import { recordFree } from "./record-hold";

/**
 * A checklist run as a task (46.0).
 *
 * Until 45 a checklist was one prompt: the run went through as many items as
 * its steps allowed, and when they ran out the items it had not reached were
 * simply not done, with nothing to say which. Now the run is a task the
 * Record panel keeps for the document: each item's state is read from the
 * record (the assistant records every item under its key), so the panel can
 * say "5 of 8 items" and what was read, and "Continue" sends the same
 * checklist again with only the items still open. Stopping a run is pausing
 * the task; Continue picks it up.
 *
 * Kept with the reader's own things since 52.0 (`reader-context.json`), so that
 * a checklist half done when the app was closed is there to continue: the record
 * had kept what was found, and nothing said that three items were still open.
 */
export interface ChecklistTask {
  path: string;
  playbook: Playbook;
  locale: string;
  /** The sends that run it: a launch and each Continue. */
  runs: ChecklistRun[];
  /** The file's fingerprint: a renamed document finds its task by it. */
  identity?: string;
  /** Read back after the app was closed: shown while something is left to do. */
  restored?: boolean;
  /** The run continuing on its own, part by part (47.0); absent when it is not. */
  relay?: ChecklistRelay;
}

/**
 * A checklist continuing itself (47.0). Until 47 a run that ran out of steps
 * stopped with items open, and Continue waited for the reader. Now, after a
 * launch or a Continue the reader sends, each part that ends normally and
 * recorded something new sends the next itself, up to `relayLegs` parts
 * in all. A Stop, an error, a part that recorded nothing, or the reader's
 * "Don't continue" ends it; the Continue button is there as before.
 */
export interface ChecklistRelay {
  /** The part running now: 1 is the reader's own send. */
  leg: number;
  /** Items the record had when this part was sent: the next is sent only if it grew. */
  recordedAtSend: number;
}

export const MAX_RELAY_LEGS = 4;

/** What one part is given to go through (61.0): as many items as a checklist had at most before, and as much text. */
const PART_ITEMS = 24;
const PART_CHARS = 12_000;

/** The parts a task may take: one more for each further part its items fill. */
export const relayLegs = (task: ChecklistTask): number => {
  let parts = 0;
  for (let rest: readonly PlaybookItem[] = task.playbook.items; rest.length > 0; parts += 1) {
    const part = new Set(fitting(rest, task.locale));
    rest = rest.filter((item) => !part.has(item));
  }
  return MAX_RELAY_LEGS + Math.max(parts, 1) - 1;
};

/** What one part has room for, of `items` in their order; the first always. */
function fitting(items: readonly PlaybookItem[], locale: string): PlaybookItem[] {
  let chars = 0;
  return items.slice(0, PART_ITEMS).filter((item, i) => (chars += itemLine(item, locale).length) <= PART_CHARS || i === 0);
}

/** The next of the open items: those no part was given yet before those one left open. */
function nextPart(task: ChecklistTask, open: readonly PlaybookItem[]): PlaybookItem[] {
  const given = (item: PlaybookItem) => task.runs.some((r) => r.prompt?.includes(itemLine(item, task.locale)));
  return fitting([...open.filter((i) => !given(i)), ...open.filter(given)], task.locale);
}

/**
 * One send of the checklist: when it went, and the answer it was steered
 * into if a run was already going (the prompt then joins that answer instead
 * of starting one). Without `into`, its answer is the first to start after `at`.
 */
export interface ChecklistRun {
  at: number;
  into?: string;
  /**
   * The prompt it sent (47.0). Its answer is then found by the prompt itself — the
   * answer right after the user message that says it, or the answer it was steered
   * into — not by time, which counted the next ordinary answer after a Stop that
   * kept no message, and lost a prompt steered in before the answer existed.
   */
  prompt?: string;
  /** The last message when it was sent: its answer comes after it (the same checklist run again matches nothing earlier). */
  after?: string;
}

/** What `checklistAnswerIds` reads of a message. */
export interface ChecklistMessage {
  id: string;
  role: string;
  startedAt?: number;
  /** A user message's text. */
  text?: string;
  /** What was steered into an assistant message while it was written. */
  said?: readonly string[];
}

/**
 * - `done`: the record has an entry for the item.
 * - `absent`: its entry says the document does not cover it (`verdict: "missing"`).
 * - `open`: nothing recorded yet.
 */
export type ItemState = "done" | "absent" | "open";

export interface ChecklistProgress {
  items: Array<{ item: PlaybookItem; label: string; state: ItemState }>;
  done: number;
  absent: number;
  open: number;
  total: number;
}

const tasks = new Map<string, ChecklistTask>();
const listeners = new Set<() => void>();

const KEY = "checklistTasks";
/** Most tasks kept; the one longest untouched falls off. */
const MAX_KEPT_TASKS = 20;

/** Write one document's task as it is now (none: forget it). Best-effort: the task itself goes on. */
function keep(path: string, movedFrom = path): void {
  void readerContextStore
    .withStoreLock(async () => {
      const store = await readerContextStore.store();
      const { relay: _relay, restored: _restored, ...task } = tasks.get(path) ?? { path: "" };
      const others = keptTasks(await store.get<unknown>(KEY)).filter((t) => t.path !== path && t.path !== movedFrom);
      await store.set(KEY, (task.path ? [task as ChecklistTask, ...others] : others).slice(0, MAX_KEPT_TASKS));
      await store.save();
    })
    .catch(() => {});
}

/** Stored data as tasks; anything malformed is dropped, never thrown. */
function keptTasks(raw: unknown): ChecklistTask[] {
  if (!Array.isArray(raw)) return [];
  const text = (v: unknown) => typeof v === "string";
  return raw.filter((t: Partial<ChecklistTask> | null): t is ChecklistTask => {
    const pb = t?.playbook;
    return (
      !!t && text(t.path) && text(t.locale) && Array.isArray(t.runs) && !!pb && text(pb.titleKey) && Array.isArray(pb.items) &&
      pb.items.every((i) => !!i && [i.group, i.key, i.labelEn, i.labelZh].every(text))
    );
  });
}

/** The task a document had when the app was closed. Continuing it is the reader's to say. */
export async function restoreChecklistTask(path: string, identity?: string): Promise<void> {
  await recordFree(path);
  const open = tasks.get(path);
  if (open) {
    if (identity && open.identity !== identity) {
      tasks.set(path, { ...open, identity });
      keep(path);
    }
    return;
  }
  try {
    const kept = keptTasks(await (await readerContextStore.store()).get<unknown>(KEY));
    const task =
      kept.find((t) => t.path === path) ??
      (identity ? kept.find((t) => t.identity === identity) : undefined);
    if (!task || tasks.has(path) || (task.path !== path && (await stillThere(task.path, undefined, path)))) return;
    tasks.set(path, { ...task, path, ...(identity ? { identity } : {}), restored: true });
    changed();
    // Under its new name from now on: left under the old one, it came back after it was ended. And by its new content (60.0).
    if (task.path !== path || (identity && task.identity !== identity)) keep(path, task.path);
  } catch {
    // No task is offered; the record has what was found.
  }
}

/** The task of `from` goes to `to`, unless that has one (61.0). `identity`: of its document. */
export async function moveChecklistTask(from: string, to: string, identity?: string): Promise<void> {
  await readerContextStore.withStoreLock(async () => {
    const store = await readerContextStore.store();
    const kept = keptTasks(await store.get<unknown>(KEY));
    const task = kept.find((t) => t.path === from);
    if (task && !kept.some((t) => t.path === to)) {
      const moved = { ...task, path: to, ...(identity ? { identity } : {}) };
      await store.set(KEY, kept.map((t) => (t === task ? moved : t)));
      await store.save().catch(async (err) => {
        // As the file has it: tried again, it is written again.
        await store.set(KEY, kept);
        throw err;
      });
    }
  });
  if (tasks.delete(from)) changed();
}

function changed(): void {
  for (const l of listeners) l();
}

export function startChecklistTask(path: string, playbook: Playbook, locale: string): ChecklistTask {
  const identity = docCache.get(path)?.identity;
  const task: ChecklistTask = { path, playbook, locale, runs: [], ...(identity ? { identity } : {}) };
  tasks.set(path, task);
  changed();
  keep(path);
  return task;
}

export function checklistTask(path: string): ChecklistTask | null {
  return tasks.get(path) ?? null;
}

/** Note a send of the document's checklist task, if it has one. */
export function claimChecklistRun(path: string, run: ChecklistRun): void {
  const task = tasks.get(path);
  if (!task) return;
  const { restored: _restored, ...rest } = task;
  tasks.set(path, { ...rest, runs: [...task.runs, run] });
  changed();
  keep(path);
}

/**
 * The answers that ran the task: each run's steered-into answer, or else the
 * first answer that started after it was sent. Questions asked in between
 * are not the task's, so what they read is not counted as covered.
 */
export function checklistAnswerIds(task: ChecklistTask, messages: readonly ChecklistMessage[]): Set<string> {
  const ids = new Set<string>();
  let from = 0;
  for (const run of task.runs) {
    const prompt = run.prompt?.trim();
    if (run.into || !prompt) {
      const id = run.into ?? messages.find((m) => m.role === "assistant" && (m.startedAt ?? -1) >= run.at)?.id;
      if (id) ids.add(id);
      continue;
    }
    // Runs are claimed in order, so each one's prompt is looked for after the last
    // one's, and after the message that was last when it was sent.
    const after = run.after ? messages.findIndex((m) => m.id === run.after) : -1;
    for (let i = Math.max(from, after + 1); i < messages.length; i += 1) {
      const m = messages[i]!;
      if (m.role === "user" && m.text?.trim() === prompt) {
        const answer = messages[i + 1];
        if (answer?.role === "assistant") ids.add(answer.id);
        from = i + 1;
        break;
      }
      if (m.role === "assistant" && m.said?.some((said) => said.trim() === prompt)) {
        ids.add(m.id);
        from = i;
        break;
      }
    }
  }
  return ids;
}

/** Start, advance or end the task's relay (`undefined` ends it). */
export function setChecklistRelay(path: string, relay: ChecklistRelay | undefined): void {
  const task = tasks.get(path);
  if (!task || task.relay === relay) return;
  const { relay: _old, ...rest } = task;
  void _old;
  tasks.set(path, relay ? { ...rest, relay } : rest);
  changed();
}

/** How a part of a relayed run ended, as its answer's metadata says. */
export interface RelayLegEnd {
  /** The SDK's finish reason; absent when the run was stopped before it finished. */
  finishReason?: string;
  /** The run ended in an error. */
  failed: boolean;
}

/**
 * Whether the relay sends its next part. `recorded` is what the record holds
 * now (items done or found absent).
 */
export function relayNext(task: ChecklistTask, progress: ChecklistProgress, end: RelayLegEnd): ChecklistRelay | null {
  const relay = task.relay;
  if (!relay || progress.open === 0 || relay.leg >= relayLegs(task)) return null;
  if (end.failed || !end.finishReason || end.finishReason === "error") return null;
  const recorded = progress.total - progress.open;
  if (recorded <= relay.recordedAtSend) return null;
  return { leg: relay.leg + 1, recordedAtSend: recorded };
}

export function endChecklistTask(path: string): void {
  if (!tasks.delete(path)) return;
  changed();
  keep(path);
}

export function subscribeChecklistTasks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/**
 * Each item's state, from the document's active (not struck, not replaced)
 * entries, matched by key in either language. A key two items share (the same
 * field under two headings) also needs the entry's group to match. With the
 * open file's `stamp`, an entry written against an older version of the file
 * does not count: it is to be rechecked (finding-trust.ts), so its item stays open.
 */
export function checklistProgress(task: ChecklistTask, findings: readonly Finding[], stamp = ""): ChecklistProgress {
  const byKey = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.struck || !f.key || (stamp && f.stamp !== stamp)) continue;
    const k = norm(f.key);
    byKey.set(k, [...(byKey.get(k) ?? []), f]);
  }
  const keysOf = (item: PlaybookItem) => [...new Set([item.key, item.keyZh].filter(Boolean).map(norm))];
  const keyUses = new Map<string, number>();
  for (const item of task.playbook.items) for (const k of keysOf(item)) keyUses.set(k, (keyUses.get(k) ?? 0) + 1);
  const items = task.playbook.items.map((item) => {
    const groups = new Set([item.group, item.groupZh].filter(Boolean).map(norm));
    const entries = keysOf(item).flatMap((k) => {
      const found = byKey.get(k) ?? [];
      return (keyUses.get(k) ?? 0) > 1 ? found.filter((f) => groups.has(norm(f.group))) : found;
    });
    const state: ItemState =
      entries.length === 0 ? "open" : entries.every((f) => f.verdict === "missing") ? "absent" : "done";
    return { item, label: localizedItem(item, task.locale).label, state };
  });
  const count = (s: ItemState) => items.filter((i) => i.state === s).length;
  return { items, done: count("done"), absent: count("absent"), open: count("open"), total: items.length };
}

/** The pages read by the task's runs, as ranges ("1–120, 140"), and how many. */
export function pagesCovered(pages: Iterable<number>): { count: number; ranges: string } {
  const sorted = [...new Set(pages)].filter((p) => p > 0).sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j += 1;
    ranges.push(i === j ? String(sorted[i]) : `${sorted[i]}–${sorted[j]}`);
    i = j + 1;
  }
  return { count: sorted.length, ranges: ranges.join(", ") };
}

/** `continuePrompt`'s checklist as the conversation shows it: what is left of it (59.0). */
export function openTask(task: ChecklistTask, progress: ChecklistProgress, t: TranslateFn): AskedTask {
  return taskOf(task.playbook, task.locale, t, progress.items.filter((i) => i.state === "open").map((i) => i.item));
}

/** What a launch sends: the whole checklist, or the first part of one too long for a run. One run before is run again whole. */
export function launchPrompt(task: ChecklistTask, findings: readonly Finding[]): string {
  const progress = checklistProgress(task, findings);
  const whole = progress.open < progress.total || nextPart(task, task.playbook.items).length === progress.total;
  return whole ? buildPlaybookPrompt(task.playbook, task.locale) : continuePrompt(task, progress);
}

/**
 * The same checklist with only the open items, as many as one part takes, and what is already recorded
 * named so it is not redone; asks for the run to end on what it covered.
 */
export function continuePrompt(task: ChecklistTask, progress: ChecklistProgress): string {
  const open = nextPart(task, progress.items.filter((i) => i.state === "open").map((i) => i.item));
  const base = buildPlaybookPrompt({ ...task.playbook, items: open }, task.locale);
  const zh = task.locale === "zh-CN";
  const recorded = progress.total - progress.open;
  const head = zh
    ? `继续核查清单：${progress.total} 项中已有 ${recorded} 项写入记录，不要重做。只核查下列剩余项。`
    : `Continuing the checklist: ${recorded} of ${progress.total} items are already in the record; do not redo them. Check only the items below.`;
  const tail = zh
    ? "结束时说明本次读了哪些页，以及哪些项仍没有结论。"
    : "End by saying which pages this run read and which items still have no conclusion.";
  return `${head}\n\n${base}\n${tail}`;
}
