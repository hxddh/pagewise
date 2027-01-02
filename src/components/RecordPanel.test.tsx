// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: { page?: number }) => (k === "preview.pageTitle" ? `Page ${v?.page}` : k) }) }));

// Where the record's words are: nowhere, unless a test puts them on a page.
const placed = vi.hoisted(() => ({ on: 0 }));
vi.mock("../lib/finding-anchors", async (orig) => {
  const real = await orig<typeof import("../lib/finding-anchors")>();
  return {
    ...real,
    placeFinding: async (...args: Parameters<typeof real.placeFinding>) =>
      placed.on ? { status: "located", anchor: { page: placed.on, rects: [], bounds: { x: 0, y: 0, width: 1, height: 1 } } } : real.placeFinding(...args),
  };
});

import { RecordPanel } from "./RecordPanel";
import {
  __resetFindingStoreForTests,
  addFinding,
  getFindings,
  reviseFinding,
  setFindingStruck,
} from "../lib/finding-store";
import { __resetMarkStoreForTests, addMark, getMarks } from "../lib/mark-store";
import { draftOf, __resetDraftsForTests } from "../lib/drafts";

const PATH = "/docs/paper.pdf";

beforeEach(() => {
  __resetDraftsForTests();
  __resetFindingStoreForTests();
  __resetMarkStoreForTests();
});
afterEach(cleanup);

const view = (currentPage = 1) =>
  render(
    <RecordPanel
      path={PATH}
      revision={1}
      currentPage={currentPage}
      stale={false}
      onJumpToPage={() => {}}
    />,
  );

/**
 * The record, where the reader reads it.
 *
 * Moved here from the page sidebar in 9.2 — that column is 160px and sized for
 * a thumbnail, and a finding is prose. What these hold is what fails silently
 * if it regresses: a claim always shows the pages it came from, a struck or
 * superseded claim stays visible, and the two authors never blur together.
 * The assistant is told these entries again on the next question, so a record
 * the reader cannot audit is worse than none.
 */
