// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "../../lib/types";

const renders: string[] = [];
const textLayers: number[] = [];

vi.mock("../../lib/pdf", () => ({
  onPaintInvalidated: () => () => {},
  onDevicePixelRatioChange: () => () => {},
  retainPdfPage: () => () => {},
  getPageGeometry: () => Promise.resolve(undefined),
  renderPageToCanvas: (_p: string, _page: number, _c: unknown, _s: number, _pr: unknown, quality: string) => {
    renders.push(quality);
    return Promise.resolve({ cancelled: false });
  },
  renderTextLayer: (_p: string, page: number) => {
    textLayers.push(page);
    return Promise.resolve({ update: () => {}, dispose: () => {} });
  },
  tryApplyCachedPage: () => false,
  buildScaleKey: () => "k",
  // The real rule: a raster-heavy page draws at "performance".
  effectiveRenderQuality: (q: string, raster: boolean) => (raster ? "performance" : q),
  isRasterHeavyPage: (len: number) => len < 48,
}));
vi.mock("../../lib/doc-text", () => ({ getPageTextLen: () => 0, ocrStandsInForTextLayer: () => false }));
vi.mock("../../lib/ocr/ocr-service", () => ({ getCachedOcrWords: () => null }));
vi.mock("../../lib/ocr/ocr-events", () => ({ onOcrTextReplaced: () => () => {} }));
vi.mock("../../lib/ocr/ocr-text-layer", () => ({ hasNativeTextSpans: () => true, populateOcrTextLayer: () => {} }));
const t = (k: string) => k;
vi.mock("../../i18n", () => ({ useI18n: () => ({ t }) }));

const { PageSlot } = await import("./PageSlot");

function doc(extracting: boolean): LoadedDocument {
  return {
    kind: "pdf",
    path: "/doc.pdf",
    name: "doc.pdf",
    totalPages: 1,
    pages: [{ page: 1, text: "", source: "native" }],
    ...(extracting ? { extracting: true } : {}),
  } as unknown as LoadedDocument;
}

const slot = (d: LoadedDocument) => (
  <PageSlot
    doc={d}
    page={1}
    top={0}
    width={612}
    height={792}
    scale={1}
    quality="crisp"
    hurried={false}
    containerWidth={800}
    reservedWidth={0}
    zoom="fit-width"
  />
);

beforeEach(() => {
  renders.length = 0;
  textLayers.length = 0;
});
afterEach(cleanup);

describe("PageSlot while the document's text is still being extracted (45.0)", () => {
  it("draws crisp at once and builds the text layer, rather than treating the page as a scan", async () => {
    render(slot(doc(true)));
    await waitFor(() => expect(textLayers).toEqual([1]));
    expect(renders).toEqual(["crisp"]);
  });

  it("still draws a page with no text as a scan once extraction is done", async () => {
    render(slot(doc(false)));
    await waitFor(() => expect(renders).toEqual(["performance"]));
    expect(textLayers).toEqual([]);
  });
});
