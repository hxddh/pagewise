import { buildPlaybookPrompt, localizedItem, type Playbook, type PlaybookItem } from "./playbooks";
import type { Finding } from "./finding-store";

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
 * Kept in memory for the session: the record itself is what persists, and a
 * checklist run again after a restart starts from what the record already has.
 */
export interface ChecklistTask {
  path: string;
  playbook: Playbook;
  locale: string;
  /** When the task began: the answers since then are its runs. */
  startedAt: number;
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

function changed(): void {
  for (const l of listeners) l();
}

export function startChecklistTask(path: string, playbook: Playbook, locale: string, now = Date.now()): ChecklistTask {
  const task = { path, playbook, locale, startedAt: now };
  tasks.set(path, task);
  changed();
  return task;
}

export function checklistTask(path: string): ChecklistTask | null {
  return tasks.get(path) ?? null;
}

export function endChecklistTask(path: string): void {
  if (tasks.delete(path)) changed();
}

export function subscribeChecklistTasks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/** Each item's state, from the document's active (not struck, not replaced) entries. */
export function checklistProgress(task: ChecklistTask, findings: readonly Finding[]): ChecklistProgress {
  const byKey = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.struck || !f.key) continue;
    const k = norm(f.key);
    byKey.set(k, [...(byKey.get(k) ?? []), f]);
  }
  const items = task.playbook.items.map((item) => {
    const entries = [item.key, item.keyZh].flatMap((k) => (k ? byKey.get(norm(k)) ?? [] : []));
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

/**
 * The same checklist with only the open items, and what is already recorded
 * named so it is not redone; asks for the run to end on what it covered.
 */
export function continuePrompt(task: ChecklistTask, progress: ChecklistProgress): string {
  const open = progress.items.filter((i) => i.state === "open").map((i) => i.item);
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
