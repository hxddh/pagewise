/** A file saved again while an answer about it is written, and then renamed, has everything that was kept of it (61.0). */
// @isolate
import { beforeEach, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
const files = vi.hoisted(() => new Map<string, string>());
vi.mock("./file-identity", () => ({
  fileIdentity: async (path: string) => files.get(path) ?? "",
  stillThere: async (path: string, identity?: string) => files.has(path) && (!identity || files.get(path) === identity),
}));
import { loadChat, saveChat } from "../chat/persist";
import { checklistTask, restoreChecklistTask, startChecklistTask } from "./checklist-task";
import { followContent } from "./document-record";
import { __resetDraftsForTests, draftOf, flushDrafts, loadDrafts, setDraft } from "./drafts";
import { __resetFindingStoreForTests, addFinding, flushFindings, getFindings, loadFindings } from "./finding-store";
import { __resetMarkStoreForTests, addMark, flushMarks, getMarks, loadMarks } from "./mark-store";
import { BUILTIN_PLAYBOOKS } from "./playbooks";
import { addRecentFile, placeOf, updateRecentProgress } from "./recent-files";
import { useMemoryStoreBackend } from "./store-testkit";

const disk = useMemoryStoreBackend();
const mark = (text: string) => addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text, stamp: "s1" });
const said = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });
const open = async (path: string, stamp: string) => {
  const identity = files.get(path)!;
  await restoreChecklistTask(path, identity);
  await Promise.all([loadMarks(path, identity, stamp), loadFindings(path, identity, stamp), loadDrafts(path, identity)]);
  return (await loadChat(path, identity)).map((m) => m.id);
};

beforeEach(() => {
  disk.reset();
  files.clear();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetDraftsForTests();
});

it("is known by its new content before it is read again", async () => {
  files.set("/a.pdf", "first");
  await open("/a.pdf", "s1");
  mark("before");
  addFinding("/a.pdf", { pages: [1], claim: "kept", stamp: "s1", author: "reader" });
  setDraft("/a.pdf", "ask", "unsent words");
  startChecklistTask("/a.pdf", BUILTIN_PLAYBOOKS[0]!, "en");
  await saveChat("/a.pdf", [said("q1")], "first");
  await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf", identity: "first" });
  await updateRecentProgress("/a.pdf", { lastPage: 7, identity: "first" });
  await Promise.all([flushMarks(), flushFindings(), flushDrafts()]);

  files.set("/a.pdf", "second");
  expect(await followContent("/a.pdf")).toBe("second");
  mark("drawn while the answer is written");
  await saveChat("/a.pdf", [said("q1"), said("q2")], "second");
  files.delete("/a.pdf");
  files.set("/b.pdf", "second");
  expect(await followContent("/a.pdf")).toBe("");
  await Promise.all([flushMarks(), flushFindings(), flushDrafts()]);
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetDraftsForTests();

  expect(await open("/b.pdf", "s2")).toEqual(["q1", "q2"]);
  // Each says what content it was drawn on: they are looked for in the new one.
  expect(getMarks("/b.pdf").map((m) => [m.text, m.identity])).toEqual([["before", "first"], ["drawn while the answer is written", "first"]]);
  expect(getFindings("/b.pdf").map((f) => f.claim)).toEqual(["kept"]);
  expect(draftOf("/b.pdf", "ask")).toBe("unsent words");
  expect(checklistTask("/b.pdf")?.identity).toBe("second");
  expect((await placeOf("/b.pdf", "second"))?.lastPage).toBe(7);
});
