import { describe, expect, it, vi } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";
import {
  checklistProgress,
  continuePrompt,
  pagesCovered,
  startChecklistTask,
  checklistTask,
  endChecklistTask,
  restoreChecklistTask,
  claimChecklistRun,
  checklistAnswerIds,
} from "./checklist-task";
import { docCache } from "./doc-cache";
import type { Playbook } from "./playbooks";
import type { Finding } from "./finding-store";

const disk = useMemoryStoreBackend();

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
    const task = startChecklistTask("/d.pdf", playbook, "en");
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
    const task = startChecklistTask("/d.pdf", playbook, "en");
    const prompt = continuePrompt(task, checklistProgress(task, [entry("Term"), entry("Liability Cap")]));
    expect(prompt).toMatch(/2 of 3 items are already in the record/);
    expect(prompt).toContain("Termination");
    expect(prompt).not.toContain("Liability Cap");
    expect(prompt).toMatch(/which pages this run read/);
    endChecklistTask("/d.pdf");
  });

  it("tells apart items that share a key under different headings by their group", () => {
    const task = startChecklistTask(
      "/d.pdf",
      {
        ...playbook,
        items: [
          { group: "Buyer", key: "Notice", labelEn: "Buyer notice period", labelZh: "买方通知期" },
          { group: "Seller", groupZh: "卖方", key: "Notice", labelEn: "Seller notice period", labelZh: "卖方通知期" },
          { group: "Seller", key: "Price", labelEn: "The price", labelZh: "价格" },
        ],
      },
      "en",
    );
    const p = checklistProgress(task, [entry("Notice", { group: "Buyer" }), entry("Price")]);
    expect(p.items.map((i) => i.state)).toEqual(["done", "open", "done"]);
    const zh = checklistProgress(task, [entry("Notice", { group: "卖方", verdict: "missing" })]);
    expect(zh.items.map((i) => i.state)).toEqual(["open", "absent", "open"]);
    endChecklistTask("/d.pdf");
  });

  it("counts the answers its sends ran, steered or new, and not the questions in between", () => {
    const task = startChecklistTask("/d.pdf", playbook, "en");
    claimChecklistRun("/d.pdf", { at: 100, into: "a1" });
    claimChecklistRun("/d.pdf", { at: 300 });
    claimChecklistRun("/other.pdf", { at: 300 });
    const answers = [
      { id: "a1", role: "assistant", startedAt: 50 },
      { id: "a2", role: "assistant", startedAt: 200 },
      { id: "a3", role: "assistant", startedAt: 310 },
      { id: "a4", role: "assistant", startedAt: 400 },
    ];
    expect(task.runs).toEqual([]);
    expect([...checklistAnswerIds(checklistTask("/d.pdf")!, answers)]).toEqual(["a1", "a3"]);
    endChecklistTask("/d.pdf");
  });

  it("finds a run's answer by its prompt: a Stop that kept no answer does not hand it the next question's (47.0)", () => {
    startChecklistTask("/d.pdf", playbook, "en");
    claimChecklistRun("/d.pdf", { at: 100, prompt: "Run the checklist" });
    const messages = [
      { id: "u1", role: "user", text: "Run the checklist" },
      // Stopped before anything was written: no answer kept. The reader then asked something else.
      { id: "u2", role: "user", text: "What is the fee?" },
      { id: "a2", role: "assistant", startedAt: 300 },
    ];
    expect([...checklistAnswerIds(checklistTask("/d.pdf")!, messages)]).toEqual([]);
    endChecklistTask("/d.pdf");
  });

  it("finds a prompt steered in before its answer existed, and a fresh one after it", () => {
    startChecklistTask("/d.pdf", playbook, "en");
    // Sent while the run was still `submitted`: no assistant message to name yet.
    claimChecklistRun("/d.pdf", { at: 100, prompt: "Run the checklist" });
    claimChecklistRun("/d.pdf", { at: 500, prompt: "Continue: items 4-8" });
    const messages = [
      { id: "u0", role: "user", text: "Summarize" },
      { id: "a0", role: "assistant", startedAt: 90, said: ["Run the checklist"] },
      { id: "u1", role: "user", text: "Continue: items 4-8" },
      { id: "a1", role: "assistant", startedAt: 510 },
    ];
    expect([...checklistAnswerIds(checklistTask("/d.pdf")!, messages)]).toEqual(["a0", "a1"]);
    endChecklistTask("/d.pdf");
  });

  it("the same checklist run again does not take the last run's answer (Codex on #247)", () => {
    startChecklistTask("/d.pdf", playbook, "en");
    const earlier = [
      { id: "u1", role: "user", text: "Run the checklist" },
      { id: "a1", role: "assistant", startedAt: 10 },
    ];
    claimChecklistRun("/d.pdf", { at: 100, prompt: "Run the checklist", after: "a1" });
    expect([...checklistAnswerIds(checklistTask("/d.pdf")!, earlier)]).toEqual([]);
    const now = [...earlier, { id: "u2", role: "user", text: "Run the checklist" }, { id: "a2", role: "assistant", startedAt: 110 }];
    expect([...checklistAnswerIds(checklistTask("/d.pdf")!, now)]).toEqual(["a2"]);
    endChecklistTask("/d.pdf");
  });

  it("leaves an item open while its entry is from an older version of the file", () => {
    const task = startChecklistTask("/d.pdf", playbook, "en");
    const findings = [entry("Term", { stamp: "v1" }), entry("Termination", { stamp: "v2" })];
    expect(checklistProgress(task, findings, "v2").items.map((i) => i.state)).toEqual(["open", "open", "done"]);
    expect(checklistProgress(task, findings).items.map((i) => i.state)).toEqual(["done", "open", "done"]);
    const prompt = continuePrompt(task, checklistProgress(task, findings, "v2"));
    expect(prompt).toContain("How long it runs");
    endChecklistTask("/d.pdf");
  });

  it("says the pages read as ranges", () => {
    expect(pagesCovered([3, 1, 2, 2, 7, 9, 10])).toEqual({ count: 6, ranges: "1–3, 7, 9–10" });
    expect(pagesCovered([])).toEqual({ count: 0, ranges: "" });
  });
});

