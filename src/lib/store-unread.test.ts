// @isolate
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gone = vi.hoisted(() => new Set<string>());
/** Paths another file was saved under since, and its content. */
const contentAt = vi.hoisted(() => new Map<string, string>());
vi.mock("./file-identity", async (orig) => ({
  ...(await orig<object>()),
  stillThere: async (path: string, identity?: string) => !gone.has(path) && (!identity || (contentAt.get(path) ?? identity) === identity),
}));

import { __setStoreBackendForTests } from "./atomic-store";
import { BUILTIN_PLAYBOOKS } from "./playbooks";
import { checklistProgress, startChecklistTask } from "./checklist-task";
import * as F from "./finding-store";
import * as M from "./mark-store";
import { unreadableStores, unsavedWrites, __resetStoreHealthForTests } from "./store-health";
import { createMemoryStoreBackend } from "./store-testkit";

/** A store file that is whole and cannot be read for a while is not an empty one (53.0). */
const disk = createMemoryStoreBackend();
/** Reads of files whose name has this in it fail, as when another program holds one, until it is cleared. */
let held: string | null = null;
const read = disk.read;
disk.read = async (name) => {
  if (held !== null && name.includes(held)) throw new Error("os error 32");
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
  contentAt.clear();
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

  it("do not go back to a name the file had two names ago (60.0)", async () => {
    await stored();
    held = "marks";
    await M.loadMarks("/a.pdf", "id/a.pdf", "s1");
    held = null;
    gone.add("/a.pdf");
    await M.loadMarks("/a2.pdf", "id/a.pdf", "s1");
    gone.add("/a2.pdf");
    await M.loadMarks("/a3.pdf", "id/a.pdf", "s1");
    M.setMarkNote("/a2.pdf", M.getMarks("/a2.pdf")[0]!.id, "late");
    for (const path of ["/a.pdf", "/a2.pdf"]) M.forgetMarks(path);
    await M.flushMarks();
    await M.flushMarks();
    restart();
    await M.loadMarks("/a3.pdf", "id/a.pdf", "s1");
    expect(M.getMarks("/a3.pdf").map((m) => m.note ?? "").sort()).toEqual(["", "late"]);
  });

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

  it("only in its date, or around marks that still hold, leaves none old after an undo (54.0)", async () => {
    await M.loadMarks("/a.pdf", "id1", "s1");
    mark("/a.pdf", "one");
    mark("/a.pdf", "two");
    await M.flushMarks();
    await M.loadMarks("/a.pdf", "id1", "s2");
    M.undoMarkChange("/a.pdf");
    expect(texts("/a.pdf")).toEqual(["one"]);
    expect(M.marksAreStale("/a.pdf", "s2")).toBe(false);
    await M.flushMarks();
    await M.loadMarks("/a.pdf", "id2", "s3");
    M.confirmMarks("/a.pdf", new Set(M.getMarks("/a.pdf").map((m) => m.id)), "s3");
    M.redoMarkChange("/a.pdf");
    M.undoMarkChange("/a.pdf");
    expect(M.marksAreStale("/a.pdf", "s3")).toBe(false);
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

describe("the old version of a file, set aside when a new one took its name (54.0)", () => {
  const claims = (path: string) => F.getFindings(path).map((f) => f.claim).sort();
  const open = async (path: string, identity: string, stamp: string) => {
    await M.loadMarks(path, identity, stamp);
    await F.loadFindings(path, identity, stamp);
  };
  const close = async (path: string) => {
    await Promise.all([M.flushMarks(), F.flushFindings()]);
    M.forgetMarks(path);
    F.forgetFindings(path);
  };
  /** "contract.pdf" with a mark and a kept answer is kept as "contract-v1.pdf"; v2 is saved as "contract.pdf". */
  async function replaced() {
    await open("/contract.pdf", "v1", "s1");
    mark("/contract.pdf", "on v1");
    F.addFinding("/contract.pdf", { pages: [1], claim: "v1 says", body: "the whole answer", stamp: "s1", author: "reader" });
    await close("/contract.pdf");
    contentAt.set("/contract.pdf", "v2");
    restart();
  }

  it.each(["the old one first", "the new one first"])("has its marks and conclusions, and the new one keeps them too (%s)", async (order) => {
    await replaced();
    if (order === "the new one first") {
      await open("/contract.pdf", "v2", "s2");
      mark("/contract.pdf", "on v2", "s2");
      await close("/contract.pdf");
      restart();
    }
    await open("/contract-v1.pdf", "v1", "s1");
    expect(texts("/contract-v1.pdf")).toEqual(["on v1"]);
    expect(claims("/contract-v1.pdf")).toEqual(["v1 says"]);
    expect(M.marksAreStale("/contract-v1.pdf", "s1")).toBe(false);
    // Each has its own from here on: struck out and taken away in one, it stands in the other.
    M.removeMark("/contract-v1.pdf", M.getMarks("/contract-v1.pdf")[0]!.id);
    await close("/contract-v1.pdf");
    restart();
    await open("/contract.pdf", "v2", "s2");
    expect(texts("/contract.pdf")).toContain("on v1");
    expect(F.getFindings("/contract.pdf")[0]!.body).toBe("the whole answer");
    await open("/contract-v1.pdf", "v1", "s1");
    // Emptied by the reader, it is not filled again.
    expect(texts("/contract-v1.pdf")).toEqual([]);
    const [kept] = F.getFindings("/contract-v1.pdf");
    expect(kept!.body).toBe("the whole answer");
    expect(kept!.id).not.toBe(F.getFindings("/contract.pdf")[0]!.id);
  });

  it("has them beside what an older version had under the same name", async () => {
    await open("/draft-old.pdf", "v1", "s1");
    mark("/draft-old.pdf", "on v1");
    await close("/draft-old.pdf");
    await open("/draft.pdf", "v2", "s2");
    mark("/draft.pdf", "on v2", "s2");
    await close("/draft.pdf");
    contentAt.set("/draft.pdf", "v3");
    await open("/draft-old.pdf", "v2", "s2");
    expect(texts("/draft-old.pdf")).toEqual(["on v1", "on v2"]);
    await close("/draft-old.pdf");
    restart();
    await open("/draft-old.pdf", "v2", "s2");
    expect(texts("/draft-old.pdf")).toEqual(["on v1", "on v2"]);
  });

  it("is no reason to give a copy of an unchanged file its record", async () => {
    await open("/template.pdf", "v1", "s1");
    mark("/template.pdf", "one");
    await close("/template.pdf");
    // Another copy, filled in since: what was marked on it before is not the third one's either.
    await open("/client-a.pdf", "v1", "s1");
    mark("/client-a.pdf", "for A");
    await close("/client-a.pdf");
    contentAt.set("/client-a.pdf", "filled");
    await open("/client-a.pdf", "filled", "s2");
    await close("/client-a.pdf");
    await open("/client-b.pdf", "v1", "s1");
    expect(texts("/client-b.pdf")).toEqual([]);
    expect(onDisk("/client-a.pdf")).toEqual(["for A"]);
    expect(onDisk("/template.pdf")).toEqual(["one"]);
  });

  it("waits for a kept answer whose text cannot be read, and never copies it without", async () => {
    await replaced();
    held = "finding-bodies/";
    await F.loadFindings("/contract-v1.pdf", "v1", "s1");
    await F.flushFindings();
    expect(F.getFindings("/contract-v1.pdf")).toEqual([]);
    held = null;
    await F.flushFindings();
    expect(F.getFindings("/contract-v1.pdf").map((f) => f.body)).toEqual(["the whole answer"]);
  });
});

describe("a kept answer whose text could not be read (54.0)", () => {
  it.each(["one file", "the folder"])("is said, keeps nothing else back, and is read again (%s)", async (what) => {
    await F.loadFindings("/a.pdf", "id1", "s1");
    for (const claim of ["one", "two"]) F.addFinding("/a.pdf", { pages: [1], claim, body: `BODY ${claim}`, stamp: "s1", author: "reader" });
    const one = F.getFindings("/a.pdf")[0]!;
    await F.flushFindings();
    restart();
    const list = disk.list;
    if (what === "one file") held = one.id;
    else disk.list = async () => { throw new Error("os error 32"); };
    vi.useFakeTimers();
    const loading = F.loadFindings("/a.pdf", "id1", "s1");
    await vi.advanceTimersByTimeAsync(1_500);
    await loading;
    expect(F.getFindings("/a.pdf").map((f) => f.body)).toEqual([undefined, what === "one file" ? "BODY two" : undefined]);
    expect(unreadableStores()).toHaveLength(1);
    expect(unsavedWrites()).toEqual([]);
    held = null;
    disk.list = list;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(F.getFindings("/a.pdf").map((f) => f.body)).toEqual(["BODY one", "BODY two"]);
    expect(unreadableStores()).toEqual([]);
  });
});
