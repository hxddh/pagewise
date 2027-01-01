// @vitest-environment jsdom
/**
 * A mark whose words were not found in this version, put back by hand (56.0): its card open, the reader selects the
 * words it is about and presses Keep.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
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
const region = vi.hoisted(() => ({ draw: null as null | ((rect: DOMRect, box: DOMRect) => void) }));
vi.mock("./RegionSelectLayer", () => ({
  RegionSelectLayer: (props: { onRegion: (rect: DOMRect, box: DOMRect) => void }) => {
    region.draw = props.onRegion;
    return null;
  },
}));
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
import { PreviewPane } from "./PreviewPane";
import { addMark, __resetMarkStoreForTests, getMarks, setMarkNote, undoMarkChange } from "../../lib/mark-store";
import { useMemoryStoreBackend } from "../../lib/store-testkit";
import type { LoadedDocument } from "../../lib/types";

const PDF: LoadedDocument = { path: "/a.pdf", name: "a.pdf", kind: "pdf", pages: [{ page: 1, text: "Revenue fell" }], totalPages: 3, stamp: "s2" };
const box = { left: 0, top: 0, width: 200, height: 200 };
const store = useMemoryStoreBackend();

beforeEach(() => {
  store.reset();
  __resetMarkStoreForTests();
  selection.current = null;
});
afterEach(cleanup);

/** The pane with a page's text to press on; `open`: the mark whose card is open. */
function mount(doc: LoadedDocument = PDF) {
  const layer = document.body.appendChild(document.createElement("div"));
  layer.className = "pdf-text-layer";
  const picked = vi.fn();
  const pane = (open: string | null) => (
    <PreviewPane doc={doc} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} selectedMarkId={open} onSelectMark={picked} />
  );
  const view = render(pane(null));
  const press = (at: Element, init: PointerEventInit = {}) => act(() => void fireEvent.pointerDown(at, { button: 0, ...init }));
  return {
    view,
    picked,
    press,
    layer,
    show: (open: string | null) => view.rerender(pane(open)),
    /** The words are selected, by the press before. */
    select: () => {
      selection.current = { text: "Revenue declined", x: 50, y: 40, rect: box, rects: [{ left: 10, top: 20, width: 80, height: 10 }], page: 2, pageBox: box };
      view.rerender(pane(null));
    },
    /** A box is drawn on the page: over a figure, or a picture. */
    box: () => act(async () => region.draw!({ left: 10, top: 40, width: 90, height: 60 } as DOMRect, box as DOMRect)),
    keep: async () => {
      const button = view.getByText("marks.markSelection");
      press(button);
      fireEvent.click(button);
      await act(() => new Promise((r) => setTimeout(r, 5)));
      selection.current = null;
      view.rerender(pane(null));
    },
  };
}

const lost = () => {
  const m = addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 50, height: 10 }], text: "Revenue fell", note: "check", color: "green", stamp: "s1" })!;
  setMarkNote("/a.pdf", m.id, "check this");
  return m;
};


