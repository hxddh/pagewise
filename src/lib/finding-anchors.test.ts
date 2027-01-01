import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

/** What `page_text_items` answers per page: runs, an empty page, or an error. */
let pages: Record<number, TextItemRect[] | Error> = {};
vi.mock("./pdf", () => ({
  pageTextItems: async (_path: string, page: number) => {
    const answer = pages[page];
    if (answer instanceof Error) throw answer;
    return answer ?? [];
  },
}));

import { docCache } from "./doc-cache";
import { cachedPlacement, clearFindingAnchors, placeFinding, prewarmPlacements } from "./finding-anchors";
import { ocrTextReplaced } from "./ocr/ocr-events";
import type { Finding } from "./finding-store";

const PATH = "/docs/scan.pdf";
const run = (text: string): TextItemRect => ({
  text,
  rect: { x: 72, y: 700, width: 400, height: 12 },
});
const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "f1",
  pages: [1],
  claim: "Revenue fell.",
  evidence: "revenue fell by twelve percent",
  createdAt: 1,
  stamp: "s",
  ...over,
});

beforeEach(() => {
  pages = {};
  clearFindingAnchors();
});

/**
 * The four answers a page can give about a quote — and the two that were one.
 *
 * Until 12.0 a page with no text layer and a page whose runs failed to load
 * were both an empty list, and an empty list made every quote "absent". The
 * review ran a scanned page through this and got "this wording is not on the
 * page it cites" for a citation nothing had been able to check.
 */
describe("placeFinding", () => {
  it("locates a quote on the page it cites", async () => {
    pages = { 1: [run("Revenue fell by twelve percent.")] };
    const out = await placeFinding(PATH, finding());
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.anchor.page).toBe(1);
  });

  it("says absent only when the page has text and the quote is not in it", async () => {
    pages = { 1: [run("Costs were flat.")] };
    expect((await placeFinding(PATH, finding())).status).toBe("absent");
  });

  it("says unreadable for a page with no text layer", async () => {
    pages = { 1: [] };
    expect((await placeFinding(PATH, finding())).status).toBe("unreadable");
  });

  it("says unreadable when the runs could not be read at all", async () => {
    pages = { 1: new Error("IPC failed") };
    expect((await placeFinding(PATH, finding())).status).toBe("unreadable");
  });

  it("withholds absent when any cited page could not be checked", async () => {
    // Absent from page 1, which has text; unreadable on page 2. One page the
    // app could not look at is enough not to accuse.
    pages = { 1: [run("Costs were flat.")], 2: [] };
    expect((await placeFinding(PATH, finding({ pages: [1, 2] }))).status).toBe("unreadable");
  });

  it("says uncheckable when there is nothing to look for", async () => {
    pages = { 1: [] };
    expect((await placeFinding(PATH, finding({ evidence: "" }))).status).toBe("uncheckable");
    expect((await placeFinding(PATH, finding({ evidence: "abc" }))).status).toBe("uncheckable");
  });

  it("remembers the last placement so a synchronous caller can read it", async () => {
    expect(cachedPlacement(PATH, "f1")).toBeNull();
    pages = { 1: [run("Revenue fell by twelve percent.")] };
    await placeFinding(PATH, finding());
    expect(cachedPlacement(PATH, "f1")?.status).toBe("located");
    clearFindingAnchors(PATH);
    expect(cachedPlacement(PATH, "f1")).toBeNull();
  });

  it("does not make a transient failure permanent", async () => {
    pages = { 1: new Error("IPC failed") };
    expect((await placeFinding(PATH, finding())).status).toBe("unreadable");
    pages = { 1: [run("Revenue fell by twelve percent.")] };
    expect((await placeFinding(PATH, finding())).status).toBe("located");
  });
});

/** Opening a record of 500 findings judged every one again, in one task of 1.2 s (60.0). */
describe("a finding already judged", () => {
  const words = "Revenue fell by twelve percent.";
  const pdf = (over = {}) => docCache.set({ path: PATH, kind: "pdf", stamp: "s", totalPages: 2, pages: [{ page: 1, text: words }], ...over } as never);

  it("is not judged again while its words and its page stay as they were", async () => {
    pages = { 1: [run(words)] };
    const first = await placeFinding(PATH, finding());
    // The store hands out a new object for the same finding.
    expect(await placeFinding(PATH, finding())).toBe(first);
  });

  it("is judged again when its claim, its value, its quote or its pages change", async () => {
    pages = { 1: [run(words)], 2: [run("Costs were flat.")] };
    for (const over of [{ claim: "Revenue fell by 15 percent." }, { value: "15%" }, { evidence: "costs were flat all year" }, { pages: [2] }]) {
      const first = await placeFinding(PATH, finding());
      expect(await placeFinding(PATH, finding(over))).not.toBe(first);
    }
    expect((await placeFinding(PATH, finding({ pages: [2] }))).status).toBe("absent");
  });

  it("is judged again once OCR replaces the page's words, or the file is read again", async () => {
    for (const replaced of [() => ocrTextReplaced(PATH), () => clearFindingAnchors(PATH)]) {
      pages = { 1: [run("Costs were flat.")] };
      clearFindingAnchors();
      expect((await placeFinding(PATH, finding())).status).toBe("absent");
      pages = { 1: [run(words)] };
      replaced();
      expect((await placeFinding(PATH, finding())).status).toBe("located");
    }
  });

  it("does not keep a verdict that was being worked out while the page's words were replaced", async () => {
    pages = { 1: [run("Costs were flat.")] };
    const before = placeFinding(PATH, finding());
    await Promise.resolve();
    pages = { 1: [run(words)] };
    ocrTextReplaced(PATH);
    await before;
    expect((await placeFinding(PATH, finding())).status).toBe("located");
  });

  it("is judged again when its words are struck out after it was placed", async () => {
    pages = { 1: [run(words)] };
    pdf();
    const first = await placeFinding(PATH, finding({ claim: words }));
    expect(first.status).toBe("located");
    pdf({ annotations: [{ page: 1, subtype: "StrikeOut", quoted: words }] });
    expect(await placeFinding(PATH, finding({ claim: words }))).not.toBe(first);
    docCache.clear();
  });

  it("lets the window have its turn while many are judged", async () => {
    pages = { 1: [run(words)] };
    await placeFinding(PATH, finding());
    let ms = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (ms += 5));
    let turns = 0;
    const tick = setInterval(() => (turns += 1), 0);
    await prewarmPlacements(PATH, Array.from({ length: 40 }, (_, i) => finding({ id: `n${i}` })));
    clearInterval(tick);
    clock.mockRestore();
    expect(turns).toBeGreaterThan(5);
  });
});
