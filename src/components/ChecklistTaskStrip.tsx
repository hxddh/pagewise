import { useSyncExternalStore } from "react";
import { ListChecks, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  checklistProgress,
  checklistTask,
  continuePrompt,
  openTask,
  type ChecklistTask,
  endChecklistTask,
  MAX_RELAY_LEGS,
  pagesCovered,
  setChecklistRelay,
  subscribeChecklistTasks,
} from "../lib/checklist-task";
import { activeFindingsSnapshot, subscribeFindings } from "../lib/finding-store";
import type { AskedTask } from "../lib/asked-task";
import { Button } from "./ui/Button";

/**
 * The checklist running on this document, as a task (46.0): how many items
 * the record has, what the runs read, which items are still open, and
 * Continue for those. Stopping a run (the composer's stop) pauses it; Continue
 * picks it up. Since 47.0 a run continues itself for up to four parts while
 * each records something new, and says which part it is on. Shown only while a task exists, at the top of the Record panel.
 */
export function ChecklistTaskStrip({
  path,
  totalPages,
  stamp,
  busy,
  pagesRead,
  onRunPrompt,
}: {
  path: string;
  totalPages: number;
  /** The open file's stamp: entries from an older version leave their item open. */
  stamp: string;
  /** A run is going: Continue waits for it. */
  busy: boolean;
  /** Pages the task's own answers read. */
  pagesRead: (task: ChecklistTask) => number[];
  /** Sends a checklist prompt; `checklist` marks it as the task's run. */
  onRunPrompt: (prompt: string, opts?: { checklist?: boolean; task?: AskedTask }) => void;
}) {
  const { t } = useI18n();
  const task = useSyncExternalStore(subscribeChecklistTasks, () => checklistTask(path));
  // The record as a store (47.0): a revision counter read inside a memo was a
  // dependency the compiler could not see, and kept it off this component.
  const findings = useSyncExternalStore(subscribeFindings, () => activeFindingsSnapshot(path));
  const progress = task ? checklistProgress(task, findings, stamp) : null;
  if (!task || !progress || (task.restored && progress.open === 0)) return null;
  const covered = pagesCovered(pagesRead(task));
  const recorded = progress.total - progress.open;
  const open = progress.items.filter((i) => i.state === "open");
  const name = task.playbook.customTitle ?? t(task.playbook.titleKey);

  return (
    <section className="checklist-task" aria-label={t("checklistTask.title", { name })}>
      <div className="checklist-task-head">
        <ListChecks size={13} aria-hidden />
        <span className="checklist-task-name">{name}</span>
        <span className="checklist-task-count">
          {t("checklistTask.items", { done: recorded, total: progress.total })}
        </span>
        <Button
          variant="ghost"
          size="sm"
          icon
          aria-label={t("checklistTask.dismiss")}
          title={t("checklistTask.dismiss")}
          onClick={() => endChecklistTask(path)}
        >
          <X size={12} aria-hidden />
        </Button>
      </div>
      <p className="checklist-task-coverage">
        {covered.count > 0
          ? t("checklistTask.pagesRead", { ranges: covered.ranges, count: covered.count, total: totalPages })
          : t("checklistTask.nothingRead")}
        {progress.absent > 0 && ` · ${t("checklistTask.absent", { count: progress.absent })}`}
      </p>
      {task.relay && open.length > 0 && (
        // The run continues itself (47.0): which part this is, and the way to stop at the end of it.
        <p className="checklist-task-coverage" role="status">
          {t("checklistTask.relaying", { leg: task.relay.leg, max: MAX_RELAY_LEGS })}{" "}
          <Button variant="ghost" size="sm" onClick={() => setChecklistRelay(path, undefined)}>
            {t("checklistTask.relayStop")}
          </Button>
        </p>
      )}
      {open.length > 0 && (
        <>
          <p className="checklist-task-open">
            {t("checklistTask.open", { items: open.map((i) => i.label).join("; ") })}
          </p>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRunPrompt(continuePrompt(task, progress), { checklist: true, task: openTask(task, progress, t) })}>
            {t("checklistTask.continue", { count: open.length })}
          </Button>
        </>
      )}
    </section>
  );
}
