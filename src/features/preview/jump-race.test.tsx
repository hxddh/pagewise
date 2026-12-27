// @vitest-environment jsdom
/** A place on a page takes a moment to find; what the reader does meanwhile wins (51.0, Codex on #265). */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  toolbar: null as null | Record<string, (page: number) => void>,
  select: null as null | ((heading: { page: number; title: string }) => void),
  found: null as null | ((top: number | null) => void),
}));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));
vi.mock("../../lib/jump-spot", () => ({ spotTop: () => new Promise((done) => (seen.found = done)), headingTops: async () => new Map() }));
vi.mock("../../lib/pdf", () => ({ clearPageBitmapCache: () => {} }));
vi.mock("./PageScroller", () => ({ PageScroller: () => null }));
vi.mock("./ReadingLine", () => ({ ReadingLine: () => null }));
vi.mock("./useAskSelection", () => ({ useAskSelection: () => [null, () => {}] }));
vi.mock("../../components/PreviewToolbar", () => ({
  PreviewToolbar: (props: Record<string, (page: number) => void>) => ((seen.toolbar = props), null),
}));
vi.mock("../../components/DocumentSearch", () => ({ DocumentSearch: () => null }));
vi.mock("../../components/ThumbnailSidebar", () => ({ ThumbnailSidebar: () => null }));
vi.mock("../../components/OutlineSidebar", () => ({
  OutlineSidebar: (props: { onSelect: (heading: { page: number; title: string }) => void }) => ((seen.select = props.onSelect), null),
}));

import { PreviewPane } from "./PreviewPane";
import type { LoadedDocument } from "../../lib/types";

afterEach(cleanup);

const doc = (path: string): LoadedDocument => ({
  path,
  name: path,
  kind: "pdf",
  totalPages: 9,
  pages: [],
  outline: [1, 3, 5, 7].map((page) => ({ title: `Part ${page}`, page, level: 1 })),
});

/** Asks for a heading on page 5, does something else, and then lets the heading be found. */
async function during(what: (rerender: (path: string) => void) => void): Promise<number[]> {
  const pages: number[] = [];
  const pane = (path: string) => (
    <PreviewPane doc={doc(path)} page={1} onPageChange={(p) => pages.push(p)} onAskAboutSelection={() => {}} />
  );
  const view = render(pane("/a.pdf"));
  await act(async () => (seen.toolbar!.onToggleThumbs as unknown as () => void)());
  await act(async () => seen.select!({ page: 5, title: "Part 5" }));
  await act(async () => what((path) => view.rerender(pane(path))));
  await act(async () => seen.found!(0.4));
  return pages;
}

describe("a heading still being looked for", () => {
  it("is gone to when nothing else happened", async () => {
    expect(await during(() => {})).toEqual([5]);
  });

  it("gives way to a page typed, a page turned, or another document", async () => {
    expect(await during(() => seen.toolbar!.onPageChange!(8))).toEqual([8]);
    cleanup();
    expect(await during(() => seen.toolbar!.onStepPage!(2))).toEqual([2]);
    cleanup();
    expect(await during((open) => open("/b.pdf"))).toEqual([]);
  });
});
