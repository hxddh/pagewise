import { describe, expect, it } from "vitest";
import {
  checklistProgress,
  continuePrompt,
  pagesCovered,
  startChecklistTask,
  checklistTask,
  endChecklistTask,
} from "./checklist-task";
import type { Playbook } from "./playbooks";
import type { Finding } from "./finding-store";

const playbook: Playbook = {
  id: "custom",
  titleKey: "t",
  descKey: "d",
  items: [
    { group: "Terms", key: "Term", labelEn: "How long it runs", labelZh: "期限" },
    { group: "Terms", key: "Liability Cap", keyZh: "责任上限", labelEn: "The cap", labelZh: "上限" },
    { group: "Exit", key: "Termination", labelEn: "How it ends", labelZh: "终止" },
  ],
};
const entry = (key: string, extra: Partial<Finding> = {}): Finding =>
  ({ id: key, key, pages: [1], claim: "c", evidence: "e", createdAt: 1, stamp: "s", ...extra }) as Finding;

describe("a checklist run as a task (46.0)", () => {
  it("reads each item's state from the record, by its key in either language", () => {
    const task = startChecklistTask("/d.pdf", playbook, "en", 100);
    const p = checklistProgress(task, [
      entry("term"),
      entry("责任上限", { verdict: "missing" }),
      entry("Termination", { struck: true }),
    ]);
    expect(p.items.map((i) => i.state)).toEqual(["done", "absent", "open"]);
    expect([p.done, p.absent, p.open, p.total]).toEqual([1, 1, 1, 3]);
    expect(checklistTask("/d.pdf")).toBe(task);
    endChecklistTask("/d.pdf");
    expect(checklistTask("/d.pdf")).toBeNull();
  });

  it("continues with the open items only, and asks what was covered", () => {
    const task = startChecklistTask("/d.pdf", playbook, "en", 100);
    const prompt = continuePrompt(task, checklistProgress(task, [entry("Term"), entry("Liability Cap")]));
    expect(prompt).toMatch(/2 of 3 items are already in the record/);
    expect(prompt).toContain("Termination");
    expect(prompt).not.toContain("Liability Cap");
    expect(prompt).toMatch(/which pages this run read/);
    endChecklistTask("/d.pdf");
  });

  it("says the pages read as ranges", () => {
    expect(pagesCovered([3, 1, 2, 2, 7, 9, 10])).toEqual({ count: 6, ranges: "1–3, 7, 9–10" });
    expect(pagesCovered([])).toEqual({ count: 0, ranges: "" });
  });
});
