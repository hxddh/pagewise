import { beforeEach, describe, expect, it } from "vitest";
import { __resetFindingStoreForTests, activeFindings, addFinding, duplicateFinding, getFindings, setFindingStruck } from "./finding-store";
import { __resetMarkStoreForTests, addMark, getMarks, removeMark, restoreMark, setMarkNote } from "./mark-store";
import { useMemoryStoreBackend } from "./store-testkit";
import { marksSection } from "./export-document";

const store = useMemoryStoreBackend();
const PATH = "/docs/a.pdf";
beforeEach(() => { store.reset(); __resetFindingStoreForTests(); __resetMarkStoreForTests(); });

describe("struck finding re-noted by the assistant", () => {
  it("stays struck (the reader's ruling holds)", () => {
    const f = addFinding(PATH, { pages: [2], claim: "Revenue rose 12%.", evidence: "rose 12%", stamp: "s" })!;
    setFindingStruck(PATH, f.id, true);
    // note_finding's path: the duplicate guard, then addFinding with no author.
    expect(duplicateFinding(PATH, { pages: [2], claim: "Revenue rose 12%.", evidence: "rose 12%" })).toBeNull();
    addFinding(PATH, { pages: [2], claim: "Revenue rose 12%.", evidence: "rose 12%", stamp: "s" });
    expect(getFindings(PATH).find((x) => x.id === f.id)?.struck).toBe(true);
    expect(activeFindings(PATH)).toHaveLength(0);
  });
});

describe("Undo on the 'Mark deleted' toast", () => {
  it("restores the deleted mark, not some later change", () => {
    const a = addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "alpha", stamp: "s" })!;
    const b = addMark(PATH, { page: 2, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "beta", stamp: "s" })!;
    removeMark(PATH, a.id); // the toast offers Undo
    setMarkNote(PATH, b.id, "my note on beta"); // the reader keeps working while it shows
    restoreMark(PATH, a); // the toast's Undo
    expect(getMarks(PATH).map((m) => m.id)).toContain(a.id);
    expect(getMarks(PATH).find((m) => m.id === b.id)?.note).toBe("my note on beta");
  });
});

describe("report export of a multi-paragraph note", () => {
  it("keeps the second paragraph inside the mark's list item", () => {
    addMark(PATH, { page: 3, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "gamma", note: "First point.\n\n# Second point", stamp: "s" });
    const md = marksSection(PATH).join("\n");
    expect(md).not.toMatch(/^# Second point/m);
  });
});

describe("struck finding kept again by the reader", () => {
  it("is revived (the reader lifts their own ruling)", () => {
    const f = addFinding(PATH, { pages: [2], claim: "Revenue rose 12%.", evidence: "rose 12%", stamp: "s" })!;
    setFindingStruck(PATH, f.id, true);
    expect(addFinding(PATH, { pages: [2], claim: "Revenue rose 12%.", evidence: "rose 12%", stamp: "s", author: "reader" })?.id).toBe(f.id);
    expect(activeFindings(PATH)).toHaveLength(1);
  });
});
