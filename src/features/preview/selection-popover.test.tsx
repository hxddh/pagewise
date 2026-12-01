// @vitest-environment jsdom
/**
 * The selection popover (v32): two actions, Ask and Mark. Note folded into Mark —
 * on a PDF page Mark opens the new mark's note card, empty, so writing a note is
 * optional — and Cite left the popover for its key, ⇧⌘C / Ctrl+Shift+C.
 */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}` }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k), locale: "en" }),
}));
const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: toast.show }) }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));
vi.mock("../../components/PreviewToolbar", () => ({ PreviewToolbar: () => null }));
vi.mock("../../components/DocumentSearch", () => ({ DocumentSearch: () => null }));
vi.mock("./PageScroller", () => ({ PageScroller: () => null }));
vi.mock("../../lib/finding-anchors", () => ({
  pageRuns: async () => ({ items: [], reason: "ok", source: "ocr" }),
  placeFinding: async () => ({ status: "absent" }),
}));
vi.mock("./ReadingLine", () => ({ ReadingLine: () => null }));
vi.mock("./RegionSelectLayer", () => ({ RegionSelectLayer: () => null }));
vi.mock("./region-snapshot", () => ({ readRegion: async () => "", regionSnapshot: () => "" }));
const selection = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("./useAskSelection", () => ({ useAskSelection: () => [selection.current, () => {}] }));
vi.mock("../../document/index-queue", () => ({ indexPageInBackground: vi.fn(), OCR_TRUSTED_CONFIDENCE: 60 }));
vi.mock("../../lib/ocr/ocr-service", () => ({ cachedOcrPage: () => undefined, ocrEnabled: () => true, getCachedOcrWords: () => [] }));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({ viewportWidth: 200, viewportHeight: 200, toPdfPoint: (x: number, y: number) => [x, 200 - y], toViewportPoint: (x: number, y: number) => [x, 200 - y], view: [0, 0, 200, 200] }),
  extractRegion: vi.fn(),
  clearPageBitmapCache: () => {},
  imageSrc: (path: string, stamp: string) => `asset://${path}?v=${stamp}`,
}));
vi.mock("./selection-quote", async (orig) => ({
  ...(await orig<typeof import("./selection-quote")>()),
  selectionQuote: async () => "Revenue fell",
}));
const marks = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("../../lib/mark-store", async (orig) => ({
  ...(await orig<typeof import("../../lib/mark-store")>()),
  addMark: marks.add,
}));

import { PreviewPane } from "./PreviewPane";
import type { LoadedDocument } from "../../lib/types";

const PDF: LoadedDocument = { path: "/a.pdf", name: "a.pdf", kind: "pdf", pages: [{ page: 1, text: "Revenue fell" }], totalPages: 3, stamp: "s1" };
const IMAGE: LoadedDocument = { path: "/scan.png", name: "scan.png", kind: "image", pages: [{ page: 1, text: "Revenue fell", source: "ocr" }], totalPages: 1, stamp: "s1" };
const box = { left: 0, top: 0, width: 200, height: 200 };

beforeEach(() => {
  selection.current = { text: "Revenue fell", x: 50, y: 40, rect: box, rects: [box], page: 1, pageBox: box };
  marks.add.mockReset();
  marks.add.mockImplementation((_path: string, input: { page: number }) => ({ id: "m1", ...input, note: "" }));
  toast.show.mockReset();
});
afterEach(() => {
  cleanup();
  selection.current = null;
});

function mount(doc: LoadedDocument, onSelectMark = vi.fn()) {
  const view = render(<PreviewPane doc={doc} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} onSelectMark={onSelectMark} />);
  return { view, onSelectMark };
}

const labels = (root: HTMLElement) =>
  [...root.querySelectorAll(".selection-actions button")].map((b) => b.textContent);

describe("the selection popover: Ask and Mark (v32)", () => {
  it("offers exactly Ask and Mark on a PDF page", () => {
    const { view } = mount(PDF);
    expect(labels(view.container)).toEqual(["preview.askAboutSelection", "marks.markSelection"]);
  });

  it("offers exactly Ask and Mark on an image's OCR words", () => {
    const { view } = mount(IMAGE);
    expect(labels(view.container)).toEqual(["preview.askAboutSelection", "marks.markSelection"]);
  });

  it("names the citation key where the buttons are, without a button for it", () => {
    const { view } = mount(PDF);
    const bar = view.container.querySelector<HTMLElement>(".selection-actions")!;
    expect(bar.title).toContain("commands.copyCitation");
    expect(bar.title).toMatch(/⇧C$/);
    expect(bar.getAttribute("aria-keyshortcuts")).toContain("Shift+C");
  });

  it("Mark on a PDF page marks, then opens the new mark's note card (Note folded into Mark)", async () => {
    const { view, onSelectMark } = mount(PDF);
    fireEvent.click(view.getByText("marks.markSelection"));
    await waitFor(() => expect(onSelectMark).toHaveBeenCalledWith("m1"));
    expect(marks.add).toHaveBeenCalledTimes(1);
    expect(marks.add.mock.calls[0]![1]).toMatchObject({ page: 1, text: "Revenue fell" });
  });

  it("Mark on an image only marks: an image has no page gutter to write the note in", async () => {
    const { view, onSelectMark } = mount(IMAGE);
    fireEvent.click(view.getByText("marks.markSelection"));
    await waitFor(() => expect(marks.add).toHaveBeenCalledTimes(1));
    expect(onSelectMark).not.toHaveBeenCalled();
  });
});

describe("Cite lives on its key (v32)", () => {
  it("⇧⌘C / Ctrl+Shift+C copies the selection with its page citation", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount(PDF);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "C", ctrlKey: true, shiftKey: true }));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toBe('“Revenue fell” (a, preview.pageHit:{"page":1})');
    expect(toast.show).toHaveBeenCalledWith("toast.citationCopied", "default");
  });
});
