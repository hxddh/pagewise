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
  MAX_NOTE_TEXT: 2000,
  getMarks: () => store.marks,
  setMarkNote: store.setMarkNote,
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

function openFreshMark() {
  // A mark with no note, selected (clicked, or N after Mark) so its card is open.
  store.marks = [{ id: "m1", page: 2, rects: [{ x: 100, y: 100, width: 50, height: 10 }], text: "the passage", note: "", createdAt: 1, stamp: "s" }];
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

  it("Escape leaves a plain mark: the card closes, nothing is deleted", () => {
    const { onCloseMark } = openFreshMark();
    const input = document.querySelector<HTMLTextAreaElement>(".gutter-mark-input")!;
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCloseMark).toHaveBeenCalled();
    expect(store.removeMark).not.toHaveBeenCalled();
    expect(store.setMarkNote).toHaveBeenLastCalledWith("/doc.pdf", "m1", "");
  });
});
