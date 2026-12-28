// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: object) => `${k}${v ? JSON.stringify(v) : ""}`, locale: "en" }) }));

import { MessageContent } from "./MessageContent";
import { CitationContext, type CitationEnv } from "./CitationChip";
import { __resetMarkStoreForTests, addMarks, getMarks, removeMark } from "../lib/mark-store";

const PATH = "/marks.pdf";
const mark = (page: number, origin?: "assistant") => ({ page, rects: [{ x: 1, y: 1, width: 9, height: 9 }], text: `words ${page}`, stamp: "s", ...(origin ? { origin } : {}) });
const view = (output: object, live = false) =>
  render(
    <CitationContext.Provider value={{ path: PATH, totalPages: 9 } as CitationEnv}>
      <MessageContent
        live={live}
        message={{
          id: "a",
          role: "assistant",
          parts: [
            { type: "tool-show", toolCallId: "c", state: "output-available", input: { marks: [{ page: 2, quote: "words 2" }] }, output },
            { type: "text", text: "Marked." },
          ],
          metadata: { startedAt: 1, finishedAt: 2 },
        } as never}
        provenanceInFooter
      />
    </CitationContext.Provider>,
  );

beforeEach(() => __resetMarkStoreForTests());
afterEach(cleanup);

/** 56.0: marks were made while the reader watched the text, and only the "…" menu said so, as "used tools". */
describe("what an answer marked", () => {
  it("is said under it, and Undo takes away exactly those marks", () => {
    addMarks(PATH, [mark(1), mark(4, "assistant")]);
    const ids = addMarks(PATH, [mark(2, "assistant"), mark(3, "assistant")]).map((m) => m.id);
    const { container, getByText } = view({ marked: 2, markIds: ids });
    expect(container.textContent).toContain('agent.activityMark{"page":"2-3"}');
    act(() => void fireEvent.click(getByText("nativeMenu.undo")));
    expect(getMarks(PATH).map((m) => m.page)).toEqual([1, 4]);
    expect(container.textContent).not.toContain("agent.activityMark");
  });

  it("names only what is still there, and goes when it is gone", () => {
    const [a, b] = addMarks(PATH, [mark(2, "assistant"), mark(5, "assistant")]);
    const { container } = view({ marked: 2, markIds: [a!.id, b!.id] });
    act(() => removeMark(PATH, a!.id));
    expect(container.textContent).toContain('{"page":"5"}');
    act(() => removeMark(PATH, b!.id));
    expect(container.textContent).not.toContain("nativeMenu.undo");
  });

  it("offers nothing without marks of its own, or while the run goes on", () => {
    const [m] = addMarks(PATH, [mark(2, "assistant")]);
    expect(view({ marked: 1 }).container.textContent).not.toContain("nativeMenu.undo");
    expect(view({ marked: 1, markIds: [m!.id] }, true).container.textContent).not.toContain("nativeMenu.undo");
  });
});
