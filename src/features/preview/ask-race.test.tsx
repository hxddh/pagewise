// @vitest-environment jsdom
/**
 * Two "Ask about this" clicks whose quotes resolve out of order: the composer and the
 * pinned selection end up on the FIRST passage although the reader asked about the second.
 * quoteRun only changes with doc.path, so a superseded ask is never cancelled.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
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
import { splitQuote, withQuote } from "../../lib/quoted-draft";
import type { LoadedDocument } from "../../lib/types";

afterEach(() => {
  cleanup();
  pending.resolvers.length = 0;
});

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
    // The passage over the question is whatever was asked about last.
    expect(asked[asked.length - 1]).toBe("> second passage\n\n");
    expect(consumePinnedDraftSelection(DOC.path)?.text).toBe("second passage");
  });
});

/** The page and an ask box that share a draft, as Workspace has them. */
function Desk({ draft: start = "", children }: { draft?: string; children?: React.ReactNode }) {
  const [draft, setDraft] = useState(start);
  const { quote, rest } = splitQuote(draft);
  return (
    <>
      <PreviewPane
        doc={DOC}
        page={1}
        onPageChange={() => {}}
        onAskAboutSelection={(text) => setDraft((prev) => withQuote(splitQuote(text).quote, splitQuote(prev).rest))}
        onTakePassage={(text, inPlaceOf) => setDraft((prev) => (splitQuote(prev).quote === inPlaceOf ? withQuote(splitQuote(text).quote, splitQuote(prev).rest) : prev))}
        askedQuote={quote}
      />
      <form className="margin-ask-bar">
        <textarea value={rest} onChange={(e) => setDraft(withQuote(quote, e.target.value))} />
      </form>
      <output>{draft}</output>
      <button className="x" onClick={() => setDraft(rest)} />
      <input className="find" />
      {children}
    </>
  );
}

describe("words selected, then straight to the question (55.0)", () => {
  const open = (text: string, draft?: string, rect: object = box) => {
    selection.current = { ...selOf(text), rect };
    const view = render(<Desk draft={draft} />);
    const scroller = view.container.querySelector(".pdf-scroller, .preview-focusable")!;
    scroller.getBoundingClientRect = () => ({ ...box, right: 200, bottom: 200, x: 0, y: 0 }) as DOMRect;
    const q = (s: string) => view.container.querySelector<HTMLElement>(s)!;
    return { view, q, said: () => q("output").textContent, lit: () => view.container.querySelectorAll(".pdf-asked-highlight").length };
  };

  it("they go over the question as the box takes the caret, stay lit, and leave with it", async () => {
    const { q, said, lit } = open("the clause");
    act(() => q(".margin-ask-bar textarea").focus());
    // At once: the reader may already be typing.
    expect(said()).toBe("> the clause\n\n");
    expect(lit()).toBe(1);
    fireEvent.change(q(".margin-ask-bar textarea"), { target: { value: "why?" } });
    // Read again as the document has it, under what was typed meanwhile.
    await act(async () => pending.resolvers[0]!("| the | clause |"));
    expect(said()).toBe("> | the | clause |\n\nwhy?");
    expect(lit()).toBe(1);
    expect(document.activeElement).toBe(q(".margin-ask-bar textarea"));
    fireEvent.click(q(".x"));
    expect(said()).toBe("why?");
    expect(lit()).toBe(0);
  });

  it("a passage taken off before it was read again does not come back", async () => {
    const { q, said } = open("the clause");
    act(() => q(".margin-ask-bar textarea").focus());
    fireEvent.click(q(".x"));
    await act(async () => pending.resolvers[0]!("| the | clause |"));
    expect(said()).toBe("");
  });

  it("not for another field, words out of view, or over a passage asked about on purpose", () => {
    const a = open("the clause");
    act(() => a.q(".find").focus());
    expect(a.said()).toBe("");
    cleanup();
    const b = open("the clause", "", { ...box, top: 900 });
    act(() => b.q(".margin-ask-bar textarea").focus());
    expect(b.said()).toBe("");
    cleanup();
    const c = open("the clause", "> asked on purpose\n\n");
    act(() => c.q(".margin-ask-bar textarea").focus());
    expect(c.said()).toBe("> asked on purpose\n\n");
  });
});
