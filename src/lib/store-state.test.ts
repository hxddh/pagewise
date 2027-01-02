/** A damaged file, or a later version's, stays known for as long as it is so, and a damaged one never stops work for good (61.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { bodyFileName } from "./atomic-store";
import { __resetFindingStoreForTests, addFinding, flushFindings, getFindings, loadFindings, markSampleSeeded } from "./finding-store";
import { __resetMarkStoreForTests, addMark, evidenceRestored, flushMarks, loadMarks, noteEvidenceRestored } from "./mark-store";
import { saveReaderNotes } from "./reader-notes";
import { __resetStoreHealthForTests, dismissStoreState, storeStates, subscribeStoreStates } from "./store-health";
import { BACKUP_AT, useMemoryStoreBackend } from "./store-testkit";

const disk = useMemoryStoreBackend();
const PATH = "/a.pdf";
const RECT = { x: 1, y: 1, width: 5, height: 5 };
const TORN = '{ "marks": { "version": 2, "docs": [{';
const settled = () => vi.waitFor(() => expect(storeStates()[0]).toHaveProperty("backupAt"));
const texts = () => disk.peek<{ marks: { docs: { marks: { text: string }[] }[] } }>("marks.json")?.marks.docs.flatMap((d) => d.marks.map((m) => m.text));
const mark = (text: string) => addMark(PATH, { page: 1, rects: [RECT], text, stamp: "s" });
const said = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });

beforeEach(() => {
  disk.reset();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetStoreHealthForTests();
});

describe("a damaged file with a good backup", () => {
  it("is known with the backup's time until it is whole again, and nothing is moved", async () => {
    disk.seed("marks.json", TORN);
    disk.seed("marks.bak.json", "{ torn too");
    disk.seed("marks.bak.2.json", { marks: { version: 2, docs: [] } });
    const heard = vi.fn();
    subscribeStoreStates(heard);
    await loadMarks(PATH);
    await settled();
    expect(storeStates()).toEqual([{ file: "marks.json", problem: "damaged", backupAt: BACKUP_AT }]);
    expect(storeStates()).toBe(storeStates());
    expect(heard).toHaveBeenCalled();
    mark("new");
    await flushMarks();
    expect(disk.files.get("marks.json")).toBe(TORN);
    expect(disk.files.has("marks.json.damaged")).toBe(false);
    // Put back, by whatever hand: the state goes with the damage.
    disk.seed("marks.json", { marks: { version: 2, docs: [] } });
    await flushMarks();
    expect(storeStates()).toEqual([]);
    expect(texts()).toEqual(["new"]);
  });

  it("comes back after it was dismissed when it is read again", async () => {
    disk.seed("marks.json", TORN);
    disk.seed("marks.bak.json", {});
    await loadMarks(PATH);
    await settled();
    dismissStoreState("marks.json");
    expect(storeStates()).toEqual([]);
    await loadMarks(PATH);
    await vi.waitFor(() => expect(storeStates()).toEqual([{ file: "marks.json", problem: "damaged", backupAt: BACKUP_AT }]));
  });
});

describe("a damaged file without one", () => {
  it("is set aside by the next mark, which is saved, and so is every one after it", async () => {
    disk.seed("marks.json", TORN);
    await loadMarks(PATH);
    await settled();
    expect(storeStates()).toEqual([{ file: "marks.json", problem: "damaged", backupAt: null }]);
    // Reading alone moves nothing.
    await flushMarks();
    expect(disk.files.get("marks.json")).toBe(TORN);
    mark("first");
    await flushMarks();
    expect(texts()).toEqual(["first"]);
    mark("second");
    await flushMarks();
    expect(texts()).toEqual(["first", "second"]);
    expect(disk.files.get("marks.json.damaged")).toBe(TORN);
    expect(storeStates()).toEqual([{ file: "marks.json", problem: "damaged", backupAt: null, begunAgain: true }]);
    dismissStoreState("marks.json");
    expect(storeStates()).toEqual([]);
  });

  it("a record begun again keeps the answers of the damaged one", async () => {
    const body = bodyFileName("aaaaaaaa-0000-0000-0000-000000000001");
    disk.seed("findings.json", "{ half");
    disk.seed(body, JSON.stringify("the whole kept answer"));
    await loadFindings(PATH);
    addFinding(PATH, { pages: [1], claim: "new", stamp: "s" });
    await flushFindings();
    expect(getFindings(PATH).map((f) => f.claim)).toEqual(["new"]);
    expect(JSON.stringify(disk.peek("findings.json"))).toContain("new");
    expect(disk.files.has(body)).toBe(true);
    expect(disk.files.get("findings.json.damaged")).toBe("{ half");
  });

  it("the conversations' list is begun again by the next question", async () => {
    const { loadChat, saveChat } = await import("../chat/persist");
    disk.seed("pagewise-v3-chats.json", "{ half");
    disk.seed("chats/aaaaaaaa-0000-0000-0000-000000000001.json", "[]");
    expect(await loadChat(PATH, "ID")).toEqual([]);
    await saveChat(PATH, [said("q1")], "ID");
    expect((await loadChat(PATH, "ID")).map((m) => m.id)).toEqual(["q1"]);
    expect(disk.files.get("pagewise-v3-chats.json.damaged")).toBe("{ half");
    expect(disk.files.has("chats/aaaaaaaa-0000-0000-0000-000000000001.json")).toBe(true);
  });

  it("what the reader wrote about themselves too", async () => {
    disk.seed("reader-context.json", "{ half");
    await saveReaderNotes("I read contracts");
    expect(disk.files.get("reader-context.json")).toContain("I read contracts");
    expect(disk.files.get("reader-context.json.damaged")).toBe("{ half");
  });
});

describe("a later version's file", () => {
  it("is known when it is read, and not a byte of it is written", async () => {
    const later = JSON.stringify({ marks: { version: 99, docs: [{ path: PATH, marks: ["?"] }] } });
    disk.seed("marks.json", later);
    disk.seed("findings.json", later.replace("marks", "findings"));
    const before = new Map(disk.files);
    await loadMarks(PATH);
    await loadFindings(PATH);
    expect(storeStates()).toEqual([
      { file: "marks.json", problem: "newer" },
      { file: "findings.json", problem: "newer" },
    ]);
    mark("new");
    await flushMarks();
    await markSampleSeeded("sample");
    expect(await noteEvidenceRestored("ID", PATH)).toBe(false);
    expect(await evidenceRestored("ID")).toBe(false);
    expect(disk.files).toEqual(before);
    expect(disk.writes).toEqual([]);
  });
});
