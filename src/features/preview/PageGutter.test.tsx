// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mark } from "../../lib/mark-store";
import type { Finding } from "../../lib/finding-store";
import type { AnswerNote, PageCitation } from "../../lib/page-citations";

const marks: Mark[] = [
  // Rectangles the page's own text has: the marks' anchors, for the column.
  { id: "m1", page: 2, rects: [{ x: 100, y: 100, width: 50, height: 10 }], text: "the passage", note: "", createdAt: 1, stamp: "s" },
  { id: "m2", page: 2, rects: [{ x: 100, y: 100, width: 50, height: 10 }], text: "", note: "the figure", createdAt: 2, stamp: "s", kind: "region" },
];

const findings: Finding[] = [
  {
    id: "f1",
    pages: [2],
    claim: "Page 2 is filler.",
    evidence: "",
    createdAt: 1,
    stamp: "s",
    author: undefined,
  },
];

const citations = new Map<number, PageCitation[]>([
  [2, [{ messageId: "a1", page: 2, quote: "quoted words" }]],
]);

vi.mock("../../lib/mark-store", () => ({ getMarks: () => marks, MAX_NOTE_TEXT: 2000, setMarkNote: () => {}, noteEditDone: () => {}, removeMark: () => {}, restoreMark: () => {} }));
vi.mock("../../lib/finding-store", () => ({
  getFindings: () => findings,
  findingsOnPage: () => findings,
  isSuperseded: () => false,
  findingHandle: (id: string) => `h-${id}`,
}));
// The words an answer quotes are a line below the marks'.
vi.mock("../../lib/citation-check", () => ({
  cachedCitationCheck: () => ({ status: "located", page: 2, rects: [{ x: 100, y: 492, width: 50, height: 10 }] }),
  checkCitation: vi.fn(),
}));
vi.mock("../../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k) }),
}));
// The finding's words are on the page: `placeFinding` locates them, and the
// anchor is the run they were found in.
vi.mock("../../lib/finding-anchors", () => ({
  placeFinding: async () => ({
    status: "located",
    anchor: { page: 2, bounds: { x: 200, y: 682, width: 50, height: 10 } },
  }),
}));
// A Letter page at scale 1: enough for the real `topLeftRectToBox` /
// `pdfRectToBox` to place a mark's own rectangle.
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 612,
    viewportHeight: 792,
    view: [0, 0, 612, 792],
    toPdfPoint: (x: number, y: number) => [x, 792 - y],
    toViewportPoint: (x: number, y: number) => [x, 792 - y],
  }),
}));

const { PageGutter } = await import("./PageGutter");

const box = { top: 24, left: "calc(50% + 306px)", height: 792, width: 24 };

function renderGutter(handlers: Partial<Parameters<typeof PageGutter>[0]> = {}) {
  return render(
    <PageGutter
      path="/doc.pdf"
      page={2}
      box={box}
      revision={1}
      column={false}
      citations={citations}
      totalPages={3}
      onSelectMark={() => {}}
      onSelectFinding={() => {}}
      onRevealMessage={() => {}}
      {...handlers}
    />,
  );
}

afterEach(cleanup);

