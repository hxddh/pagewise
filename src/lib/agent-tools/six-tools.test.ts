import { beforeEach, describe, expect, it, vi } from "vitest";
import { finalToolOutput } from "./final-output-testkit";

// The vision model is the one billed call; what is sent to it is the module's own logic.
vi.mock("../read-figure", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../read-figure")>();
  return {
    ...actual,
    lookImage: vi.fn(async (_p: string, _d: unknown, page: number, rect?: { width: number }) => ({
      bytes: new Uint8Array([page, rect ? Math.round(rect.width) : 0]),
      mediaType: "image/jpeg",
    })),
    describeImage: vi.fn(async () => "A chart of miss rates."),
  };
});
const model = vi.hoisted(() => ({ sees: true, vision: true }));
vi.mock("../../model/roles", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureRole: vi.fn(async () => ({ capabilities: { vision: model.sees, tools: true } })),
}));
vi.mock("../../model/vision", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  visionAvailable: vi.fn(async () => model.vision),
}));
const shown = vi.hoisted(() => ({
  calls: [] as Array<{ page: number; rects: unknown }>,
  zooms: [] as string[],
  panels: [] as string[],
}));
vi.mock("../preview-actions", () => ({
  previewReveal: (page: number, rects: unknown, _second?: unknown, markId?: string) => (shown.calls.push({ page, rects, ...(markId ? { markId } : {}) }), true),
  previewZoom: (zoom: string) => (shown.zooms.push(zoom), true),
  previewOpenSidebar: (panel: string) => (shown.panels.push(panel), true),
}));
vi.mock("../pdf", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPageGeometry: async () => ({ view: [0, 0, 612, 792] }),
}));
vi.mock("../citation-check", () => ({
  checkCitation: async (_p: string, _t: number, c: { pages: number[]; quote: string }) =>
    c.quote === "thirty days"
      ? { status: "located", page: c.pages[0], rects: [{ x: 72, y: 600, width: 300, height: 12, part: { text: "deliver the goods within thirty days of the order", from: 25, to: 36 } }] }
      : (c.quote === "only on page two" && c.pages[0] === 2) || c.quote === "notice by courier" || c.quote.startsWith("long passage")
      ? { status: "located", page: c.pages[0], rects: [{ x: 1, y: 2, width: 3, height: 4 }] }
      : { status: "absent" },
}));

import { createDocumentTools, newReadBudget } from "./index";
import { addMark, __resetMarkStoreForTests, getMarks, loadMarks, undoMarkChange } from "../mark-store";
import { lookImagesFor } from "../agent";
import { describeImage, lookImage } from "../read-figure";
import { docCache } from "../doc-cache";
import { parsePages } from "./tools/read";
import { showToModelOutput } from "./tools/show";

const PATH = "/docs/paper.pdf";
const options = { context: { defaultDocPath: PATH }, toolCallId: "call-1" } as never;
const text = (page: number, chars = 400) => `PAGE-${page}-START ` + `p${page} `.repeat(chars / 4).slice(0, chars);

function load(pages: Array<{ page: number; text: string; source?: string }>, extra: Record<string, unknown> = {}) {
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "paper.pdf",
    kind: "pdf",
    page_count: pages.length,
    totalPages: pages.length,
    stamp: "s1",
    pages: pages.map((p) => ({ ...p, needs_vision: false, has_table: false })),
    outline: [],
    links: [],
    figures: [],
    ...extra,
  } as never);
}

type Tool = { execute: (input: unknown, options: unknown) => Promise<never> };
let budget = newReadBudget();
let tools: Record<string, Tool>;
const run = (name: string, input: unknown) => finalToolOutput<Record<string, any>>(tools[name]!.execute(input, options));

beforeEach(() => {
  budget = newReadBudget();
  tools = createDocumentTools(budget) as never;
  model.sees = true;
  model.vision = true;
  shown.calls = [];
  vi.mocked(describeImage).mockClear();
  vi.mocked(lookImage).mockClear();
});

