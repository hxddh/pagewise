import { describe, expect, it } from "vitest";
import { activeHeadingIndex, headingAt, headingOrder, preferAuthoredOutline, usableOutline } from "./outline-nav";
import type { DocHeading } from "./types";

const outline: DocHeading[] = [
  { title: "1 Topologische Grundbegriffe", page: 6, level: 1 },
  { title: "1.2 Metrische Räume", page: 10, level: 1 },
  { title: "1.3 Stetigkeit", page: 13, level: 1 },
];

describe("activeHeadingIndex", () => {
  it("marks the section the page falls inside, not the next one", () => {
    expect(activeHeadingIndex(outline, 6)).toBe(0);
    expect(activeHeadingIndex(outline, 9)).toBe(0);
    expect(activeHeadingIndex(outline, 10)).toBe(1);
    expect(activeHeadingIndex(outline, 12)).toBe(1);
  });

  it("keeps the last section active through the end of the document", () => {
    expect(activeHeadingIndex(outline, 13)).toBe(2);
    expect(activeHeadingIndex(outline, 117)).toBe(2);
  });

  it("marks nothing active on a cover page that precedes every heading", () => {
    expect(activeHeadingIndex(outline, 1)).toBe(-1);
    expect(activeHeadingIndex(outline, 5)).toBe(-1);
  });

  it("has no active entry when there is no outline", () => {
    expect(activeHeadingIndex([], 3)).toBe(-1);
  });

  it("handles non-monotonic bookmarks without hiding later chapters", () => {
    const messy: DocHeading[] = [
      { title: "Cover", page: 1, level: 1 },
      { title: "Errata", page: 99, level: 1 },
      { title: "Chapter 1", page: 2, level: 1 },
      { title: "Chapter 2", page: 10, level: 1 },
    ];
    expect(activeHeadingIndex(messy, 5)).toBe(2);
    expect(activeHeadingIndex(messy, 12)).toBe(3);
  });
});

describe("which of a page's sections the reader is in (55.0)", () => {
  const h = (title: string, page: number): DocHeading => ({ title, page, level: 1 });
  const [a, b, c, d] = [h("3. Fees", 4), h("4. Term", 5), h("4.1 Start", 5), h("4.2 End", 5)];
  const doc = [a, b, c, d];
  const at = (tops: Array<[DocHeading, number]>, page: number, fraction: number) => doc[headingAt(headingOrder(doc, new Map(tops)), page, fraction)]?.title;
  const known: Array<[DocHeading, number]> = [[a, 0.5], [b, 0.4], [c, 0.5], [d, 0.8]];

  it("is the last one at or above where they read, and the page before's until the first", () => {
    expect([0, 0.39, 0.4, 0.6, 0.8, 1].map((y) => at(known, 5, y))).toEqual(["3. Fees", "3. Fees", "4. Term", "4.1 Start", "4.2 End", "4.2 End"]);
    // Every section of a page behind the reader is: the last is the one that runs on.
    expect(at(known, 6, 0)).toBe("4.2 End");
    expect(at(known, 4, 0.2)).toBeUndefined();
  });

  it("begins the page with its first heading when none of them can be found (49.0), and ends it with its last", () => {
    expect([0, 0.9].map((y) => at([], 5, y))).toEqual(["4. Term", "4. Term"]);
    expect(at([], 6, 0)).toBe("4.2 End");
  });

  it("goes by those that were found when one was not", () => {
    expect([0.1, 0.6].map((y) => at([[c, 0.5]], 5, y))).toEqual(["4. Term", "4.1 Start"]);
    expect([0.1, 0.45, 0.9].map((y) => at([[b, 0.4], [d, 0.8]], 5, y))).toEqual(["3. Fees", "4. Term", "4.2 End"]);
  });
});

describe("usableOutline", () => {
  it("drops entries that would render as an empty row", () => {
    const messy: DocHeading[] = [
      { title: "Vorwort", page: 2, level: 1 },
      { title: "   ", page: 3, level: 1 },
    ];
    expect(usableOutline(messy, 10).map((h) => h.title)).toEqual(["Vorwort"]);
  });

  it("drops entries pointing outside the document", () => {
    const messy: DocHeading[] = [
      { title: "Real", page: 4, level: 1 },
      { title: "Past the end", page: 999, level: 1 },
      { title: "Before the start", page: 0, level: 1 },
      { title: "Fractional", page: 2.5, level: 1 },
    ];
    expect(usableOutline(messy, 10).map((h) => h.title)).toEqual(["Real"]);
  });

  it("keeps every entry when the page count is unknown", () => {
    const headings: DocHeading[] = [{ title: "Real", page: 400, level: 1 }];
    expect(usableOutline(headings, 0)).toHaveLength(1);
  });

  it("treats a document with no outline as empty rather than throwing", () => {
    expect(usableOutline(undefined, 10)).toEqual([]);
  });
});

describe("preferAuthoredOutline", () => {
  const authored: DocHeading[] = [{ title: "Chapter One", page: 3, level: 1 }];
  const synthesized: DocHeading[] = [{ title: "1 Chapter One", page: 3, level: 1 }];

  const structure: DocHeading[] = [{ title: "Chapter One", page: 3, level: 1 }];

  it("uses the document's own bookmarks when it has them", () => {
    // The model is shown these titles; a section read must resolve against the
    // same list or its own quote comes back as "no such section".
    expect(preferAuthoredOutline(authored, structure, synthesized)).toBe(authored);
  });

  it("takes the document's tagged headings over a guess at its headings", () => {
    // A tagged PDF marks its own H1..H6. That is the document's answer; the
    // synthesized list is markdown recovered from font sizes.
    expect(preferAuthoredOutline([], structure, synthesized)).toBe(structure);
  });

  it("falls back to recovered headings when the document says nothing", () => {
    // Most documents. Neither bookmarks nor tags, so a guess is all there is.
    expect(preferAuthoredOutline([], [], synthesized)).toBe(synthesized);
  });

  it("yields nothing when the document has none of the three", () => {
    expect(preferAuthoredOutline([], [], [])).toEqual([]);
  });
});