describe("the record panel", () => {
  it("draws a screenful of a long record, and more as the reader comes near (61.0)", () => {
    let see: (seen: object[]) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class { constructor(cb: typeof see) { see = cb; } observe() {} disconnect() {} });
    for (let i = 1; i <= 90; i++) addFinding(PATH, { pages: [i], claim: `Claim number ${i} of ninety.`, stamp: "s" });
    const { container } = view();
    const count = () => container.querySelectorAll(".record-entry").length;
    expect(count()).toBe(24);
    act(() => see([{ isIntersecting: false, rootBounds: null }]));
    expect(count()).toBe(24);
    act(() => see([{ isIntersecting: true, rootBounds: { bottom: 10 } }]));
    expect(count()).toBe(58);
    // Two at once, as a busy machine brings them: the last is how it is now (62.0).
    act(() => see([{ isIntersecting: false, rootBounds: null }, { isIntersecting: true, rootBounds: { bottom: 1000 } }]));
    expect(count(), "and nothing stands for rows that are there").toBe(90);
    expect(container.querySelector(".record-list > [aria-hidden]")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("searching a long record draws no more of it than stood there, and clearing it starts again (62.0)", () => {
    let see: (seen: object[]) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class { constructor(cb: typeof see) { see = cb; } observe() {} disconnect() {} });
    for (let i = 1; i <= 90; i++) addFinding(PATH, { pages: [i], claim: `Claim number ${i} of ninety.`, stamp: "s" });
    const { container } = view();
    const count = () => container.querySelectorAll(".record-entry").length;
    fireEvent.click(screen.getByLabelText("record.filterPlaceholder"));
    const box = () => container.querySelector<HTMLInputElement>("input")!;
    fireEvent.change(box(), { target: { value: "number 77 " } });
    expect(count(), "what leaves is what was there").toBeLessThanOrEqual(25);
    fireEvent.change(box(), { target: { value: "" } });
    act(() => see([{ isIntersecting: true, rootBounds: { bottom: 1000 } }]));
    expect(count()).toBe(90);
    fireEvent.change(box(), { target: { value: "ninety" } });
    expect(count()).toBe(24);
    vi.unstubAllGlobals();
  });

  it("shows a claim with the pages it came from, as controls", () => {
    addFinding(PATH, { pages: [4, 2], claim: "The trial ran eight weeks.", stamp: "s" });
    const { container } = view();

    expect(screen.getByText("The trial ran eight weeks.")).toBeTruthy();
    const chips = [...container.querySelectorAll(".record-page-chip")].map((c) => c.textContent);
    expect(chips, "ascending, complete, and clickable").toEqual(["Page 2", "Page 4"]);
  });

  it("says who, where and the way back in one line, and the page once (58.0)", async () => {
    placed.on = 4;
    addFinding(PATH, { pages: [4], claim: "with $\\tau = 0.07$", evidence: "a temperature of 0.07", stamp: "s", source: { messageId: "m7" } });
    const reveal = vi.fn();
    const { container } = render(
      <RecordPanel path={PATH} revision={1} currentPage={1} stale={false} onJumpToPage={() => {}} onRevealFinding={reveal} onRevealMessage={() => {}} />,
    );
    const line = container.querySelector(".record-foot")!;
    // Found there: the page is the way to the passage, and says so to who asks.
    const page = await screen.findByTitle("trust.located.long");
    expect(line.textContent).toBe("Page 4record.byAssistant");
    expect(line.querySelector("[aria-label='record.backToAnswer']")).not.toBeNull();
    expect(container.querySelector(".record-locate")).toBeNull();
    fireEvent.click(page);
    expect(reveal).toHaveBeenCalledWith(expect.any(String), 4);
    // The claim's formula is drawn, not spelled.
    expect(container.querySelector(".record-claim .md-math")?.getAttribute("data-tex")).toBe("\\tau = 0.07");
    placed.on = 0;
  });

  it("shows a claim kept with its Markdown without it (54.0)", () => {
    addFinding(PATH, { pages: [2], claim: "Notice of *each* **delivery**.", stamp: "s" });
    view();
    expect(screen.getByText("Notice of each delivery.")).toBeTruthy();
  });

  it("says whose claim it is, in words and not only in colour", () => {
    addFinding(PATH, { pages: [1], claim: "The assistant worked this out.", stamp: "s" });
    addFinding(PATH, { pages: [2], claim: "The reader kept this.", stamp: "s", author: "reader" });
    const { container } = view();

    // What the reader did not write says who did; their own says nothing of it (59.0).
    const said = Object.fromEntries([...container.querySelectorAll(".record-entry")].map((e) => [e.querySelector(".record-claim")!.textContent, e.textContent!.includes("record.byAssistant")]));
    expect(said).toEqual({ "The assistant worked this out.": true, "The reader kept this.": false });
  });

  it("tags what asks for a look, and leaves the other verdicts to the table (59.0)", () => {
    for (const verdict of ["ok", "info", "risk", "missing"] as const) addFinding(PATH, { pages: [1], claim: verdict, stamp: "s", verdict, key: "Topic" });
    const { container } = view();
    const said = () => [...container.querySelectorAll("li, tr")].map((e) => e.textContent!).filter((text) => text.includes("record.verdict."));
    expect(said().map((text) => /record\.verdict\.(ok|info|risk|missing)/.exec(text)![1]).sort()).toEqual(["missing", "risk"]);
    fireEvent.click(screen.getByLabelText("record.viewMatrix"));
    expect(said()).toHaveLength(4);
  });

  it("keeps a struck claim on screen, marked", () => {
    // Removing it would leave the reader no way to undo the strike.
    const f = addFinding(PATH, { pages: [1], claim: "Wrong thing.", stamp: "s" });
    setFindingStruck(PATH, f!.id, true);
    const { container } = view();

    expect(screen.getByText("Wrong thing.")).toBeTruthy();
    expect(container.querySelectorAll(".record-entry-inactive")).toHaveLength(1);
  });

  it("keeps the claim a revision overturned, beside the correction", () => {
    const first = addFinding(PATH, { pages: [2], claim: "Six weeks.", stamp: "s" });
    reviseFinding(PATH, first!.id, { pages: [5], claim: "Eight weeks.", stamp: "s" });
    const { container } = view();

    expect(screen.getByText("Six weeks.")).toBeTruthy();
    expect(screen.getByText("Eight weeks.")).toBeTruthy();
    expect(container.querySelectorAll(".record-entry-inactive")).toHaveLength(1);
  });

  it("says so when nothing has been established", () => {
    const { container } = view();
    expect(container.querySelector(".record-empty")).not.toBeNull();
  });
});

/**
 * 12.0: one trust line per entry, the whole answer under its claim, and the
 * way back to where it came from.
 */
describe("the record panel, 12.0", () => {
  const trusted = (currentPage = 1, extra: Partial<Parameters<typeof RecordPanel>[0]> = {}) =>
    render(
      <RecordPanel
        path={PATH}
        revision={1}
        currentPage={currentPage}
        stale={false}
        stamp="s"
        totalPages={9}
        onJumpToPage={() => {}}
        {...extra}
      />,
    );

  it("keeps the whole answer under its one-line claim, shown on request", () => {
    addFinding(PATH, {
      pages: [1],
      claim: "Eight weeks.…",
      stamp: "s",
      author: "reader",
      body: "| week | n |\n|---|---|\n| 8 | 40 |\n\nEight weeks, **unless** the site closed.",
      source: { messageId: "m7" },
    });
    const { container } = trusted();
    expect(container.querySelector(".record-body")).toBeNull();
    fireEvent.click(screen.getByText("record.showBody"));
    const body = container.querySelector(".record-body");
    expect(body, "the body renders as markdown, not as pipes").not.toBeNull();
    expect(body?.querySelector("table")).not.toBeNull();
    expect(body?.querySelector("strong")?.textContent).toBe("unless");
  });

  it("leads back to the answer an entry was kept from", () => {
    addFinding(PATH, {
      pages: [1],
      claim: "Kept.",
      stamp: "s",
      author: "reader",
      body: "Kept.",
      source: { messageId: "m7" },
    });
    const revealed: string[] = [];
    trusted(1, { onRevealMessage: (id) => revealed.push(id) });
    fireEvent.click(screen.getByLabelText("record.backToAnswer"));
    expect(revealed).toEqual(["m7"]);
  });

  it("B20: offers no way back once the answer is gone (16.0)", () => {
    addFinding(PATH, {
      pages: [1],
      claim: "Kept.",
      stamp: "s",
      author: "reader",
      body: "Kept.",
      source: { messageId: "m7" },
    });
    trusted(1, { onRevealMessage: () => {}, hasMessage: () => false });
    expect(screen.queryByLabelText("record.backToAnswer")).toBeNull();
  });

  it("says an entry was written on an earlier version of the file, and lets the reader settle it", () => {
    addFinding(PATH, { pages: [1], claim: "Old.", stamp: "older-stamp" });
    const { container, rerender } = trusted();
    expect(container.querySelector(".record-entry")?.getAttribute("data-trust")).toBe("stale");
    expect(screen.getByText("trust.stale.long")).toBeTruthy();

    fireEvent.click(screen.getByText("record.confirm"));
    // Checking it against the file that is open is what "re-check" asked for,
    // so the entry is carried forward to this version and vouched for.
    expect(getFindings(PATH)[0]?.confirmedAt).toBeTypeOf("number");
    expect(getFindings(PATH)[0]?.stamp).toBe("s");
    rerender(
      <RecordPanel
        path={PATH}
        revision={2}
        currentPage={1}
        stale={false}
        stamp="s"
        totalPages={9}
        onJumpToPage={() => {}}
      />,
    );
    expect(container.querySelector(".record-entry")?.getAttribute("data-trust")).toBe("confirmed");
    expect(screen.getByText("trust.confirmed.long")).toBeTruthy();
  });

  it("lets the reader rewrite a claim, and counts that as checking it", () => {
    addFinding(PATH, { pages: [1], claim: "Six weeks.", stamp: "s" });
    const { container } = trusted();
    expect(container.querySelector(".record-entry")?.getAttribute("data-trust")).toBe("unverified");
    fireEvent.click(screen.getByLabelText("record.editClaim"));
    const input = screen.getByLabelText("record.claimLabel") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Eight weeks." } });
    fireEvent.submit(input.closest("form")!);
    expect(getFindings(PATH)[0]?.claim).toBe("Eight weeks.");
    expect(getFindings(PATH)[0]?.confirmedAt).toBeTypeOf("number");
  });

  it("opens a claim again as it was being rewritten, and keeps it as it was until the reader saves (57.0)", () => {
    const f = addFinding(PATH, { pages: [1], claim: "Six weeks.", stamp: "s" })!;
    const field = () => screen.queryByLabelText("record.claimLabel") as HTMLInputElement | null;
    const first = trusted();
    fireEvent.click(screen.getByLabelText("record.editClaim"));
    fireEvent.change(field()!, { target: { value: "Eight we" } });
    first.unmount();
    trusted();
    expect(field()!.value).toBe("Eight we");
    expect(getFindings(PATH)[0]).toMatchObject({ claim: "Six weeks." });
    expect(getFindings(PATH)[0]!.confirmedAt).toBeUndefined();
    fireEvent.change(field()!, { target: { value: "Eight weeks." } });
    fireEvent.submit(field()!.closest("form")!);
    expect([getFindings(PATH)[0]!.claim, field(), draftOf(PATH, "claim", f.id)]).toEqual(["Eight weeks.", null, undefined]);
    fireEvent.click(screen.getByLabelText("record.editClaim"));
    fireEvent.change(field()!, { target: { value: "Nine" } });
    // Escape leaves what was typed (60.0); Cancel is what throws it away.
    fireEvent.keyDown(field()!, { key: "Escape" });
    expect(field()!.value).toBe("Nine");
    fireEvent.click(screen.getByText("common.cancel"));
    expect([field(), draftOf(PATH, "claim", f.id)]).toEqual([null, undefined]);
  });

  it("never shows a claim on a page past the end as standing", () => {
    addFinding(PATH, { pages: [999], claim: "Nowhere.", stamp: "s" });
    const { container } = trusted();
    expect(container.querySelector(".record-entry-inactive")).not.toBeNull();
    expect(screen.getByText("trust.retracted.long")).toBeTruthy();
  });
});

/**
 * 19.0: the reader's marks, in the document's ledger.
 *
 * The marks tab left the page sidebar; this section is where the whole list
 * lives now. What has to hold: the list shows what the reader wrote (or the
 * note, for a region), a row turns to its mark, and Delete deletes — the same
 * interactions the sidebar row had.
 */
describe("the record panel's marks", () => {
  it("lists the marks even when nothing has been established", () => {
    addMark(PATH, {
      page: 3,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: "the passage",
      stamp: "s",
    });
    const { container } = view();
    // And nothing above them says the record is empty (55.0: it did).
    expect(container.querySelector(".record-empty, .record-none")).toBeNull();
    expect(container.querySelectorAll(".record-mark")).toHaveLength(1);
    expect(screen.getByText("the passage")).toBeTruthy();
    expect(screen.getByText("Page 3")).toBeTruthy();
  });

  it("shows a region mark's note where it has no words", () => {
    addMark(PATH, {
      page: 4,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: "",
      note: "the figure",
      stamp: "s",
      kind: "region",
    });
    view();
    expect(screen.getByText("the figure")).toBeTruthy();
  });

  it("turns to a mark when its row is picked", () => {
    const mark = addMark(PATH, {
      page: 5,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: "somewhere later",
      stamp: "s",
    })!;
    const picked: Array<[number, string]> = [];
    render(
      <RecordPanel
        path={PATH}
        revision={1}
        currentPage={1}
        stale={false}
        onJumpToPage={() => {}}
        onSelectMark={(page, id) => picked.push([page, id])}
      />,
    );
    fireEvent.click(screen.getByText("somewhere later"));
    expect(picked).toEqual([[5, mark.id]]);
  });

  it("deletes a mark from the list", () => {
    addMark(PATH, {
      page: 3,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: "delete me",
      stamp: "s",
    });
    const { container, rerender } = view();
    fireEvent.click(screen.getByLabelText("marks.delete"));
    expect(getMarks(PATH)).toHaveLength(0);
    // The store notifies; the panel re-reads on the next revision — which is
    // what the app's own subscription to the mark store bumps.
    rerender(
      <RecordPanel
        path={PATH}
        revision={2}
        currentPage={1}
        stale={false}
        onJumpToPage={() => {}}
      />,
    );
    expect(container.querySelectorAll(".record-mark")).toHaveLength(0);
  });

  it("says when the marks were made against an earlier version of the file", () => {
    addMark(PATH, {
      page: 3,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: "old ink",
      stamp: "older-stamp",
    });
    const { container } = render(
      <RecordPanel
        path={PATH}
        revision={1}
        currentPage={1}
        stale={false}
        stamp="s"
        onJumpToPage={() => {}}
      />,
    );
    expect(container.querySelector(".record-marks .mark-stale-note")).not.toBeNull();
    expect(screen.getByText("marks.staleFile")).toBeTruthy();
    expect(container.querySelector(".record-mark-unplaced")?.textContent).toContain("old ink");
  });
});
