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
const run = (text: string, x: number, y: number, height = 12) => ({ text, rect: { x, y, width: text.length * 6, height } });
const PAGES: Record<number, ReturnType<typeof run>[]> = {
  1: [run("Subject to Section 7, the fee is due; Section 9 of the Tax Act applies.", 72, 600)],
  5: [run("5. Fees", 72, 700, 16), run("Fees are paid monthly.", 72, 676), run("6. Notices", 72, 400, 16), run("A notice is written.", 72, 376)],
  8: [run("7. Termination", 72, 300, 16), run("Either party may end this agreement.", 72, 276)],
};
vi.mock("../../lib/finding-anchors", async (orig) => ({ ...(await orig<object>()), pageRuns: async (_: string, page: number) => ({ items: PAGES[page] ?? [], fallback: false }) }));
const peek = vi.hoisted(() => ({ render: vi.fn(async () => "blob:page") }));
vi.mock("../../lib/page-peek", async (orig) => ({ ...(await orig<object>()), renderPeek: peek.render, cachedPeek: () => null }));

import { LinkLayer } from "./LinkLayer";

const DOC = {
  kind: "pdf",
  path: "/d.pdf",
  totalPages: 9,
  outline: [],
  pages: [1, 5, 8].map((page) => ({ page, text: PAGES[page]!.map((r) => (r.rect.height > 12 ? `## ${r.text}` : r.text)).join("\n") })),
  links: [] as object[],
};
const doc = (links: object[] = []) => ({ ...DOC, links }) as never;
const linksIn = (view: { container: HTMLElement }) => [...view.container.querySelectorAll<HTMLButtonElement>(".pdf-link")];

/** The link peek card (v35: Radix's HoverCard places, delays and dismisses it). */
describe("a link to another page", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("shows its target page after a rest, and following the card turns there", async () => {
    const onJump = vi.fn();
    const view = render(
      <LinkLayer doc={doc([{ page: 1, url: "pagewise-goto:5", context: "see section 5", rect: { x: 72, y: 700, width: 100, height: 12 } }])} page={1} onOpen={() => {}} onJump={onJump} />,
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
    expect(onJump).toHaveBeenCalledWith({ page: 5 });
  });

  it("shows the passage a link points at, not the top of its page", async () => {
    const view = render(
      <LinkLayer doc={doc([{ page: 1, url: "pagewise-goto:5", target: [72, 418], context: "see 6", rect: { x: 72, y: 700, width: 100, height: 12 } }])} page={1} onOpen={() => {}} onJump={() => {}} />,
    );
    await waitFor(() => expect(linksIn(view)).toHaveLength(2));
    fireEvent.pointerEnter(linksIn(view)[0]!, { pointerType: "mouse" });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    const card = await waitFor(() => {
      const el = document.querySelector(".link-peek-card");
      if (!el) throw new Error("no card yet");
      return el;
    });
    expect(card.textContent).toContain("6. Notices");
    expect(card.textContent).toContain("A notice is written.");
    expect(card.textContent).not.toContain("Fees");
    const region = (peek.render.mock.lastCall as unknown[])[3];
    expect(region).toMatchObject({ x: 0, width: 612, height: 170 });
  });

  it("makes a written reference to one of its own sections a link, and only that", async () => {
    const onJump = vi.fn();
    const view = render(<LinkLayer doc={doc()} page={1} onOpen={() => {}} onJump={onJump} />);
    await waitFor(() => expect(linksIn(view)).toHaveLength(1));
    expect(linksIn(view)[0]!.getAttribute("aria-label")).toContain("Section 7");
    fireEvent.click(linksIn(view)[0]!);
    expect(onJump).toHaveBeenCalledWith({ page: 8, title: "7. Termination" });
  });

  it("leaves a reference alone where the document already links it", async () => {
    const view = render(
      <LinkLayer doc={doc([{ page: 1, url: "pagewise-goto:8", context: "Section 7", rect: { x: 130, y: 598, width: 70, height: 16 } }])} page={1} onOpen={() => {}} onJump={() => {}} />,
    );
    await waitFor(() => expect(linksIn(view)).toHaveLength(1));
  });
});
