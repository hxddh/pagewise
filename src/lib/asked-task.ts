/**
 * A checklist or a memo as the reader asked for it (59.0): its name and what it goes through.
 *
 * What the model is sent is a page of instructions the reader never wrote. The name and the items
 * go with the message, and stand for those words wherever the conversation is shown or exported.
 * A conversation from before that has the instructions only, and so has one said to a running
 * answer: they are read back from the text, which has kept its first and last lines since 42.0.
 */
import type { UIMessage } from "ai";
import type { TranslateFn } from "./llm-errors";
import { getPageWiseMetadata } from "./message-metadata";
import { extractUserText } from "./messages-utils";
import { BUILTIN_PLAYBOOKS, buildDraftFromRecordPrompt, buildPlaybookPrompt, localizedItem, type Playbook } from "./playbooks";

export interface AskedTask {
  title: string;
  items: { key: string; label: string }[];
  /** Goes on with a checklist: the items that were left. */
  left?: boolean;
  /** What the reader said since, taken into the question when it was asked again. */
  said?: string;
}

export function taskOf(playbook: Playbook, locale: string, t: TranslateFn, items = playbook.items): AskedTask {
  return {
    title: playbook.customTitle ?? t(playbook.titleKey),
    items: items.map((item) => {
      const { key, label } = localizedItem(item, locale);
      return { key, label };
    }),
    ...(items.length < playbook.items.length ? { left: true } : {}),
  };
}

/** What the app's own instructions begin and end with. Put together once: every question of a long conversation is held to them. */
let wording: { locale: string; memo: string; first: string; last: string }[] | undefined;
const wordings = () =>
  (wording ??= ["zh-CN", "en"].map((locale) => {
    const lines = buildPlaybookPrompt(BUILTIN_PLAYBOOKS[0]!, locale).split("\n");
    return { locale, memo: buildDraftFromRecordPrompt(locale), first: lines[0]!, last: lines.at(-1)! };
  }));

/** The task whose instructions `text` is, or null for words of the reader's own. */
export function taskInText(text: string, t: TranslateFn): AskedTask | null {
  for (const { locale, memo, first, last: lastLine } of wordings()) {
    if (text.startsWith(memo)) return withSaid({ title: t("record.draftFromRecord"), items: [] }, text.slice(memo.length));
    const from = text.indexOf(first);
    if (from < 0) continue;
    const last = text.indexOf(lastLine, from);
    const goesOn = /^(?:继续核查清单：|Continuing the checklist: ).*\n\n$/.test(text.slice(0, from));
    if (last < 0 || (from > 0 && !goesOn)) continue;
    const items = [...text.slice(from, last).matchAll(/^\d+\. \[[^\]]*\] (.+?)(?:：|: )(.*)$/gm)].map((m) => ({ key: m[1]!, label: m[2]! }));
    if (items.length === 0) continue;
    const known = BUILTIN_PLAYBOOKS.find((pb) => items.every((i) => pb.items.some((item) => localizedItem(item, locale).key === i.key)));
    const task: AskedTask = { title: t(known?.titleKey ?? "playbooks.customTitle"), items, ...(goesOn ? { left: true } : {}) };
    // A continuation ends on one more line of the app's own.
    const after = text.slice(last + lastLine.length);
    return withSaid(task, goesOn ? after.replace(/^\n[^\n]*/, "") : after);
  }
  return null;
}

const withSaid = (task: AskedTask, said: string): AskedTask => (said.trim() ? { ...task, said: said.trim() } : task);

/** The task a question of the conversation is: as it was sent, or read back from its words. */
export function taskOfMessage(message: UIMessage, t: TranslateFn): AskedTask | null {
  if (message.role !== "user") return null;
  const task = getPageWiseMetadata(message)?.task as Partial<AskedTask> | undefined;
  if (typeof task?.title === "string" && Array.isArray(task.items)) {
    return { ...task, title: task.title, items: task.items.filter((i) => typeof i?.key === "string" && typeof i.label === "string") };
  }
  return taskInText(extractUserText(message), t);
}

/** A task in one line: "Contract review · 8 points". */
export function taskLine(task: AskedTask, t: TranslateFn): string {
  const count = task.items.length;
  const head = count > 0 ? `${task.title} · ${t(task.left ? "playbooks.pointsLeft" : "playbooks.points", { count })}` : task.title;
  return task.said ? `${head}\n\n${task.said}` : head;
}

/** Words said to a running answer, as they are shown: a checklist by its name. */
export function shownWords(text: string, t: TranslateFn): string {
  const task = taskInText(text, t);
  return task ? taskLine(task, t) : text;
}
