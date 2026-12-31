import { useEffect, useEffectEvent, useRef } from "react";
import type { UIMessage } from "ai";
import {
  checklistAnswerIds,
  claimChecklistRun,
  checklistProgress,
  checklistTask,
  continuePrompt,
  openTask,
  relayNext,
  setChecklistRelay,
  type ChecklistMessage,
} from "../lib/checklist-task";
import { activeFindings } from "../lib/finding-store";
import { getPageWiseMetadata } from "../lib/message-metadata";
import { useI18n } from "../i18n";
import type { SendOptions } from "./useChatSend";

/** A message as the checklist task finds its answers by (47.0): a prompt's text, what was steered in. */
export function checklistMessage(m: { id: string; role: string; parts: ReadonlyArray<{ type: string; text?: string; parts?: ReadonlyArray<{ type: string; text?: string }> }> }): ChecklistMessage {
  const textOf = (parts: ReadonlyArray<{ type: string; text?: string }>) =>
    parts.map((p) => (p.type === "text" ? (p.text ?? "") : "")).join("");
  if (m.role === "user") return { id: m.id, role: m.role, text: textOf(m.parts) };
  const said = m.parts.flatMap((p) => (p.type === "steering-message" && p.parts ? [p.parts.map((q) => (q.type === "text" ? (q.text ?? "") : "")).join(" ")] : []));
  return { id: m.id, role: m.role, startedAt: getPageWiseMetadata(m as Parameters<typeof getPageWiseMetadata>[0])?.startedAt, said };
}

/** The record's count when a reader sends a checklist run: where its relay starts (47.0). */
export function startChecklistRelay(path: string, stamp: string): void {
  const task = checklistTask(path);
  if (!task) return;
  const progress = checklistProgress(task, activeFindings(path), stamp);
  setChecklistRelay(path, { leg: 1, recordedAtSend: progress.total - progress.open });
}

/**
 * The checklist relay (47.0; `ChecklistRelay`): when a run ends, the part that
 * just ran is judged by its answer — finished, not failed, and the record
 * grew — and the next part is sent with the items still open, or the relay
 * ends. The part is claimed as the task's run when `send` hands it over
 * (`onDispatch`), without restarting the relay; a part that is not sent
 * after all ends the relay (47.1.0).
 */
export function useChecklistRelay({
  path,
  stamp,
  busy,
  failed,
  messages,
  send,
}: {
  path: string | null;
  stamp: string;
  busy: boolean;
  failed: boolean;
  messages: readonly UIMessage[];
  send: (prompt: string, opts: SendOptions) => Promise<boolean> | void;
}): void {
  const { t } = useI18n();
  const onRunEnded = useEffectEvent(() => {
    if (!path) return;
    const task = checklistTask(path);
    if (!task?.relay) return;
    const ids = checklistAnswerIds(task, messages.map((m) => checklistMessage(m as never)));
    const answer = [...messages].reverse().find((m) => ids.has(m.id));
    const progress = checklistProgress(task, activeFindings(path), stamp);
    const next = relayNext(task, progress, {
      finishReason: answer ? getPageWiseMetadata(answer)?.finishReason : undefined,
      failed,
    });
    setChecklistRelay(path, next ?? undefined);
    if (!next) return;
    const prompt = continuePrompt(task, progress);
    const after = messages.at(-1)?.id;
    const ended = () => {
      if (checklistTask(path)?.relay === next) setChecklistRelay(path, undefined);
    };
    const sent = send(prompt, {
      task: openTask(task, progress, t),
      // Claimed by the relay, not by whoever sends: the part's answer is the first one after the last message.
      onDispatch: () => {
        claimChecklistRun(path, { at: Date.now(), prompt, after });
        return ended;
      },
    });
    // Refused before it went (a send already being prepared): no part runs, so none ends the relay.
    if (sent) void sent.then((ok) => !ok && ended(), ended);
  });
  // A relay this hook did not see end — the document was closed mid-part — is
  // not continued on reopening, which would send without the reader, and is
  // not left saying "Continuing…" either.
  const onMount = useEffectEvent(() => {
    if (path && !busy && checklistTask(path)?.relay) setChecklistRelay(path, undefined);
  });
  useEffect(() => onMount(), [path]);
  const wasBusy = useRef(busy);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (ended) onRunEnded();
  }, [busy]);
}
