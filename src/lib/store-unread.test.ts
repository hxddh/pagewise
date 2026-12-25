// @isolate
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gone = vi.hoisted(() => new Set<string>());
vi.mock("./file-identity", async (orig) => ({ ...(await orig<object>()), stillThere: async (path: string) => !gone.has(path) }));

import { __setStoreBackendForTests } from "./atomic-store";
import { BUILTIN_PLAYBOOKS } from "./playbooks";
import { checklistProgress, startChecklistTask } from "./checklist-task";
import * as F from "./finding-store";
import * as M from "./mark-store";
import { unreadableStores, unsavedWrites, __resetStoreHealthForTests } from "./store-health";
import { createMemoryStoreBackend } from "./store-testkit";

/** A store file that is whole and cannot be read for a while is not an empty one (53.0). */
const disk = createMemoryStoreBackend();
/** Reads of this file fail, as when another program holds it, until it is cleared. */
let held: string | null = null;
const read = disk.read;
disk.read = async (name) => {
  if (name === held) throw new Error("os error 32");
  return read(name);
};

const RECT = { x: 1, y: 2, width: 3, height: 4 };
const mark = (path: string, text: string, stamp = "s1") => M.addMark(path, { page: 1, rects: [RECT], text, stamp })!;
const texts = (path: string) => M.getMarks(path).map((m) => m.text).sort();
const onDisk = (path: string) =>
  disk
    .peek<{ marks: { docs: { path: string; marks: { text: string }[] }[] } }>("marks.json")
    ?.marks.docs.find((d) => d.path === path)
    ?.marks.map((m) => m.text)
    .sort();
/** As after a restart: nothing in memory, the files as they are. */
function restart() {
  M.__resetMarkStoreForTests();
  F.__resetFindingStoreForTests();
  __resetStoreHealthForTests();
  __setStoreBackendForTests(disk);
}

beforeEach(() => {
  held = null;
  gone.clear();
  disk.reset();
  restart();
});
afterEach(() => vi.useRealTimers());

describe("marks whose file could not be read (53.0)", () => {
  async function stored() {
    for (const path of ["/a.pdf", "/b.pdf"]) {
      await M.loadMarks(path, `id${path}`, "s1");
      mark(path, "one");
      mark(path, "two");
    }
    await M.flushMarks();
    restart();
  }

  it("are tried again at once, so a file held for a moment loses nothing", async () => {
    await stored();
    let fails = 1;
    const real = disk.read;
    disk.read = async (name) => {
      if (name === "marks.json" && fails-- > 0) throw new Error("os error 32");
      return real(name);
    };
    expect((await M.loadMarks("/a.pdf", "id/a.pdf", "s1")).length).toBe(2);
    disk.read = real;
    expect(unreadableStores()).toEqual([]);
  });

  it("are never written over: what is added waits, and is put with them once they are read", async () => {
    await stored();
    const before = disk.files.get("marks.json");
    held = "marks.json";
    expect(await M.loadMarks("/a.pdf", "id/a.pdf", "s1")).toEqual([]);
    expect(await M.loadMarks("/b.pdf", "id/b.pdf", "s1")).toEqual([]);
    expect(unreadableStores()).toMatchObject([{ file: "marks.json" }]);
    expect(M.marksComplete("/a.pdf")).toBe(false);

    mark("/a.pdf", "new");
    await M.flushMarks();
    expect(disk.files.get("marks.json")).toBe(before);
    expect(unsavedWrites()).toEqual(["annotations"]);

    held = null;
    await M.flushMarks();
    expect(texts("/a.pdf")).toEqual(["new", "one", "two"]);
    expect(onDisk("/a.pdf")).toEqual(["new", "one", "two"]);
    expect(texts("/b.pdf")).toEqual(["one", "two"]);
    expect(onDisk("/b.pdf")).toEqual(["one", "two"]);
    expect(unsavedWrites()).toEqual([]);
  });

  it("are not undone away with a mark made before they were read", async () => {
    await stored();
    held = "marks.json";
    await M.loadMarks("/a.pdf", "id/a.pdf", "s1");
    mark("/a.pdf", "new");
    held = null;
    await M.flushMarks();
    M.undoMarkChange("/a.pdf");
    expect(texts("/a.pdf")).toEqual(["one", "two"]);
    M.redoMarkChange("/a.pdf");
    expect(texts("/a.pdf")).toEqual(["new", "one", "two"]);
  });

  it("are read by themselves later, and a closed document's additions still reach the file", async () => {
    await stored();
    held = "marks.json";
    vi.useFakeTimers();
    const loading = M.loadMarks("/a.pdf", "id/a.pdf", "s1");
    await vi.advanceTimersByTimeAsync(1_000);
    await loading;
    mark("/a.pdf", "new");
    M.forgetMarks("/a.pdf");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onDisk("/a.pdf")).toEqual(["one", "two"]);
    held = null;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(onDisk("/a.pdf")).toEqual(["new", "one", "two"]);
    expect(M.getMarks("/a.pdf")).toEqual([]);
  });

  it("do not lose a mark made while they are still being read", async () => {
    await stored();
    const loading = M.loadMarks("/a.pdf", "id/a.pdf", "s1");
    mark("/a.pdf", "early");
    await loading;
    await M.flushMarks();
    expect(onDisk("/a.pdf")).toEqual(["early", "one", "two"]);
  });
});