describe("a checklist left half done when the app was closed (52.0)", () => {
  it("is there to continue on the next opening, with nothing running", async () => {
    startChecklistTask("/kept.pdf", playbook, "en");
    claimChecklistRun("/kept.pdf", { at: 5, prompt: "check" });
    await vi.waitFor(() => expect(disk.files.get("reader-context.json")).toMatch(/"prompt": *"check"/));
    // The app again: nothing in memory, the file as it was.
    vi.resetModules();
    const again = await import("./checklist-task");
    expect(again.checklistTask("/kept.pdf")).toBeNull();
    await again.restoreChecklistTask("/kept.pdf");
    expect(again.checklistTask("/kept.pdf")).toMatchObject({ restored: true, playbook, runs: [{ at: 5 }] });
    expect(again.checklistTask("/kept.pdf")!.relay).toBeUndefined();
    again.endChecklistTask("/kept.pdf");
    await vi.waitFor(() => expect(disk.files.get("reader-context.json")).not.toContain("/kept.pdf"));
  });

  it("moves with a renamed document, and once ended does not come back (Codex on #266)", async () => {
    const stored = () => disk.files.get("reader-context.json") ?? "";
    vi.spyOn(docCache, "get").mockReturnValue({ identity: "same-bytes" } as never);
    startChecklistTask("/old.pdf", playbook, "en");
    await vi.waitFor(() => expect(stored()).toContain("/old.pdf"));
    vi.restoreAllMocks();
    vi.resetModules();
    let app = await import("./checklist-task");
    await app.restoreChecklistTask("/new.pdf", "same-bytes");
    expect(app.checklistTask("/new.pdf")).toMatchObject({ path: "/new.pdf", restored: true });
    await vi.waitFor(() => expect(stored()).toContain("/new.pdf"));
    expect(stored()).not.toContain("/old.pdf");
    app.endChecklistTask("/new.pdf");
    await vi.waitFor(() => expect(stored()).not.toContain("/new.pdf"));
    vi.resetModules();
    app = await import("./checklist-task");
    await app.restoreChecklistTask("/new.pdf", "same-bytes");
    expect(app.checklistTask("/new.pdf")).toBeNull();
  });

  it.each([["while it was open", false], ["since", true]])("moves with a document saved again %s, and then renamed (60.0)", async (_when, closed) => {
    const stored = () => disk.files.get("reader-context.json") ?? "";
    vi.spyOn(docCache, "get").mockReturnValue({ identity: "before" } as never);
    startChecklistTask("/edited.pdf", playbook, "en");
    await vi.waitFor(() => expect(stored()).toContain("/edited.pdf"));
    vi.restoreAllMocks();
    if (closed) vi.resetModules();
    await (closed ? await import("./checklist-task") : { restoreChecklistTask }).restoreChecklistTask("/edited.pdf", "after");
    await vi.waitFor(() => expect(stored()).toContain("after"));
    vi.resetModules();
    const app = await import("./checklist-task");
    await app.restoreChecklistTask("/renamed.pdf", "after");
    expect(app.checklistTask("/renamed.pdf")).toMatchObject({ path: "/renamed.pdf", restored: true });
    app.endChecklistTask("/renamed.pdf");
    endChecklistTask("/edited.pdf");
  });
});