describe("a lost mark put back by hand (56.0)", () => {
  it("moves to the words selected while its card was open, with its note and colour, and one Undo takes that back", async () => {
    const m = lost();
    const pane = mount();
    pane.show(m.id);
    pane.press(pane.layer); // closes the card, and begins the selection
    pane.select();
    await pane.keep();
    expect(getMarks("/a.pdf")).toHaveLength(1);
    expect(getMarks("/a.pdf")[0]).toMatchObject({ id: m.id, page: 2, text: "Revenue declined", note: "check this", color: "green", stamp: "s2", rects: [{ x: 10, y: 20, width: 80, height: 10 }] });
    undoMarkChange("/a.pdf");
    expect(getMarks("/a.pdf")).toMatchObject([{ id: m.id, page: 1, text: "Revenue fell", note: "check this", stamp: "s1" }]);
    // The next Keep is a mark of its own.
    pane.press(pane.layer);
    pane.select();
    await pane.keep();
    expect(getMarks("/a.pdf").map((x) => [x.page, x.text, x.note])).toEqual([[1, "Revenue fell", "check this"], [2, "Revenue declined", ""]]);
  });

  it("goes with a word chosen by a double click, and not with one chosen after another press or Escape", async () => {
    const m = lost();
    const pane = mount();
    const keptAfter = async (...presses: Array<() => void>) => {
      pane.show(m.id);
      pane.press(pane.layer, {});
      pane.show(null);
      for (const p of presses) p();
      pane.select();
      await pane.keep();
      const moved = getMarks("/a.pdf").some((x) => x.id === m.id && x.stamp === "s2");
      undoMarkChange("/a.pdf");
      await new Promise((r) => setTimeout(r, 510));
      return moved;
    };
    expect(await keptAfter(() => pane.press(pane.layer))).toBe(true);
    expect(await keptAfter(() => pane.press(document.body), () => pane.press(pane.layer))).toBe(false);
    expect(await keptAfter(() => act(() => void fireEvent.keyDown(window, { key: "Escape" })))).toBe(false);
  });

  it("goes into a box drawn on the page, chosen from the toolbar or the menu, and is a box there (57.0)", async () => {
    const bar = document.body.appendChild(document.createElement("div"));
    bar.className = "preview-toolbar";
    const over = document.body.appendChild(document.createElement("div"));
    over.className = "pdf-region-layer";
    const pane = mount({ ...PDF, kind: "image", totalPages: 1 });
    const drawnAfter = async (...presses: Array<[Element, PointerEventInit?]>) => {
      const m = addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 50, height: 10 }], text: "", note: "this curve", kind: "region", color: "red", stamp: "s1" })!;
      pane.show(m.id);
      for (const [at, init] of presses) {
        pane.press(at, init);
        pane.show(null);
      }
      await pane.box();
      await pane.keep();
      const now = getMarks("/a.pdf");
      __resetMarkStoreForTests();
      return now.map(({ id, page, rects, note, color, kind, stamp }) => ({ same: id === m.id, page, rects, note, color, kind, stamp }));
    };
    const there = { same: true, page: 1, rects: [{ x: 10, y: 40, width: 90, height: 60 }], note: "this curve", color: "red", kind: "region", stamp: "s2" };
    expect(await drawnAfter([bar], [over])).toEqual([there]);
    expect(await drawnAfter([document.body, { button: 2 }], [over])).toEqual([there]);
    expect(await drawnAfter([document.body, { altKey: true }])).toEqual([there]);
    // Another press in between: a mark of its own.
    expect(await drawnAfter([document.body], [bar], [over])).toHaveLength(2);
  });

  it("with the card of a mark that is on its words open, Keep makes a new one", async () => {
    const m = addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 50, height: 10 }], text: "Revenue fell", stamp: "s2" })!;
    const pane = mount();
    pane.show(m.id);
    pane.press(pane.layer);
    pane.select();
    await pane.keep();
    expect(getMarks("/a.pdf").map((x) => x.text)).toEqual(["Revenue fell", "Revenue declined"]);
  });
});

describe("a mark's own right-click menu (60.0)", () => {
  it("recolours it, opens its note, and takes it off with a way back", async () => {
    const m = addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 50, height: 10 }], text: "Revenue fell", note: "", color: "green", stamp: "s2" })!;
    const { view, picked } = mount();
    const wrap = view.container.querySelector(".preview-canvas-wrap")!;
    const spot = wrap.appendChild(document.createElement("div"));
    spot.dataset.markId = m.id;
    popup.items = [];
    await act(async () => void fireEvent.contextMenu(spot, { clientX: 40, clientY: 40 }));
    const ids = popup.items.map((i) => i.label);
    expect(ids).toContain("marks.note");
    expect(ids).not.toContain("commands.searchDoc");
    const run = (find: (i: (typeof popup.items)[number]) => boolean) => act(async () => popup.items.find(find)!.run());
    await run((i) => i.label === "marks.note");
    expect(picked).toHaveBeenLastCalledWith(m.id);
    await run((i) => /blue/i.test(`${i.id} ${i.label}`));
    expect(getMarks("/a.pdf")[0]!.color).toBe("blue");
    await run((i) => /delete/i.test(`${i.id} ${i.label}`));
    expect(getMarks("/a.pdf")).toEqual([]);
    const undo = toast.show.mock.calls.at(-1)![2] as { onClick: () => void };
    act(() => undo.onClick());
    expect(getMarks("/a.pdf").map((x) => x.id)).toEqual([m.id]);
  });
});