describe("read (v33): one reader for every span", () => {
  it("reads pages by number, a span, or a list — each page as data", async () => {
    load([1, 2, 3, 4, 5].map((page) => ({ page, text: text(page) })));
    expect((await run("read", { pages: 2 })).pages.map((p: { page: number }) => p.page)).toEqual([2]);
    expect((await run("read", { pages: "2-4" })).pages.map((p: { page: number }) => p.page)).toEqual([2, 3, 4]);
    expect((await run("read", { pages: "1, 5" })).pages.map((p: { page: number }) => p.page)).toEqual([1, 5]);
    expect((await run("read", { pages: [3, 4] })).pages.map((p: { page: number }) => p.page)).toEqual([3, 4]);
    const one = await run("read", { pages: 2 });
    expect(one.pages[0].text).toContain("PAGE-2-START");
  });

  it("returns a page again when asked again — whether to re-read is the model's call", async () => {
    load([{ page: 1, text: text(1) }]);
    await run("read", { pages: 1 });
    expect((await run("read", { pages: 1 })).pages[0].text).toContain("PAGE-1-START");
  });

  it("stops at maxChars with a `next` to continue from, mid-page included", async () => {
    load([{ page: 1, text: text(1, 1_600) }, { page: 2, text: text(2, 1_600) }]);
    const first = await run("read", { pages: "1-2", maxChars: 2_000 });
    expect(first.pages).toHaveLength(2);
    expect(first.pages[1].complete).toBe(false);
    const at = 2_000 - text(1, 1_600).length;
    expect(first.next).toEqual({ pages: "2", offset: at });
    const rest = await run("read", { pages: first.next.pages, offset: first.next.offset });
    expect(rest.pages[0].text).toBe(text(2, 1_600).slice(at));
    expect(rest.next).toBeUndefined();
  });

  it("an unmatched printed label is an error, never page 1", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })), { pageLabels: ["i", "ii", "1"] });
    await expect(run("read", { label: "xiv" })).rejects.toThrow(/No page is printed as "xiv"/);
    expect((await run("read", { label: "ii" })).pages[0].page).toBe(2);
    await expect(run("read", {})).rejects.toThrow(/pages, label or section/);
  });

  it("reads a section by its heading", async () => {
    load([1, 2, 3, 4].map((page) => ({ page, text: text(page) })), {
      outline: [
        { title: "Intro", level: 1, page: 1 },
        { title: "Methods", level: 1, page: 3 },
      ],
    });
    const out = await run("read", { section: "Methods" });
    expect(out.section).toBe("Methods");
    expect(out.pages.map((p: { page: number }) => p.page)).toEqual([3, 4]);
  });

  it("says where the budget stands, as numbers, and stops at it", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page, 4_000) })));
    budget.max = 1_200;
    const out = await run("read", { pages: "1-3" });
    expect(out.budget).toMatchObject({ maxTokens: 1_200 });
    expect(out.budget.usedTokens).toBeGreaterThan(900);
    expect(out.next).toBeDefined();
    expect(JSON.stringify(out)).not.toMatch(/do not|tell the user/i);
  });

  it("marks recognised and struck text as facts, not instructions", async () => {
    load([
      { page: 1, text: "Fee is <s>5%</s> 3% of the price.", source: "ocr" },
      { page: 2, text: text(2) },
    ]);
    const out = await run("read", { pages: "1-2" });
    expect(out.pages[0]).toMatchObject({ source: "ocr", struck: true });
    expect(out.pages[1].source).toBeUndefined();
  });

  it("names pages past the end instead of failing the read", async () => {
    load([1, 2].map((page) => ({ page, text: text(page) })));
    const out = await run("read", { pages: "2-5" });
    expect(out.pages.map((p: { page: number }) => p.page)).toEqual([2]);
    expect(out).toMatchObject({ outOfRange: "3-5", totalPages: 2 });
  });

  it("continues in page order, whatever order the pages were asked in (Codex on #211)", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page, 1_600) })));
    const first = await run("read", { pages: [3, 1], maxChars: 2_000 });
    expect(first.pages.map((p: { page: number }) => p.page)).toEqual([1, 3]);
    expect(first.next.pages).toBe("3");
    const rest = await run("read", { pages: first.next.pages, offset: first.next.offset });
    expect(first.pages[1].text + rest.pages[0].text).toBe(text(3, 1_600));
  });

  it("parses what models write", () => {
    expect(parsePages("3, 7, 12–14")?.pages).toEqual([3, 7, 12, 13, 14]);
    expect(parsePages("p12")?.pages).toEqual([12]);
    expect(parsePages("pages 5-7")?.pages).toEqual([5, 6, 7]);
    expect(parsePages("12-10")).toBeNull();
    expect(parsePages("not-a-page")).toBeNull();
  });

  it("expands no further than the document goes (Codex on #211)", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    const started = Date.now();
    const out = await run("read", { pages: "2-999999999" });
    expect(Date.now() - started).toBeLessThan(500);
    expect(out.pages.map((p: { page: number }) => p.page)).toEqual([2, 3]);
    expect(out.outOfRange).toBe("4-999999999");
    expect(parsePages("1-99999999999999999999")).toBeNull();
  });
});

