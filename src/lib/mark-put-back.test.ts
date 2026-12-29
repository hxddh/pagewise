/** Marks put back by hand, and Undo of a note (57.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as M from "./mark-store";
import { useMemoryStoreBackend } from "./store-testkit";

const store = useMemoryStoreBackend();
const P = "/a.pdf";
const RECT = { x: 1, y: 2, width: 30, height: 40 };
beforeEach(() => {
  store.reset();
  M.__resetMarkStoreForTests();
  vi.useRealTimers();
});

describe("a mark put back", () => {
  it("over a page break keeps its colour, and whose it is, on both pages", () => {
    const m = M.addMark(P, { page: 1, rects: [RECT], text: "old", note: "why", color: "green", origin: "assistant", stamp: "s1" })!;
    expect(M.putMarkBack(P, m.id, [{ page: 3, rects: [RECT], text: "a", stamp: "s2" }, { page: 4, rects: [RECT], text: "b", stamp: "s2" }])).toBe(true);
    expect(M.getMarks(P)).toMatchObject([
      { id: m.id, page: 3, color: "green", origin: "assistant", note: "why" },
      { page: 4, color: "green", origin: "assistant", note: "" },
    ]);
  });

  it("with a box is a box, where it was one before and where it was words", () => {
    const box = M.addMark(P, { page: 1, rects: [RECT], text: "", note: "see this", kind: "region", stamp: "s1" })!;
    const words = M.addMark(P, { page: 1, rects: [RECT], text: "w", stamp: "s1" })!;
    for (const m of [box, words]) M.putMarkBack(P, m.id, [{ page: 2, rects: [{ ...RECT, x: 9 }], text: "", kind: "region", stamp: "s2" }]);
    const now = (id: string) => M.getMarks(P).find((m) => m.id === id);
    expect(now(box.id)).toMatchObject({ page: 2, kind: "region", note: "see this", stamp: "s2", rects: [{ x: 9 }] });
    expect(now(words.id)).toMatchObject({ page: 2, kind: "region", stamp: "s2" });
  });
});

describe("Undo of a note", () => {
  const typed = (id: string, ...saves: string[]) => {
    for (const s of saves) {
      M.setMarkNote(P, id, s);
      vi.advanceTimersByTime(4_000); // the pause that saves it, and more
    }
  };
  it("takes back all that was typed in one go, not the words since the last save", () => {
    vi.useFakeTimers();
    const m = M.addMark(P, { page: 1, rects: [RECT], text: "t", note: "before", stamp: "s" })!;
    typed(m.id, "before one", "before one two", "before one two three");
    M.undoMarkChange(P);
    expect(M.getMarks(P)[0]!.note).toBe("before");
    M.redoMarkChange(P);
    expect(M.getMarks(P)[0]!.note).toBe("before one two three");
  });

  it("does not push the marks made before out of the history", () => {
    vi.useFakeTimers();
    const m = M.addMark(P, { page: 1, rects: [RECT], text: "t", stamp: "s" })!;
    typed(m.id, ...Array.from({ length: 60 }, (_, i) => "x".repeat(i + 1)));
    M.undoMarkChange(P);
    M.undoMarkChange(P);
    expect(M.getMarks(P)).toHaveLength(0);
  });

  it("is a step of its own for each time the note is opened, and after anything else", () => {
    const m = M.addMark(P, { page: 1, rects: [RECT], text: "t", stamp: "s" })!;
    M.setMarkNote(P, m.id, "one");
    M.noteEditDone(P);
    M.setMarkNote(P, m.id, "one two");
    M.setMarkColor(P, m.id, "red");
    M.setMarkNote(P, m.id, "one two three");
    const back = () => (M.undoMarkChange(P), M.getMarks(P)[0]!);
    expect(back()).toMatchObject({ note: "one two", color: "red" });
    expect(back().color).toBeUndefined();
    expect(back().note).toBe("one");
    expect(back().note).toBe("");
  });
});