describe("PageGutter", () => {
  const dots = async (container: HTMLElement) => {
    await waitFor(() => expect(container.querySelector(".gutter-dot")).not.toBeNull());
    return [...container.querySelectorAll<HTMLElement>(".gutter-dot")];
  };

  it("puts each dot level with the line it is about, and those of one line in one place (58.0)", async () => {
    const { container } = renderGutter();
    // The marks' and the finding's line is at 100-110 of 792, the answer's at 290-300.
    expect((await dots(container)).map((d) => [d.dataset.gutterKind, Math.round(parseFloat(d.style.top))])).toEqual([
      ["mark mark finding", 105],
      ["answer", 295],
    ]);
  });

  it("says whose they are once: the reader's ink, and the assistant's", async () => {
    const { container } = renderGutter();
    expect((await dots(container)).map((d) => [...d.children].map((c) => c.className))).toEqual([["gutter-dot-mark", "gutter-dot-finding"], ["gutter-dot-finding"]]);
    marks[0]!.origin = marks[1]!.origin = "assistant";
    cleanup();
    const again = await dots(renderGutter().container);
    delete marks[0]!.origin;
    delete marks[1]!.origin;
    expect([...again[0]!.children].map((c) => c.className)).toEqual(["gutter-dot-finding"]);
  });

  it("fades a mark whose words this version of the file does not have (55.0)", async () => {
    const faded = async (currentStamp: string) => (await dots(renderGutter({ currentStamp }).container))[0]!.querySelectorAll(".gutter-unplaced").length;
    expect(await faded("s")).toBe(0);
    cleanup();
    expect(await faded("later")).toBe(1);
  });

  it("puts the strip in the page's margin without touching the page's box", () => {
    // Zero layout shift: the strip is absolutely positioned, and it is given
    // the layout's own numbers rather than a second opinion about where the
    // page is.
    const { container } = renderGutter();
    const gutter = container.querySelector<HTMLElement>(".page-gutter")!;
    // The position itself is the stylesheet's (`position: absolute`); what the
    // layout hands over is where — the page's own top, outer edge and height.
    expect(gutter.style.top).toBe("24px");
    expect(gutter.style.left).toBe("calc(50% + 306px)");
    expect(gutter.style.height).toBe("792px");
  });

  it("shows the notes of a place on it", async () => {
    const [first, second] = await dots(renderGutter().container);
    expect(first!.title).toBe("the passage\nthe figure\nPage 2 is filler.");
    expect(second!.title).toBe("quoted words");
  });

  it("is keyboard reachable, and opens what is in a place one after the other", async () => {
    // The dots are real buttons, so Enter and Space are the platform's own
    // activation — nothing here re-implements a keyboard.
    const onSelectMark = vi.fn();
    const onSelectFinding = vi.fn();
    const onRevealMessage = vi.fn();
    const [place, answer] = await dots(renderGutter({ onSelectMark, onSelectFinding, onRevealMessage }).container);
    expect(place!.tagName).toBe("BUTTON");
    expect(place!.getAttribute("type")).toBe("button");
    for (let i = 0; i < 4; i++) fireEvent.click(place!);
    expect(onSelectMark.mock.calls).toEqual([[2, "m1"], [2, "m2"], [2, "m1"]]);
    expect(onSelectFinding.mock.calls).toEqual([["f1", 2]]);
    fireEvent.click(answer!);
    expect(onRevealMessage).toHaveBeenCalledWith("a1");
  });

  it("draws no dot for an answer where none cites the page", async () => {
    expect((await dots(renderGutter({ citations: new Map() }).container)).map((d) => d.dataset.gutterKind)).toEqual(["mark mark finding"]);
  });

  it("keeps the cards apart, in the order of their passages, with nothing drawn between (49.0)", async () => {
    // All three are anchored at one run, so the no-overlap rule pushes the
    // second and third down. Until 49.0 a line tied each to its passage; now a
    // card points at its passage when it is hovered or opened.
    const { container } = renderGutter({ column: true });
    const tops = () => [...container.querySelectorAll<HTMLElement>(".gutter-note")].map((c) => parseFloat(c.style.top));
    await waitFor(() => expect(new Set(tops()).size).toBe(3));
    expect(tops()).toEqual([...tops()].sort((a, b) => a - b));
    expect(container.querySelector(".page-gutter")!.childElementCount).toBe(3);
  });

  it("says a sentence's state in the reader's words, not the check's own status", () => {
    // The answer card's word is the one the chip's headline and the footer's
    // tally use for `verified` (`level.verified`). The citation check's own
    // label (`trust.located.short`, "found") names the check, not the
    // sentence, and belongs to the CSV — it must not reach the column.
    const notes = new Map<number, AnswerNote[]>([
      [
        2,
        [
          {
            messageId: "a1",
            page: 2,
            text: "The first line names the specimen.",
            state: "verified",
            reason: "located",
            citations: [],
          },
        ],
      ],
    ]);
    const { container } = renderGutter({ column: true, notes });
    const state = container.querySelector<HTMLElement>(".gutter-note-answer .gutter-note-state");
    expect(state?.textContent).toBe("level.verified");
    expect(state?.textContent).not.toBe("trust.located.short");
  });
});

describe("a doubted sentence's card (53.0)", () => {
  it("shows the clause the doubt is about, and keeps the sentence for its title", () => {
    const text = "Interest runs at 4 percent a year above base rate, and the liability cap is 12 million.";
    const notes = new Map<number, AnswerNote[]>([
      [2, [{ messageId: "a1", page: 2, text, clause: "the liability cap is 12 million", state: "notFound", reason: "unlocated", citations: [] }]],
    ]);
    const card = renderGutter({ column: true, notes }).container.querySelector<HTMLElement>(".gutter-note-answer")!;
    expect(card.querySelector(".gutter-note-text")!.textContent).toBe("the liability cap is 12 million");
    expect(card.title).toContain(text);
  });
});

describe("asking about an entry where it is (v34)", () => {
  it("a finding's card in the column seeds a question naming its handle and page", async () => {
    const onFollowUp = vi.fn();
    const onSelectFinding = vi.fn();
    const { container } = renderGutter({ column: true, onFollowUp, onSelectFinding, box: { ...box, width: 220 } });
    fireEvent.click(container.querySelector<HTMLElement>('.gutter-note[data-gutter-kind="finding"]')!);
    expect(onSelectFinding).toHaveBeenCalledWith("f1", 2);
    const row = await waitFor(() => {
      const r = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === "gutter.followUp");
      if (!r) throw new Error("no follow-up row");
      return r;
    });
    fireEvent.click(row);
    expect(onFollowUp).toHaveBeenCalledTimes(1);
    const seed = onFollowUp.mock.calls[0]![0] as string;
    expect(seed).toContain("gutter.followUpFinding");
    expect(seed).toContain('"handle":"h-f1"');
    expect(seed).toContain('"page":2');
  });

  it("a mark's note card seeds a question with its page and words", async () => {
    const onFollowUp = vi.fn();
    renderGutter({ selectedMarkId: "m1", onFollowUp, onCloseMark: () => {} });
    const row = await waitFor(() => {
      const r = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === "gutter.followUp");
      if (!r) throw new Error("no follow-up row");
      return r;
    });
    fireEvent.click(row);
    expect(onFollowUp.mock.calls[0]![0]).toContain('"text":"the passage"');
  });

  it("offers nothing to ask without somewhere to ask it", async () => {
    renderGutter({ selectedMarkId: "m1", onCloseMark: () => {} });
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    expect([...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent === "gutter.followUp")).toBe(false);
  });
});