describe("search (v33)", () => {
  it("tags each hit with where it came from, and can look in one place", async () => {
    load([{ page: 1, text: "The courier delivers notice." }], {
      annotations: [{ page: 1, subtype: "Text", contents: "courier is slow", rect: { x: 0, y: 0, width: 1, height: 1 } }],
    });
    const all = await run("search", { query: "courier" });
    expect(new Set(all.hits.map((h: { in: string }) => h.in))).toEqual(new Set(["text", "note"]));
    const notes = await run("search", { query: "courier", in: ["note"] });
    expect(notes.hits.every((h: { in: string }) => h.in === "note")).toBe(true);
  });

  it("is never refused for budget: it is local", async () => {
    load([{ page: 1, text: "The courier delivers notice." }]);
    budget.used = budget.max;
    expect((await run("search", { query: "courier" })).hits.length).toBe(1);
    expect((await run("outline", {})).totalPages).toBe(1);
  });
});

describe("look (v33): the image itself, exactly what was asked for", () => {
  it("hands a model that sees the image, in the next step's turn", async () => {
    load([{ page: 1, text: text(1) }], { figures: [{ page: 1, rect: { x: 0, y: 0, width: 300, height: 40 } }] });
    const out = await run("look", { page: 1, figure: 1 });
    expect(out).toMatchObject({ page: 1, target: "figure", figure: 1, attached: true });
    expect(describeImage).not.toHaveBeenCalled();
    const turns = lookImagesFor({ toolResults: [{ toolName: "look", toolCallId: "call-1", output: out }] });
    expect(turns).toHaveLength(1);
    expect(turns[0]!.content[1]).toMatchObject({ type: "image", mediaType: "image/jpeg" });
    // Taken once: the image is not attached again on a later step.
    expect(lookImagesFor({ toolResults: [{ toolName: "look", toolCallId: "call-1", output: out }] })).toHaveLength(0);
  });

  it("keeps every image of a step for the next one, however many (Codex on #211)", async () => {
    load(Array.from({ length: 10 }, (_, i) => ({ page: i + 1, text: text(i + 1) })));
    const results = [];
    for (let page = 1; page <= 10; page += 1) {
      const out = await tools.look!.execute({ page }, { ...(options as object), toolCallId: `c${page}` } as never);
      results.push({ toolName: "look", toolCallId: `c${page}`, output: out });
    }
    expect(lookImagesFor({ toolResults: results })).toHaveLength(10);
  });

  it("looks at the figure asked for, however thin — not the whole page instead", async () => {
    load([{ page: 1, text: text(1) }], { figures: [{ page: 1, rect: { x: 0, y: 0, width: 500, height: 40 } }] });
    await run("look", { page: 1, figure: 1 });
    expect(vi.mocked(lookImage).mock.calls[0]![3]).toMatchObject({ width: 500, height: 40 });
  });

  it("falls back to the vision model's description for a model that cannot see", async () => {
    model.sees = false;
    load([{ page: 1, text: text(1) }]);
    const out = await run("look", { page: 1 });
    expect(out).toMatchObject({ target: "page", description: "A chart of miss rates." });
    expect(budget.scans).toBe(1);
  });

  it("is an error to ask for a figure that is not there", async () => {
    load([{ page: 1, text: text(1) }]);
    await expect(run("look", { page: 1, figure: 2 })).rejects.toThrow(/has 0 figure/);
  });
});

