// @vitest-environment jsdom
/**
 * Mark, then note. Since v34 Mark itself is silent (selection-popover.test.tsx);
 * the note card opens when the mark is selected — clicked on the page or in the
 * margin, or with N straight after marking. The card is empty and focused, so
 * typing is optional — a note typed there is kept on the mark, and Escape leaves
 * a plain mark, never a deleted one.
 */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mark } from "../../lib/mark-store";

const store = vi.hoisted(() => ({
  marks: [] as Mark[],
  setMarkNote: vi.fn(),
  removeMark: vi.fn(),
}));
vi.mock("../../lib/mark-store", () => ({
  MAX_NOTE_TEXT: 8000,
  getMarks: () => store.marks,
  setMarkNote: store.setMarkNote,
  noteEditDone: () => {},
  removeMark: store.removeMark,
  restoreMark: vi.fn(),
}));
vi.mock("../../lib/finding-store", () => ({ getFindings: () => [], findingsOnPage: () => [], isSuperseded: () => false }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../../lib/finding-anchors", () => ({ placeFinding: async () => ({ status: "absent" }) }));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 612,
    viewportHeight: 792,
    view: [0, 0, 612, 792],
    toPdfPoint: (x: number, y: number) => [x, 792 - y],
    toViewportPoint: (x: number, y: number) => [x, 792 - y],
  }),
}));

const { PageGutter } = await import("./PageGutter");

afterEach(() => {
  cleanup();
  store.setMarkNote.mockReset();
  store.removeMark.mockReset();
});

function openFreshMark(writeNoteOf: string | null = "m1", note = "") {
  // A mark with no note, selected (clicked, or N after Mark) so its card is open.
  store.marks = [{ id: "m1", page: 2, rects: [{ x: 100, y: 100, width: 50, height: 10 }], text: "the passage", note, createdAt: 1, stamp: "s" }];
  const onCloseMark = vi.fn();
  const view = render(
    <PageGutter
      path="/doc.pdf"
      page={2}
      box={{ top: 24, left: "0px", height: 792, width: 24 }}
      revision={1}
      column={false}
      citations={null}
      totalPages={3}
      selectedMarkId="m1"
      writeNoteOf={writeNoteOf}
      onSelectMark={() => {}}
      onCloseMark={onCloseMark}
    />,
  );
  return { view, onCloseMark };
}

