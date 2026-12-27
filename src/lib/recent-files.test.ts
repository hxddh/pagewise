import { beforeEach, describe, expect, it } from "vitest";

import { storeKey, useMemoryStoreBackend } from "./store-testkit";

import { addRecentFile, getRecentFiles, openableRecentFiles, reconcileRecentFiles, updateRecentProgress } from "./recent-files";

/** The store's disk, in memory, and the list it keeps under `files`. */
const store = useMemoryStoreBackend();
const disk = storeKey(store, "recent.json", "files");

beforeEach(() => {
  store.reset();
});

/**
 * The library row that says where you were.
 *
 * Until 12.0 a recent entry was a path, a name and a time, and every document
 * reopened at page 1. These hold the four fields that make "pick up where I
 * left off" possible, and the two rules that keep them honest: a reopen keeps
 * the progress of the last visit, and a corrupt field costs the field only.
 */
describe("recent files remember progress", () => {
  it("keeps progress across a reopen", async () => {
    await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    await updateRecentProgress("/a.pdf", { lastPage: 37, totalPages: 120, findingCount: 6, openCount: 2 });
    const [again] = await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    expect(again?.lastPage).toBe(37);
    expect(again?.totalPages).toBe(120);
    expect(again?.findingCount).toBe(6);
    expect(again?.openCount).toBe(2);
  });

  it("does not add a document it has not seen", async () => {
    await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    const files = await updateRecentProgress("/b.pdf", { lastPage: 3 });
    expect(files.map((f) => f.path)).toEqual(["/a.pdf"]);
  });

  it("keeps a document whose grant could not be read yet, and drops one refused (54.0)", async () => {
    await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    await addRecentFile({ path: "/b.pdf", name: "b.pdf", kind: "pdf" });
    const kept = await reconcileRecentFiles(new Map([["/a.pdf", "unknown"], ["/b.pdf", "denied"]]));
    expect(kept.map((f) => f.path)).toEqual(["/a.pdf"]);
  });

  it("drops a corrupt progress field without dropping the row", async () => {
    disk.seed([
      { path: "/a.pdf", name: "a.pdf", kind: "pdf", openedAt: 1, lastPage: -4, lastTop: "half", findingCount: "six", totalPages: 9 },
    ]);
    const [file] = await getRecentFiles();
    expect(file?.path).toBe("/a.pdf");
    expect(file?.lastPage).toBeUndefined();
    expect(file?.lastTop).toBeUndefined();
    expect(file?.findingCount).toBeUndefined();
    expect(file?.totalPages).toBe(9);
  });

  it("keeps the place on the page with its page, and reads a list written before it (54.0)", async () => {
    await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    const [old] = await updateRecentProgress("/a.pdf", { lastPage: 5 });
    expect(old?.lastTop).toBeUndefined();
    await updateRecentProgress("/a.pdf", { lastPage: 5, lastTop: 0.4321 });
    expect((await updateRecentProgress("/a.pdf", { lastPage: 5, findingCount: 1 }))[0]?.lastTop).toBe(0.4321);
    expect((await getRecentFiles())[0]?.lastTop).toBe(0.4321);
    expect((await updateRecentProgress("/a.pdf", { lastPage: 6 }))[0]?.lastTop).toBeUndefined();
    // How it opens next (55.0): a conversation begun on the same page is a change too.
    await updateRecentProgress("/a.pdf", { lastPage: 6, opens: { zoom: 0.75, talked: false } });
    await updateRecentProgress("/a.pdf", { lastPage: 6, opens: { zoom: 0.75, talked: true } });
    expect((await getRecentFiles())[0]?.opens).toEqual({ zoom: 0.75, talked: true });
  });

  it("writes nothing when the progress did not change", async () => {
    await addRecentFile({ path: "/a.pdf", name: "a.pdf", kind: "pdf" });
    await updateRecentProgress("/a.pdf", { lastPage: 5 });
    const before = store.writes.length;
    await updateRecentProgress("/a.pdf", { lastPage: 5 });
    expect(store.writes.length).toBe(before);
  });
});

describe("the library keeps what opened (24.0)", () => {
  it("keeps a document opened by its content, whatever its name says", () => {
    const at = { openedAt: 1 };
    const files = [
      { path: "/docs/report", name: "report", kind: "pdf" as const, ...at },
      { path: "/docs/report.docx", name: "report.docx", kind: "pdf" as const, ...at },
      { path: "/docs/scan.png", name: "scan.png", kind: "image" as const, ...at },
    ];
    expect(openableRecentFiles(files).map((f) => f.name)).toEqual(["report", "report.docx", "scan.png"]);
  });
});
