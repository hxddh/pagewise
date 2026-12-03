// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k) }) }));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({ viewportWidth: 612, viewportHeight: 792, view: [0, 0, 612, 792], toPdfPoint: (x: number, y: number) => [x, 792 - y], toViewportPoint: (x: number, y: number) => [x, 792 - y] }),
}));
vi.mock("../../lib/doc-cache", () => ({
  docCache: { get: () => ({ kind: "pdf", stamp: "s", totalPages: 9, outline: [], pages: Array.from({ length: 9 }, (_, i) => ({ page: i + 1, text: `Heading ${i + 1}\nBody of page ${i + 1}.` })) }) },
}));
const peek = vi.hoisted(() => ({ render: vi.fn(async () => "blob:page") }));
vi.mock("../../lib/page-peek", async (orig) => ({ ...(await orig<object>()), renderPeek: peek.render, cachedPeek: () => null }));

import { LinkLayer } from "./LinkLayer";

/** The link peek card (v35: Radix's HoverCard places, delays and dismisses it). */
describe("a link to another page", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("shows its target page after a rest, and following the card turns there", async () => {
    const onActivate = vi.fn();
    const view = render(
      <LinkLayer path="/d.pdf" page={1} links={[{ page: 1, url: "pagewise-goto:5", context: "see section 5", rect: { x: 72, y: 700, width: 100, height: 12 } }] as never} onActivate={onActivate} />,
    );
    const link = await waitFor(() => {
      const el = view.container.querySelector<HTMLButtonElement>(".pdf-link");
      if (!el) throw new Error("no link yet");
      return el;
    });
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>(".link-peek-card");
      if (!el) throw new Error("no card yet");
      return el;
    });
    expect(card.textContent).toContain('preview.pageTitle:{"page":5}');
    expect(peek.render).toHaveBeenCalledWith("/d.pdf", "s", 5, undefined, expect.anything());
    fireEvent.click(card);
    expect(onActivate).toHaveBeenCalledWith("pagewise-goto:5");
  });
});
