// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "../../lib/types";

const layers = { built: 0, disposed: 0 };
const ocr = vi.hoisted(() => ({ words: null as null | object[], laid: 0 }));

vi.mock("../../lib/pdf", () => ({
  onPaintInvalidated: () => () => {},
  onDevicePixelRatioChange: () => () => {},
  retainPdfPage: () => () => {},
  getPageGeometry: () => Promise.resolve(undefined),
  renderPageToCanvas: () => Promise.resolve({ cancelled: false }),
  renderTextLayer: (_p: string, _n: number, _s: number, container: HTMLElement) => {
    layers.built += 1;
    container.innerHTML = "<span>the words</span>";
    return Promise.resolve({
      update: () => {},
      dispose: () => {
        layers.disposed += 1;
        container.innerHTML = "";
      },
    });
  },
  tryApplyCachedPage: () => false,
  buildScaleKey: () => "k",
  effectiveRenderQuality: (q: string) => q,
  isRasterHeavyPage: () => false,
}));
vi.mock("../../lib/doc-text", () => ({ getPageTextLen: () => 500, ocrStandsInForTextLayer: () => !!ocr.words }));
vi.mock("../../lib/ocr/ocr-service", () => ({ getCachedOcrWords: () => ocr.words }));
vi.mock("../../lib/ocr/ocr-events", () => ({ onOcrTextReplaced: () => () => {} }));
vi.mock("../../lib/ocr/ocr-text-layer", () => ({
  hasNativeTextSpans: () => true,
  populateOcrTextLayer: (container: HTMLElement) => {
    ocr.laid += 1;
    container.innerHTML = "<span data-ocr-word>read words</span>";
    return 1;
  },
}));
const t = (k: string) => k;
vi.mock("../../i18n", () => ({ useI18n: () => ({ t }) }));

const { PageSlot } = await import("./PageSlot");

const doc = { kind: "pdf", path: "/doc.pdf", name: "doc.pdf", totalPages: 1, pages: [] } as unknown as LoadedDocument;
const slot = (over: Partial<Parameters<typeof PageSlot>[0]> = {}) => (
  <PageSlot doc={doc} page={1} top={0} width={612} height={792} scale={1} quality="crisp" hurried={false} containerWidth={800} reservedWidth={0} zoom="fit-width" {...over} />
);
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

beforeEach(() => {
  layers.built = layers.disposed = ocr.laid = 0;
  ocr.words = null;
});
afterEach(cleanup);

/** A selection is held by the words it was made in: taken down, they take it with them (53.0). */
describe("a page's words stay while the reader moves", () => {
  it("a fast scroll or a pinch leaves a built layer alone", async () => {
    const view = render(slot());
    await waitFor(() => expect(view.container.querySelector(".pdf-text-layer-active")).not.toBeNull());
    const words = view.container.querySelector(".pdf-text-layer span");
    for (const moving of [{ hurried: true }, {}, { pinching: true }, { pinching: true, scale: 1.4, width: 857, height: 1109 }, { scale: 1.4, width: 857, height: 1109 }]) {
      view.rerender(slot(moving));
      await settle();
      expect(view.container.querySelector(".pdf-text-layer span")).toBe(words);
    }
    expect(layers).toEqual({ built: 1, disposed: 0 });
  });

  it("a page a fast scroll passes builds nothing until it stops, and lets go when it leaves", async () => {
    const view = render(slot({ hurried: true }));
    await settle();
    expect(layers.built).toBe(0);
    view.rerender(slot());
    await waitFor(() => expect(layers.built).toBe(1));
    await settle();
    view.unmount();
    expect(layers.disposed).toBe(1);
  });

  it("a scan's words are scaled with the page, not laid again, and measured in no language", async () => {
    ocr.words = [{}];
    const view = render(slot());
    await waitFor(() => expect(view.container.querySelector(".pdf-text-layer-active")).not.toBeNull());
    const layer = view.container.querySelector<HTMLElement>(".pdf-text-layer")!;
    const words = layer.querySelector("[data-ocr-word]");
    expect(layer.getAttribute("lang")).toBe("");
    view.rerender(slot({ scale: 2, width: 1224, height: 1584 }));
    await settle();
    expect(layer.querySelector("[data-ocr-word]")).toBe(words);
    expect(ocr.laid).toBe(1);
    expect(layer.style.transform).toMatch(/^scale\(2(, 2)?\)$/);
  });

  it("are at the page's new size in the frame it takes it, not the one after (56.0)", async () => {
    ocr.words = [{}];
    const seen: string[] = [];
    // A parent's layout effect: after the page's own, before anything is drawn.
    const Frame = ({ children }: { children: ReactNode }) => {
      const ref = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => void seen.push(ref.current!.querySelector<HTMLElement>(".pdf-text-layer")!.style.transform));
      return <div ref={ref}>{children}</div>;
    };
    const view = render(<Frame>{slot()}</Frame>);
    await waitFor(() => expect(view.container.querySelector(".pdf-text-layer-active")).not.toBeNull());
    view.rerender(<Frame>{slot({ scale: 2, width: 1224, height: 1584 })}</Frame>);
    expect(seen.at(-1)).toMatch(/^scale\(2(, 2)?\)$/);
  });
});