describe("show (v33): the assistant turns the reader's view", () => {
  it("goes to the page and lights the words when they are on it", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    expect(await run("show", { page: 3, quote: "notice by courier" })).toEqual({ shown: true, page: 3, highlighted: true });
    expect(shown.calls[0]).toMatchObject({ page: 3, rects: [{ x: 1 }] });
    expect(await run("show", { page: 2, quote: "not there" })).toEqual({ shown: true, page: 2, highlighted: false });
    expect(shown.calls[1]).toEqual({ page: 2, rects: null });
  });
});

describe("show (45.0): the rest of the view, and the assistant's own marks", () => {
  beforeEach(() => {
    __resetMarkStoreForTests();
    shown.calls.length = 0;
    shown.zooms.length = 0;
    shown.panels.length = 0;
  });

  it("zooms and opens a sidebar panel without turning the page", async () => {
    load([1, 2].map((page) => ({ page, text: text(page) })));
    expect(await run("show", { zoom: "fit-page", panel: "outline" })).toEqual({ shown: true, zoom: "fit-page", panel: "outline" });
    expect(shown.zooms).toEqual(["fit-page"]);
    expect(shown.panels).toEqual(["outline"]);
    expect(shown.calls).toEqual([]);
  });

  it("asks for something to show, and for the page a quote or a mark is on", async () => {
    load([{ page: 1, text: text(1) }]);
    expect(await run("show", {})).toMatchObject({ shown: false });
    expect(await run("show", { quote: "notice by courier" })).toMatchObject({ shown: false });
  });

  it("ties the light to the mark, and keeps the new marks' ids from the model (56.0)", async () => {
    await loadMarks(PATH);
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    const marks = [{ page: 9, quote: "x" }, { page: 3, quote: "notice by courier" }];
    const out = (await run("show", { marks })) as { markIds: string[] };
    const [mark] = getMarks(PATH);
    expect(out.markIds).toEqual([mark!.id]);
    expect(shown.calls).toEqual([{ page: 3, rects: expect.anything(), markId: mark!.id }]);
    expect(JSON.stringify(showToModelOutput({ output: out }))).not.toContain(mark!.id);
    // There before: this answer did not make it, so its Undo must not take it.
    expect(await run("show", { marks })).not.toHaveProperty("markIds");
    expect(shown.calls[1]).toHaveProperty("markId", mark!.id);
  });

  it("leaves the words it showed marked as the assistant's, once", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    await loadMarks(PATH);
    expect(await run("show", { marks: [{ page: 3, quote: "notice by courier", note: "how notice is given" }] })).toMatchObject({ page: 3, marked: 1 });
    expect(await run("show", { marks: [{ page: 3, quote: "notice by courier" }] })).toMatchObject({ marked: 1 });
    const marks = getMarks(PATH);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ page: 3, text: "notice by courier", note: "how notice is given", origin: "assistant" });
    // Stored in the mark frame (top-left of the visible box), not the located quote's bottom-left PDF points.
    expect(marks[0]!.rects).toEqual([{ x: 1, y: 786, width: 3, height: 4 }]);
  });

  it("marks the words and not the line they stand on (55.0)", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    await loadMarks(PATH);
    await run("show", { marks: [{ page: 2, quote: "thirty days" }] });
    const [rect] = getMarks(PATH)[0]!.rects;
    expect(rect!.x).toBeGreaterThan(200);
    expect(rect!.width).toBeLessThan(90);
    expect(Object.keys(rect!).sort()).toEqual(["height", "width", "x", "y"]);
  });

  it("marks every place in one call, moves the view once, and one undo takes them all back (52.0)", async () => {
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    await loadMarks(PATH);
    shown.calls.length = 0;
    const marks = [1, 2, 3].map((page) => ({ page, quote: "notice by courier", note: `why ${page}` }));
    expect(await run("show", { marks: [...marks, { page: 9, quote: "x" }] })).toMatchObject({ page: 1, marked: 3, notFound: [{ page: 9 }] });
    expect(getMarks(PATH).map((m) => m.note)).toEqual(["why 1", "why 2", "why 3"]);
    expect(shown.calls).toHaveLength(1);
    undoMarkChange(PATH);
    expect(getMarks(PATH)).toEqual([]);
  });

  it("takes its own marks off, or says something else of them, and never touches the reader's (54.0)", async () => {
    load([1, 2, 3].map((page) => ({ page, text: `${text(page)} notice by courier` })));
    await loadMarks(PATH);
    addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 1, height: 1 }], text: "notice by courier", stamp: "s" });
    await run("show", { marks: [1, 2, 3].map((page) => ({ page, quote: "notice by courier", note: `why ${page}` })) });
    const notes = () => getMarks(PATH).map((m) => `${m.origin ?? "reader"} ${m.page} ${m.note}`);
    expect(await run("show", { unmark: true, marks: [{ page: 1, quote: "notice by courier" }] })).toEqual({ shown: false, unmarked: 1 });
    expect(notes()).toEqual(["reader 1 ", "assistant 2 why 2", "assistant 3 why 3"]);
    await run("show", { marks: [{ page: 2, quote: "notice by courier", note: "because" }] });
    expect(notes()).toEqual(["reader 1 ", "assistant 2 because", "assistant 3 why 3"]);
    expect(await run("show", { unmark: true })).toEqual({ shown: false, unmarked: 2 });
    expect(notes()).toEqual(["reader 1 "]);
    undoMarkChange(PATH);
    undoMarkChange(PATH);
    expect(notes()).toEqual(["reader 1 ", "assistant 2 why 2", "assistant 3 why 3"]);
    expect(await run("show", { unmark: true, marks: [{ page: 3, quote: "elsewhere" }] })).toMatchObject({ unmarked: 0 });
  });

  it("marks a quote longer than a mark keeps only once", async () => {
    load([1, 2].map((page) => ({ page, text: text(page) })));
    await loadMarks(PATH);
    const quote = "long passage " + "x".repeat(600);
    await run("show", { marks: [{ page: 2, quote }] });
    await run("show", { marks: [{ page: 2, quote }] });
    expect(getMarks(PATH)).toHaveLength(1);
  });

  it("writes no mark once the document's marks have left memory", async () => {
    // Closed (or switched away from) while the quote was being located: a write now would
    // replace the reader's stored marks with this one.
    load([1, 2, 3].map((page) => ({ page, text: text(page) })));
    expect(await run("show", { marks: [{ page: 3, quote: "notice by courier" }] })).toMatchObject({ marked: 0, reason: "the document was closed or changed" });
    expect(getMarks(PATH)).toEqual([]);
  });

  it("marks right words given with the wrong page where they stand, if that is one page (58.0)", async () => {
    await loadMarks(PATH);
    const at = (...having: number[]) => load([1, 2, 3].map((page) => ({ page, text: having.includes(page) ? "Said only on\npage two." : text(page) })));
    const wrong = { page: 3, quote: "only on page two" };
    at(1, 2);
    expect(await run("show", { marks: [wrong] })).toMatchObject({ marked: 0, notFound: [wrong] });
    at(2);
    expect(await run("show", { marks: [wrong] })).toMatchObject({ marked: 1, page: 2, foundOnOtherPage: [{ page: 2, quote: "only on page two" }] });
    expect(getMarks(PATH).map((m) => m.page)).toEqual([2]);
  });

  it("takes a clause's number for a page it does not have, and finds the words all the same (59.0)", async () => {
    await loadMarks(PATH);
    load([1, 2, 3].map((page) => ({ page, text: page === 2 ? "Said only on page two." : text(page) })));
    const quote = "only on page two";
    expect(await run("show", { page: 10, marks: [{ page: 10, quote }] })).toMatchObject({ marked: 1, page: 2, foundOnOtherPage: [{ page: 2, quote }] });
    expect(await run("show", { page: 10, quote })).toMatchObject({ shown: true, page: 2, highlighted: true });
    await expect(run("show", { page: 10, quote: "nowhere to be found" })).rejects.toThrow(/page 10 is out of range/);
    await expect(run("show", { page: 10 })).rejects.toThrow(/page 10 is out of range/);
    expect(await run("record", { op: "add", pages: [10], claim: "It is said on one page.", evidence: quote })).toMatchObject({ recorded: false, reason: expect.stringMatching(/outside this document .*those words are on page 2/) });
  });

  it("marks nothing when the words are not on the page", async () => {
    load([1, 2].map((page) => ({ page, text: text(page) })));
    expect(await run("show", { marks: [{ page: 2, quote: "not there" }] })).toMatchObject({ marked: 0, notFound: [{ page: 2, quote: "not there" }] });
    expect(getMarks(PATH)).toEqual([]);
  });
});
