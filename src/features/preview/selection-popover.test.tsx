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
// The page's right-click menu is the system's (47.0): what it was asked to show.
const popup = vi.hoisted(() => ({ items: [] as Array<{ id: string; label: string; accelerator?: string; run: () => void }>, native: true }));
vi.mock("../../lib/native-popup-menu", () => ({
  popupMenu: async (items: typeof popup.items) => {
    popup.items = items;
    return popup.native;
  },
}));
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
const marks = vi.hoisted(() => ({ add: vi.fn(), made: [] as Array<{ id: string }> }));
vi.mock("../../lib/mark-store", async (orig) => ({
  ...(await orig<typeof import("../../lib/mark-store")>()),
  addMark: marks.add,
  getMarks: () => marks.made,
}));

import { PreviewPane } from "./PreviewPane";
import type { LoadedDocument } from "../../lib/types";

const PDF: LoadedDocument = { path: "/a.pdf", name: "a.pdf", kind: "pdf", pages: [{ page: 1, text: "Revenue fell" }], totalPages: 3, stamp: "s1" };
const IMAGE: LoadedDocument = { path: "/scan.png", name: "scan.png", kind: "image", pages: [{ page: 1, text: "Revenue fell", source: "ocr" }], totalPages: 1, stamp: "s1" };
const box = { left: 0, top: 0, width: 200, height: 200 };

beforeEach(() => {
  selection.current = { text: "Revenue fell", x: 50, y: 40, rect: box, rects: [box], page: 1, pageBox: box };
  marks.add.mockReset();
  marks.made = [];
  marks.add.mockImplementation((_path: string, input: { page: number }) => {
    const mark = { id: "m1", ...input, note: "" };
    marks.made.push(mark);
    return mark;
  });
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
    // As this platform writes it: ⇧ is a Mac's sign (56.0).
    expect(bar.title).toBe("commands.copyCitation · Ctrl+Shift+C");
    expect(bar.getAttribute("aria-keyshortcuts")).toContain("Shift+C");
  });

  it("Mark on a PDF page only marks — no card takes the focus — and N then opens its note (v34)", async () => {
    const { view, onSelectMark } = mount(PDF);
    fireEvent.click(view.getByText("marks.markSelection"));
    await waitFor(() => expect(marks.add).toHaveBeenCalledTimes(1));
    expect(marks.add.mock.calls[0]![1]).toMatchObject({ page: 1, text: "Revenue fell" });
    await new Promise((r) => setTimeout(r, 0));
    expect(onSelectMark).not.toHaveBeenCalled();
    // Marking let the selection go: with one, N would keep that (58.0).
    selection.current = null;
    view.rerender(<PreviewPane doc={PDF} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} onSelectMark={onSelectMark} />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n" }));
    });
    expect(onSelectMark).toHaveBeenCalledWith("m1");
    // Once: a second N is just a key.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n" }));
    });
    expect(onSelectMark).toHaveBeenCalledTimes(1);
  });

  it("N on words just selected keeps them and opens the note (58.0)", async () => {
    const { onSelectMark } = mount(PDF);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "n" })));
    await waitFor(() => expect(onSelectMark).toHaveBeenCalledWith("m1"));
    expect(marks.add).toHaveBeenCalledTimes(1);
  });

  it("Mark keeps the whole of a word the drag began inside (56.0)", async () => {
    const words = document.body.appendChild(document.createElement("p"));
    words.textContent = "Revenue fell";
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
    selection.current = { ...selection.current, text: "venue fell" };
    window.getSelection()!.setBaseAndExtent(words.firstChild!, 2, words.firstChild!, 12);
    const { view } = mount(PDF);
    fireEvent.click(view.getByText("marks.markSelection"));
    await waitFor(() => expect(marks.add).toHaveBeenCalledTimes(1));
    words.remove();
    expect(marks.add.mock.calls[0]![1]).toMatchObject({ page: 1, text: "Revenue fell" });
  });

  it("N goes back to a mark scrolled away from before it opens the note (55.0)", async () => {
    const calls: unknown[] = [];
    const pane = (page: number) => (
      <PreviewPane doc={PDF} page={page} onPageChange={(p) => calls.push(p)} onAskAboutSelection={() => {}} onSelectMark={(id) => calls.push(id)} />
    );
    const view = render(pane(1));
    fireEvent.click(view.getByText("marks.markSelection"));
    await waitFor(() => expect(marks.add).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    selection.current = null;
    view.rerender(pane(3));
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "n" })));
    expect(calls).toEqual([1, "m1"]);
  });

  it("says where the note went, on the Mark button", () => {
    const { view } = mount(PDF);
    const mark = view.getByText("marks.markSelection");
    expect(mark.getAttribute("title")).toBe("marks.markHint");
    expect(mark.getAttribute("aria-keyshortcuts")).toBe("N");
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

describe("the page's right-click menu (v34; the system's since 47.0)", () => {
  const items = () => popup.items.map((i) => i.label);
  beforeEach(() => {
    popup.items = [];
    popup.native = true;
  });

  it("shows the webview's menu when the system's cannot be shown (47.1.0, review §3.1-4)", async () => {
    popup.native = false;
    selection.current = null;
    const { view } = mount(PDF);
    fireEvent.contextMenu(view.container.querySelector(".preview-canvas-wrap")!, { clientX: 40, clientY: 40 });
    const rows = await waitFor(() => {
      const found = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    expect(rows.map((r) => r.textContent?.replace(/(Ctrl\+|⌘).*$/, ""))).toEqual(["marks.regionMode", "preview.fitWidth", "commands.searchDoc"]);
    fireEvent.click(rows[0]!);
    await waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0));
  });

  it("offers the selection's actions on selected words, with their keys", async () => {
    const { view } = mount(PDF);
    fireEvent.contextMenu(view.container.querySelector(".preview-canvas-wrap")!, { clientX: 40, clientY: 40 });
    await waitFor(() => expect(items().length).toBeGreaterThan(0));
    expect(items()).toEqual(["preview.askAboutSelection", "marks.markSelection", "agent.copy", "commands.copyCitation"]);
    expect(popup.items.map((i) => i.accelerator)).toEqual([undefined, undefined, "CmdOrCtrl+C", "CmdOrCtrl+Shift+C"]);
  });

  it("offers the page's own on the page", async () => {
    selection.current = null;
    const { view } = mount(PDF);
    fireEvent.contextMenu(view.container.querySelector(".preview-canvas-wrap")!, { clientX: 40, clientY: 40 });
    await waitFor(() => expect(items().length).toBeGreaterThan(0));
    expect(items()).toEqual(["marks.regionMode", "preview.fitWidth", "commands.searchDoc"]);
  });

  it("Mark from the menu marks the selection taken when it opened", async () => {
    const { view } = mount(PDF);
    fireEvent.contextMenu(view.container.querySelector(".preview-canvas-wrap")!, { clientX: 40, clientY: 40 });
    await waitFor(() => expect(items().length).toBeGreaterThan(0));
    popup.items.find((i) => i.id === "mark")!.run();
    await waitFor(() => expect(marks.add).toHaveBeenCalledTimes(1));
  });
});
