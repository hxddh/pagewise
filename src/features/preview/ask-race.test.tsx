// @vitest-environment jsdom
/**
 * Two "Ask about this" clicks whose quotes resolve out of order: the composer and the
 * pinned selection end up on the FIRST passage although the reader asked about the second.
 * quoteRun only changes with doc.path, so a superseded ask is never cancelled.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}` }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));
vi.mock("../../components/PreviewToolbar", () => ({ PreviewToolbar: () => null }));
vi.mock("../../components/DocumentSearch", () => ({ DocumentSearch: () => null }));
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
const pending = vi.hoisted(() => ({ resolvers: [] as Array<(q: string) => void> }));
vi.mock("./selection-quote", async (orig) => ({
  ...(await orig<typeof import("./selection-quote")>()),
  selectionQuote: () => new Promise<string>((r) => pending.resolvers.push(r)),
}));

import { PreviewPane } from "./PreviewPane";
import { consumePinnedDraftSelection } from "../../lib/active-selection";
import type { LoadedDocument } from "../../lib/types";

afterEach(() => cleanup());

const DOC: LoadedDocument = { path: "/scan.png", name: "scan.png", kind: "image", pages: [{ page: 1, text: "A B", source: "ocr" }], totalPages: 1, stamp: "s1" };
const box = { left: 0, top: 0, width: 200, height: 200 };
const selOf = (text: string) => ({ text, x: 50, y: 40, rect: box, rects: [box], page: 1, pageBox: box });

describe("ask race", () => {
  it("the later ask wins even when the earlier quote resolves last", async () => {
    const asked: string[] = [];
    const onAsk = (t: string) => asked.push(t);
    selection.current = selOf("first passage");
    const view = render(<PreviewPane doc={DOC} page={1} onPageChange={() => {}} onAskAboutSelection={onAsk} />);
    fireEvent.click(view.container.querySelector(".ask-selection-btn")!);
    selection.current = selOf("second passage");
    view.rerender(<PreviewPane doc={DOC} page={1} onPageChange={() => {}} onAskAboutSelection={onAsk} />);
    fireEvent.click(view.container.querySelector(".ask-selection-btn")!);
    expect(pending.resolvers).toHaveLength(2);
    await act(async () => { pending.resolvers[1]!("second passage"); });
    await act(async () => { pending.resolvers[0]!("first passage"); });
    // The composer is seeded with whatever was asked last (seedDraft replaces the earlier seed).
    expect(asked[asked.length - 1]).toBe('"second passage"');
    expect(consumePinnedDraftSelection(DOC.path)?.text).toBe("second passage");
  });
});