describe("a record whose file could not be read (53.0)", () => {
  it("keeps every entry when one is added meanwhile", async () => {
    await F.loadFindings("/a.pdf", "id1", "s1");
    F.addFinding("/a.pdf", { pages: [1], claim: "old", body: "the whole answer", stamp: "s1", author: "reader" });
    await F.flushFindings();
    restart();
    held = "findings.json";
    expect(await F.loadFindings("/a.pdf", "id1", "s1")).toEqual([]);
    F.addFinding("/a.pdf", { pages: [1], claim: "new", stamp: "s1" });
    held = null;
    await F.flushFindings();
    restart();
    const back = await F.loadFindings("/a.pdf", "id1", "s1");
    expect(back.map((f) => f.claim).sort()).toEqual(["new", "old"]);
    expect(back.find((f) => f.claim === "old")!.body).toBe("the whole answer");
  });
});

describe("a file that changed (53.0)", () => {
  it("in place, and was renamed later with nothing written between, keeps its marks and record", async () => {
    await M.loadMarks("/a.pdf", "id1", "s1");
    await F.loadFindings("/a.pdf", "id1", "s1");
    mark("/a.pdf", "one");
    F.addFinding("/a.pdf", { pages: [1], claim: "c", stamp: "s1" });
    await Promise.all([M.flushMarks(), F.flushFindings()]);
    restart();
    // Recompiled, opened and read; nothing is marked.
    await M.loadMarks("/a.pdf", "id2", "s2");
    await F.loadFindings("/a.pdf", "id2", "s2");
    await Promise.all([M.flushMarks(), F.flushFindings()]);
    restart();
    gone.add("/a.pdf");
    expect((await M.loadMarks("/b.pdf", "id2", "s2")).map((m) => m.text)).toEqual(["one"]);
    const moved = await F.loadFindings("/b.pdf", "id2", "s2");
    expect(moved.map((f) => f.claim)).toEqual(["c"]);
    // Written on other content: still for the reader to check.
    expect(F.findingsAreStale("/b.pdf", "s2")).toBe(true);
    expect(M.marksAreStale("/b.pdf", "s2")).toBe(true);
  });

  it("only in its date keeps the record current and the checklist where it was", async () => {
    const playbook = BUILTIN_PLAYBOOKS[0]!;
    await F.loadFindings("/a.pdf", "id1", "s1");
    for (const item of playbook.items.slice(0, 5)) {
      F.addFinding("/a.pdf", { pages: [1], claim: item.key, key: item.key, group: item.group, verdict: "ok", stamp: "s1" });
    }
    F.confirmFinding("/a.pdf", F.getFindings("/a.pdf")[0]!.id, true, "s1");
    const task = startChecklistTask("/a.pdf", playbook, "en");
    const { open } = checklistProgress(task, F.activeFindings("/a.pdf"), "s1");
    await F.flushFindings();
    restart();
    await F.loadFindings("/a.pdf", "id1", "s2");
    expect(F.findingsAreStale("/a.pdf", "s2")).toBe(false);
    expect(checklistProgress(task, F.activeFindings("/a.pdf"), "s2").open).toEqual(open);
  });

  it("only in its date keeps an entry from before 53.0 current once it was opened unchanged", async () => {
    disk.seed("findings.json", {
      findings: { version: 2, docs: [{ path: "/a.pdf", identity: "id1", findings: [
        { id: "f-same", pages: [1], claim: "same", evidence: "", createdAt: 1, stamp: "s1" },
        { id: "f-before", pages: [1], claim: "before an edit", evidence: "", createdAt: 2, stamp: "s0" },
      ] }] },
    });
    restart();
    await F.loadFindings("/a.pdf", "id1", "s1");
    await F.flushFindings();
    restart();
    await F.loadFindings("/a.pdf", "id1", "s2");
    expect(F.getFindings("/a.pdf").map((f) => f.stamp)).toEqual(["s2", "s0"]);
  });
});
