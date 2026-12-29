import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";

vi.mock("./file-identity", () => ({ stillThere: async () => false, fileIdentity: async () => "" }));

const { __resetFindingStoreForTests, addFinding, flushFindings, forgetFindings, getFindings, loadFindings } = await import("./finding-store");
const { __resetMarkStoreForTests, addMark, flushMarks, forgetMarks, getMarks, loadMarks, removeMark, setMarkNote } = await import("./mark-store");

/**
 * A file renamed while it is open, and opened under its new name before the last edit is written (58.0). The
 * record moved as the file had it, and the old name's, with the edit in it, was emptied: the edit was gone.
 */
const store = useMemoryStoreBackend();
const mark = (text: string) => ({ page: 1, rects: [{ x: 0, y: 0, width: 10, height: 10 }], text, stamp: "s" });
const finding = (claim: string) => ({ pages: [1], claim, evidence: "e", stamp: "s", author: "reader" as const });
const texts = (path: string) => getMarks(path).map((m) => m.text).sort();
const claims = (path: string) => getFindings(path).map((f) => f.claim).sort();
/** After a restart, from the disk alone. */
const again = async (path: string) => {
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  await loadMarks(path, "ID", "s");
  await loadFindings(path, "ID", "s");
};
/** The document at `path` is closed, as `document-scope.ts` closes one. */
const close = (path: string) => {
  forgetMarks(path);
  forgetFindings(path);
};

beforeEach(async () => {
  store.reset();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  await loadMarks("/a.pdf", "ID", "s");
  await loadFindings("/a.pdf", "ID", "s");
  addMark("/a.pdf", mark("first"));
  await addFinding("/a.pdf", finding("one"));
  await flushMarks();
  await flushFindings();
});
afterEach(() => vi.useRealTimers());

describe("a file renamed while it is open, then opened under its new name", () => {
  it.each(["before", "after"])("keeps a mark, a conclusion and a note not written yet, the old one closed %s the new is read", async (when) => {
    const [first] = getMarks("/a.pdf");
    addMark("/a.pdf", mark("second"));
    setMarkNote("/a.pdf", first!.id, "typed last");
    await addFinding("/a.pdf", finding("two"));
    if (when === "before") close("/a.pdf");
    await Promise.all([loadMarks("/b.pdf", "ID", "s"), loadFindings("/b.pdf", "ID", "s")]);
    if (when === "after") close("/a.pdf");
    const whole = () => {
      expect(texts("/b.pdf")).toEqual(["first", "second"]);
      expect(getMarks("/b.pdf").find((m) => m.text === "first")!.note).toBe("typed last");
      expect(claims("/b.pdf")).toEqual(["one", "two"]);
    };
    whole();
    await flushMarks();
    await flushFindings();
    await again("/b.pdf");
    whole();
    // And nothing is left under the old name.
    await loadMarks("/a.pdf", "OTHER", "s2");
    expect(getMarks("/a.pdf")).toEqual([]);
  });

  it("finds what was made before anything of the document was written", async () => {
    store.reset();
    __resetMarkStoreForTests();
    await loadMarks("/a.pdf", "ID", "s");
    addMark("/a.pdf", mark("only"));
    expect((await loadMarks("/b.pdf", "ID", "s")).map((m) => m.text)).toEqual(["only"]);
  });

  it("takes what is added under the old name while the new one opens", async () => {
    await loadMarks("/b.pdf", "ID", "s");
    await loadFindings("/b.pdf", "ID", "s");
    // Its page is still on screen, and so are its marks.
    expect(texts("/a.pdf")).toEqual(["first"]);
    setMarkNote("/a.pdf", getMarks("/a.pdf")[0]!.id, "typed while it opened");
    addMark("/a.pdf", mark("late"));
    await addFinding("/a.pdf", finding("late"));
    close("/a.pdf");
    expect(texts("/b.pdf")).toEqual(["first", "late"]);
    expect(getMarks("/b.pdf").find((m) => m.text === "first")!.note).toBe("typed while it opened");
    await flushMarks();
    await flushFindings();
    await again("/b.pdf");
    expect(texts("/b.pdf")).toEqual(["first", "late"]);
    expect(claims("/b.pdf")).toEqual(["late", "one"]);
  });

  it("takes what is removed under the old name while the new one opens", async () => {
    addMark("/a.pdf", mark("second"));
    await loadMarks("/b.pdf", "ID", "s");
    removeMark("/a.pdf", getMarks("/a.pdf").find((m) => m.text === "first")!.id);
    close("/a.pdf");
    expect(texts("/b.pdf")).toEqual(["second"]);
    await flushMarks();
    await again("/b.pdf");
    expect(texts("/b.pdf")).toEqual(["second"]);
  });

  it("keeps one that was written, and the old name forgotten, between the finding and the holding", async () => {
    addMark("/a.pdf", mark("second"));
    const opening = loadMarks("/b.pdf", "ID", "s");
    close("/a.pdf");
    await Promise.all([opening, flushMarks()]);
    await flushMarks();
    await again("/b.pdf");
    expect(texts("/b.pdf")).toEqual(["first", "second"]);
  });

  it("does not bring back what was removed", async () => {
    addMark("/a.pdf", mark("second"));
    removeMark("/a.pdf", getMarks("/a.pdf").find((m) => m.text === "first")!.id);
    await loadMarks("/b.pdf", "ID", "s");
    expect(texts("/b.pdf")).toEqual(["second"]);
  });
});
