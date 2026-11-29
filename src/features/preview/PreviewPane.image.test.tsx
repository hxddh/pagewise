// @vitest-environment jsdom
/**
 * A standalone image reads like a page (v31.1): zoom, a selectable layer of
 * the words OCR read on it, and the search and citation highlights a PDF page
 * gets — all through the page's own overlay path, not a second one.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const toolbar = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
const WORDS = vi.hoisted(() => [
  { text: "Revenue", rect: { x: 10, y: 150, width: 60, height: 12 } },
  { text: "fell", rect: { x: 76, y: 150, width: 30, height: 12 } },
]);

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}` }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));
vi.mock("../../components/PreviewToolbar", () => ({
  PreviewToolbar: (props: Record<string, unknown>) => {
    toolbar.props = props;
    return null;
  },
}));
const search = vi.hoisted(() => ({ jump: null as null | ((page: number, query: string, match?: number) => void) }));
vi.mock("../../components/DocumentSearch", () => ({
  DocumentSearch: (props: { onJumpToPage: (page: number, query: string, match?: number) => void }) => {
    search.jump = props.onJumpToPage;
    return null;
  },
}));
vi.mock("../../lib/finding-anchors", () => ({
  pageRuns: async () => ({ items: WORDS, reason: "ok", source: "ocr" }),
  placeFinding: async () => ({ status: "absent" }),
}));
vi.mock("./ReadingLine", () => ({ ReadingLine: () => null }));
vi.mock("../../document/index-queue", () => ({ indexPageInBackground: vi.fn(), OCR_TRUSTED_CONFIDENCE: 60 }));
vi.mock("../../lib/ocr/ocr-service", () => ({
  cachedOcrPage: () => undefined,
  ocrEnabled: () => true,
  getCachedOcrWords: () => WORDS,
}));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 200,
    viewportHeight: 200,
    toPdfPoint: (x: number, y: number) => [x, 200 - y],
    toViewportPoint: (x: number, y: number) => [x, 200 - y],
    view: [0, 0, 200, 200],
  }),
  extractRegion: vi.fn(),
  clearPageBitmapCache: () => {},
}));

import { PreviewPane } from "./PreviewPane";
import type { LoadedDocument } from "../../lib/types";

afterEach(() => {
  cleanup();
  toolbar.props = null;
});

const IMAGE: LoadedDocument = {
  path: "/scan.png",
  name: "scan.png",
  kind: "image",
  pages: [{ page: 1, text: "Revenue fell", source: "ocr" }],
  totalPages: 1,
  stamp: "s1",
};

function mount(extra: Partial<Parameters<typeof PreviewPane>[0]> = {}) {
  return render(<PreviewPane doc={IMAGE} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} {...extra} />);
}

describe("a standalone image as a page (v31.1)", () => {
  it("can be zoomed", () => {
    mount();
    expect(toolbar.props?.zoomDisabled).toBeFalsy();
  });

  it("sits in a page slot, so selections and overlays find their page", () => {
    const view = mount();
    const slot = view.container.querySelector<HTMLElement>('.pdf-page-slot[data-page="1"]');
    expect(slot, "the image is not in a page slot").not.toBeNull();
    expect(slot!.querySelector("img.preview-image")).not.toBeNull();
  });

  it("carries a selectable layer of the words OCR read", async () => {
    const view = mount();
    const img = view.container.querySelector<HTMLImageElement>("img.preview-image")!;
    Object.defineProperty(img, "clientWidth", { value: 400 });
    Object.defineProperty(img, "clientHeight", { value: 400 });
    Object.defineProperty(img, "naturalWidth", { value: 200 });
    img.dispatchEvent(new Event("load"));
    await waitFor(() =>
      expect(view.container.querySelectorAll(".pdf-text-layer [data-ocr-word]").length).toBeGreaterThan(0),
    );
  });

  it("lights a search hit", async () => {
    const view = mount();
    act(() => search.jump!(1, "Revenue", 0));
    await waitFor(() => expect(view.container.querySelector(".search-highlight-focus")).not.toBeNull());
  });

  it("lights a followed citation", async () => {
    const view = mount({
      revealedCitation: { page: 1, rects: [{ x: 10, y: 150, width: 96, height: 12 }], nonce: 1 },
    });
    await waitFor(() => expect(view.container.querySelector(".citation-highlight")).not.toBeNull());
  });
});