describe("a selected mark's note (v32; opened on select since v34)", () => {
  it("opens the new mark's note card empty and focused", async () => {
    openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    expect(input).not.toBeNull();
    expect(input.value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("keeps a note typed there on the mark", () => {
    openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    fireEvent.change(input, { target: { value: "check against table 3" } });
    fireEvent.blur(input);
    expect(store.setMarkNote).toHaveBeenLastCalledWith("/doc.pdf", "m1", "check against table 3");
  });

  it("says so in place when a paste does not fit, and only then (60.0)", () => {
    openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    expect(input.maxLength).toBe(8_000);
    fireEvent.change(input, { target: { value: "y".repeat(7_000) } });
    expect(document.querySelector("[role=status]")).toBeNull();
    // What the browser leaves of a longer one.
    fireEvent.change(input, { target: { value: "y".repeat(8_000) } });
    expect(document.querySelector("[role=status]")?.textContent).toBe("marks.noteFull");
  });

  it("Escape leaves a plain mark: the card closes, nothing is deleted", () => {
    const { onCloseMark } = openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCloseMark).toHaveBeenCalled();
    expect(store.removeMark).not.toHaveBeenCalled();
    expect(store.setMarkNote).toHaveBeenLastCalledWith("/doc.pdf", "m1", "");
  });
});

describe("a note is saved while it is typed (56.0)", () => {
  const type = (value: string) => {
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    fireEvent.change(input, { target: { value } });
    return input;
  };
  afterEach(() => vi.useRealTimers());

  it("a second after the typing stops, once", () => {
    vi.useFakeTimers();
    openFreshMark();
    type("my");
    vi.advanceTimersByTime(900);
    type("my thought");
    vi.advanceTimersByTime(900);
    expect(store.setMarkNote).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(store.setMarkNote.mock.calls).toEqual([["/doc.pdf", "m1", "my thought"]]);
  });

  it("three seconds after the first word at the latest, typed without a pause (58.0)", () => {
    vi.useFakeTimers();
    openFreshMark();
    for (let i = 1; i <= 14; i += 1) {
      type("a".repeat(i));
      vi.advanceTimersByTime(500);
    }
    expect(store.setMarkNote.mock.calls.map((c) => (c[2] as string).length)).toEqual([6, 12]);
  });

  it("not in the middle of a word being composed, however long, and at once after it (58.0)", () => {
    vi.useFakeTimers();
    openFreshMark();
    const input = type("typed ");
    fireEvent.compositionStart(input);
    type("typed zhong");
    vi.advanceTimersByTime(8_000);
    expect(store.setMarkNote).not.toHaveBeenCalled();
    type("typed 中");
    fireEvent.compositionEnd(input);
    vi.advanceTimersByTime(1);
    expect(store.setMarkNote.mock.calls).toEqual([["/doc.pdf", "m1", "typed 中"]]);
  });

  it("not in the middle of a word being composed", () => {
    vi.useFakeTimers();
    openFreshMark();
    const input = type("");
    fireEvent.compositionStart(input);
    type("zhong");
    vi.advanceTimersByTime(5_000);
    expect(store.setMarkNote).not.toHaveBeenCalled();
    type("中");
    fireEvent.compositionEnd(input);
    vi.advanceTimersByTime(1_100);
    expect(store.setMarkNote.mock.calls).toEqual([["/doc.pdf", "m1", "中"]]);
  });

  it("before the app goes away, and not once the card is closed", async () => {
    const { takeTyped } = await import("../../lib/exit-flush");
    const { view } = openFreshMark();
    type("my important thought");
    void takeTyped();
    expect(store.setMarkNote.mock.calls).toEqual([["/doc.pdf", "m1", "my important thought"]]);
    view.unmount();
    store.setMarkNote.mockReset();
    void takeTyped();
    expect(store.setMarkNote).not.toHaveBeenCalled();
  });

  it("on its own mark when another is opened", () => {
    const { view } = openFreshMark();
    type("about the first");
    store.marks = [...store.marks, { ...store.marks[0]!, id: "m2", note: "second" }];
    view.rerender(
      <PageGutter path="/doc.pdf" page={2} box={{ top: 24, left: "0px", height: 792, width: 24 }} revision={2} column={false} citations={null} totalPages={3} selectedMarkId="m2" onSelectMark={() => {}} onCloseMark={() => {}} />,
    );
    expect(store.setMarkNote.mock.calls).toEqual([["/doc.pdf", "m1", "about the first"]]);
    expect(document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!.value).toBe("second");
  });

  it("is as tall as the note in it, as it is opened and as it is typed (59.0)", () => {
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return 20 * ((this as HTMLTextAreaElement).value ?? "").split("\n").length;
    });
    openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    expect(input.style.height).toBe("20px");
    fireEvent.change(input, { target: { value: "one\ntwo\nthree\nfour\nfive" } });
    expect(input.style.height).toBe("100px");
    fireEvent.change(input, { target: { value: "one" } });
    expect(input.style.height).toBe("20px");
    tall.mockRestore();
  });
});

describe("a mark picked (60.0)", () => {
  const bar = () => document.querySelector<HTMLElement>(".mark-bar")!;

  it("has its actions in one row, and its note's box once it is wanted", async () => {
    openFreshMark(null);
    expect(document.querySelector(".gutter-mark-input")).toBeNull();
    fireEvent.click([...bar().querySelectorAll("button")].find((b) => b.textContent === "marks.note")!);
    const input = document.querySelector(".gutter-mark-input");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("goes with Delete or Backspace, and opens its note with N, wherever in the row the keys are", () => {
    for (const key of ["Delete", "Backspace"]) {
      store.removeMark.mockReset();
      const { onCloseMark, view } = openFreshMark(null);
      fireEvent.keyDown(bar().querySelector("button")!, { key });
      expect(store.removeMark).toHaveBeenCalledWith("/doc.pdf", "m1");
      expect(onCloseMark).toHaveBeenCalled();
      view.unmount();
    }
    openFreshMark(null);
    fireEvent.keyDown(bar().querySelector("button")!, { key: "n" });
    expect(document.querySelector(".gutter-mark-input")).not.toBeNull();
  });

  it("has the keys in its row when it has a note, so that Delete is the mark's", async () => {
    openFreshMark(null, "mine");
    expect(document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!.value).toBe("mine");
    await waitFor(() => expect(bar().contains(document.activeElement)).toBe(true));
  });

  it("keeps Delete for the note's words in its box", () => {
    openFreshMark();
    fireEvent.keyDown(document.querySelector(".gutter-mark-input")!, { key: "Backspace" });
    expect(store.removeMark).not.toHaveBeenCalled();
  });

  it("walks its row with Tab, which closed it, and the page does not take its clicks", () => {
    const { onCloseMark } = openFreshMark(null);
    fireEvent.keyDown(bar().querySelector("button")!, { key: "Tab" });
    expect(onCloseMark).not.toHaveBeenCalled();
  });
});
