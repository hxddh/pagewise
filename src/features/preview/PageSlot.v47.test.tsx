// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "../../lib/types";

let renders = 0;
/** How many paints come back cancelled before one is drawn. */
let cancelledPaints = 0;
const dprListeners = new Set<() => void>();
const holds: string[] = [];

vi.mock("../../lib/pdf", () => ({
  onPaintInvalidated: () => () => {},
  onDevicePixelRatioChange: (fn: () => void) => {
    dprListeners.add(fn);
    return () => dprListeners.delete(fn);
  },
  retainPdfPage: (path: string, page: number) => {
    holds.push(`+${path}|${page}`);
    return () => holds.push(`-${path}|${page}`);
  },
  getPageGeometry: () => Promise.resolve(undefined),
  renderPageToCanvas: () => {
    renders += 1;
    return Promise.resolve({ cancelled: renders <= cancelledPaints });
  },
  renderTextLayer: () => Promise.resolve({ update: () => {}, dispose: () => {} }),
  tryApplyCachedPage: () => false,
  buildScaleKey: () => "k",
  effectiveRenderQuality: (q: string) => q,
  isRasterHeavyPage: () => false,
}));
vi.mock("../../lib/doc-text", () => ({ getPageTextLen: () => 500, ocrStandsInForTextLayer: () => false }));
vi.mock("../../lib/ocr/ocr-service", () => ({ getCachedOcrWords: () => null }));
vi.mock("../../lib/ocr/ocr-events", () => ({ onOcrTextReplaced: () => () => {} }));
vi.mock("../../lib/ocr/ocr-text-layer", () => ({ hasNativeTextSpans: () => true, populateOcrTextLayer: () => {} }));
const t = (k: string) => k;
vi.mock("../../i18n", () => ({ useI18n: () => ({ t }) }));

const { PageSlot } = await import("./PageSlot");

const doc = {
  kind: "pdf",
  path: "/doc.pdf",
  name: "doc.pdf",
  totalPages: 2,
  pages: [{ page: 1, text: "x".repeat(500), source: "native" }],
} as unknown as LoadedDocument;

const slot = (page: number) => (
  <PageSlot doc={doc} page={page} top={0} width={612} height={792} scale={1} quality="crisp" hurried={false} containerWidth={800} reservedWidth={0} zoom="fit-width" />
);

beforeEach(() => {
  renders = 0;
  cancelledPaints = 0;
  holds.length = 0;
  dprListeners.clear();
});
afterEach(cleanup);

describe("PageSlot (v47 review)", () => {
  it("paints again when the device pixel ratio changes (§3.3-3)", async () => {
    render(slot(1));
    await waitFor(() => expect(renders).toBe(1));
    act(() => {
      for (const fn of dprListeners) fn();
    });
    await waitFor(() => expect(renders).toBe(2));
  });

  it("holds its page while mounted and lets go when it unmounts or changes page (§2.8)", () => {
    const view = render(slot(1));
    expect(holds).toEqual(["+/doc.pdf|1"]);
    view.rerender(slot(2));
    expect(holds).toEqual(["+/doc.pdf|1", "-/doc.pdf|1", "+/doc.pdf|2"]);
    view.unmount();
    expect(holds.at(-1)).toBe("-/doc.pdf|2");
  });

  it("paints again when its paint was cancelled under it, and says so when that keeps happening (v47.1 review P2-1)", async () => {
    cancelledPaints = 1;
    const view = render(slot(1));
    await waitFor(() => expect(renders).toBe(2));
    expect(view.queryByText("preview.renderFailed")).toBeNull();
    view.unmount();
    renders = 0;
    cancelledPaints = 99;
    const failing = render(slot(1));
    await waitFor(() => expect(failing.queryByText("preview.renderFailed")).not.toBeNull());
    expect(renders).toBe(3);
  });
});
