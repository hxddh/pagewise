import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";

vi.mock("./file-identity", () => ({ stillThere: async () => false, fileIdentity: async () => "" }));

const { __resetFindingStoreForTests, flushFindings, forgetFindings, getFindings, loadFindings } = await import("./finding-store");
const { __resetMarkStoreForTests, flushMarks, getMarks, loadMarks } = await import("./mark-store");

/**
 * A file renamed between sessions, opened over another document (51.0). The document being left
 * saves itself while the renamed one is still being read: that save used to drop the old path's
 * record, with the new one not in memory yet, and the reader's conclusions were gone from disk.
 */
const store = useMemoryStoreBackend();
const ID = "aaaaaaaa-0000-0000-0000-000000000001";
const kept = { id: ID, pages: [1], claim: "The cap is 5%", evidence: "e", createdAt: 1, stamp: "s", author: "reader" };
const paths = () => (JSON.parse(store.files.get("findings.json")!).findings.docs as { path: string; identity?: string }[]).map((d) => `${d.path} ${d.identity}`);

beforeEach(() => {
  store.reset();
  __resetFindingStoreForTests();
  __resetMarkStoreForTests();
  store.seed("findings.json", { findings: { version: 2, docs: [{ path: "/old.pdf", identity: "ID", findings: [kept] }] } });
  store.seed(`finding-bodies/${ID}.json`, JSON.stringify("the whole kept answer"));
});

describe("a renamed file's record", () => {
  it("survives another document's save while it is being read", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const reading = new Promise<void>((r) => (reached = r));
    const list = store.list.bind(store);
    const held = vi.spyOn(store, "list").mockImplementationOnce(async (dir) => {
      reached();
      await gate;
      return list(dir);
    });
    const opening = loadFindings("/new.pdf", "ID");
    await reading;
    forgetFindings("/A.pdf");
    await flushFindings();
    expect(paths()).toEqual(["/old.pdf ID"]);
    release();
    await opening;
    expect(getFindings("/new.pdf").map((f) => f.claim)).toEqual(["The cap is 5%"]);
    await flushFindings();
    expect(paths()).toEqual(["/new.pdf ID"]);
    held.mockRestore();
  });

  it("stays where it was when it could not be read", async () => {
    const held = vi.spyOn(store, "list").mockRejectedValueOnce(new Error("disk"));
    await loadFindings("/new.pdf", "ID");
    await flushFindings();
    expect(paths()).toHaveLength(1);
    held.mockRestore();
    __resetFindingStoreForTests();
    expect((await loadFindings("/newer.pdf", "ID")).map((f) => f.claim)).toEqual(["The cap is 5%"]);
  });

  it("moves marks the same way", async () => {
    const mark = { id: "m1", page: 1, rects: [{ x: 0, y: 0, w: 0.1, h: 0.1 }], text: "t", createdAt: 1, stamp: "s" };
    store.seed("marks.json", { marks: { version: 1, docs: [{ path: "/old.pdf", identity: "ID", marks: [mark] }] } });
    const before = store.files.get("marks.json")!;
    const loaded = await loadMarks("/new.pdf", "ID", "s");
    expect(before).toContain("/old.pdf");
    expect(getMarks("/new.pdf")).toHaveLength(loaded.length);
    await flushMarks();
    if (loaded.length > 0) expect(store.files.get("marks.json")).not.toContain("/old.pdf");
  });
});
