import { describe, expect, it } from "vitest";
import { taskInText, taskLine, taskOf, taskOfMessage } from "./asked-task";
import { continuePrompt, openTask, type ChecklistProgress, type ChecklistTask } from "./checklist-task";
import { searchMessages } from "./conversation-search";
import { chatToMarkdown } from "./export-markdown";
import { buildDraftFromRecordPrompt, buildPlaybookPrompt, BUILTIN_PLAYBOOKS, parseCustomPlaybook } from "./playbooks";
import type { PageWiseUIMessage } from "./message-metadata";

const t = (key: string, vars?: Record<string, string | number>) => [key, ...Object.values(vars ?? {})].join(" ");
const contract = BUILTIN_PLAYBOOKS[0]!;
const asks = (text: string, metadata?: object): PageWiseUIMessage => ({ id: "q", role: "user", parts: [{ type: "text", text }], ...(metadata ? { metadata } : {}) }) as PageWiseUIMessage;

describe("a checklist or a memo as it was asked for (59.0)", () => {
  it.each(["en", "zh-CN"])("is read back from the instructions an old conversation holds (%s)", (locale) => {
    for (const pb of BUILTIN_PLAYBOOKS) expect(taskInText(buildPlaybookPrompt(pb, locale), t)).toEqual(taskOf(pb, locale, t));
    expect(taskInText(buildDraftFromRecordPrompt(locale), t)).toEqual({ title: "record.draftFromRecord", items: [] });
    const custom = parseCustomPlaybook("# Mine\n- Notice: thirty days\n- Fees", "Mine", locale)!;
    // The name of a checklist of the reader's own is not in the words sent.
    expect(taskInText(buildPlaybookPrompt(custom, locale), t)).toEqual({ ...taskOf(custom, locale, t), title: "playbooks.customTitle" });
  });

  it.each(["en", "zh-CN"])("and a part that goes on by itself, as what was left (%s)", (locale) => {
    const task: ChecklistTask = { path: "/a.pdf", playbook: contract, locale, runs: [] };
    const items = contract.items.map((item, i) => ({ item, label: item.key, state: i < 3 ? ("done" as const) : ("open" as const) }));
    const progress: ChecklistProgress = { items, done: 3, absent: 0, open: items.length - 3, total: items.length };
    const left = openTask(task, progress, t);
    expect(left).toMatchObject({ title: "playbooks.contractRisk", left: true });
    expect(left.items).toHaveLength(items.length - 3);
    expect(taskInText(continuePrompt(task, progress), t)).toEqual(left);
    expect(taskInText(`${continuePrompt(task, progress)}\n\nAlso the annex`, t)).toEqual({ ...left, said: "Also the annex" });
  });

  it("is not seen in the reader's own words, about a checklist or quoting one", () => {
    expect(taskInText("Go through this checklist: 1. [Liability] Cap: how much?", t)).toBeNull();
    expect(taskInText(`What does this mean?\n\n${buildPlaybookPrompt(contract, "en")}`, t)).toBeNull();
  });

  it("is what went with the message, whatever its instructions read by then", () => {
    const task = { title: "Mine", items: [{ key: "Fees", label: "All of them" }] };
    expect(taskOfMessage(asks("Instructions of a later version", { task }), t)).toEqual(task);
    expect(taskOfMessage(asks("Hello", { task: { title: 4 } }), t)).toBeNull();
    expect(taskOfMessage(asks("Hello", { task: { title: "Mine", items: [null, { key: 1 }] } }), t)).toEqual({ title: "Mine", items: [] });
    expect(taskLine({ ...task, left: true, said: "And the annex" }, t)).toBe("Mine · playbooks.pointsLeft 1\n\nAnd the annex");
  });

  it("is exported and found by its name and items", () => {
    const list = [asks(buildPlaybookPrompt(contract, "en"))];
    const md = chatToMarkdown(list, "a.pdf", "en", undefined, t);
    expect(md).toContain(`playbooks.contractRisk · playbooks.points ${contract.items.length}\n\n- `);
    expect(md).toContain(contract.items[0]!.labelEn);
    expect(md).not.toContain("verbatim");
    expect(searchMessages(list, "verbatim", () => "Contract risk")).toEqual([]);
    expect(searchMessages(list, "contract", () => "Contract risk")).toHaveLength(1);
  });
});
