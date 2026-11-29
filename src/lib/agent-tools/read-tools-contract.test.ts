import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";


// `describeFigure` is the one part of the figure path that calls the vision
// model and bills for it; everything else (which figures a page offers) is the
// module's own logic and stays real.
vi.mock("../read-figure", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../read-figure")>();
  return { ...actual, describeFigure: vi.fn(async () => "A chart of miss rates.") };
});

// A scan model that can see, unless a test says otherwise (22.0's gate on
// read_figure reads the settings, which this runtime has none of).
const vision = vi.hoisted(() => ({ available: true }));
vi.mock("../settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../settings")>();
  return { ...actual, visionModelAvailable: vi.fn(async () => vision.available) };
});

// Indexing stays real by default. The blank-page block below replaces it with
// "already recognised, nothing found": a test runtime has no OCR, so a blank
// page here would otherwise read as an index failure, not as blank.
vi.mock("../../document/index-queue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../document/index-queue")>();
  return { ...actual, ensurePageIndexed: vi.fn(actual.ensurePageIndexed) };
});

import { asSchema } from "ai";
import { ensurePageIndexed } from "../../document/index-queue";
import { createDocumentTools, newReadBudget } from "./index";
import type { ReadBudget } from "./reading";
import {
  ALREADY_DESCRIBED_NOTE,
  ALREADY_READ_NOTE,
  BUDGET_NOTE,
  DEFAULT_PAGE_MAX_CHARS,
  EMPTY_PAGE_NOTE,
  FIGURE_LIMIT_NOTE,
  NO_VISION_NOTE,
  STRUCK_NOTE,
} from "./reading";
import { describeFigure } from "../read-figure";
import { docCache } from "../doc-cache";

const PATH = "/docs/paper.pdf";
const options = { context: { defaultDocPath: PATH } } as never;

/** Distinct, countable text per page, so an off-by-one is visible in the result. */
const pageText = (page: number, chars = 400) =>
  `PAGE-${page}-START ` + `p${page} `.repeat(Math.ceil(chars / 4)).slice(0, chars);

function loadDoc(
  pages: Array<{ page: number; text: string }>,
  pageLabels?: string[],
  annotations?: unknown[],
  figures?: unknown[],
) {
  // Clear first. `docCache.set` MERGES page text on reload — reopening the same
  // path keeps whatever text is longer — so without this a 12,000-character
  // page from one block survives into the next and silently changes what the
  // tools under test are reading. It cost two false failures here already.
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "paper.pdf",
    kind: "pdf",
    page_count: pages.length,
    totalPages: pages.length,
    stamp: "stamp-1",
    pages: pages.map((p) => ({ ...p, needs_vision: false, has_table: false })),
    outline: [],
    links: [],
    figures: figures ?? [],
    pageLabels,
    annotations,
  } as never);
}

type Tool = { execute: (input: unknown, options: unknown) => Promise<never> };
type Tools = Record<string, Tool & { inputSchema: unknown }>;

/**
 * Whether a tool's schema accepts this input, through the same `validate` the
 * SDK runs before executing a call — the schema is a `jsonSchema()` wrapper
 * since `compactToolSchemas`, so there is no `safeParse` to reach for.
 */
async function schemaAccepts(schema: unknown, value: unknown): Promise<boolean> {
  const result = await asSchema(schema as never).validate?.(value);
  return result?.success ?? false;
}

function tools(budget: ReadBudget = newReadBudget()) {
  return { budget, t: createDocumentTools(budget) as never as Tools };
}

beforeEach(() => {
  loadDoc([1, 2, 3, 4, 5].map((page) => ({ page, text: pageText(page) })));
});

/**
 * What the reading tools promise the model.
 *
 * These six tools had no tests of their own: `src/lib/agent-tools/tools/` held
 * eight modules and zero test files, and `read_pdf_range` had no test naming it
 * at all. What coverage existed tested the helpers AROUND them —
 * `collectReadPages` reads a tool call's *input*, never its output — so every
 * one of the semantics below could have changed without a red test.
 *
 * They are the ones that drift silently, because a model does not complain: an
 * off-by-one in a page number reads as the assistant misunderstanding the
 * document, a broken `nextOffset` reads as a long page being mysteriously
 * incomplete, and a budget that stops refusing reads shows up on a bill.
 */
describe("read tool contract: page numbers are 1-based", () => {
  it("reads the page the model asked for, not its neighbour", async () => {
    // The single assertion an off-by-one cannot survive. Page text is stamped
    // with its own number so a shift of one is visible rather than plausible.
    const { t } = tools();
    for (const page of [1, 3, 5]) {
      const out = (await t.read_pdf_page!.execute({ page }, options)) as {
        page: number;
        text: string;
      };
      expect(out.page).toBe(page);
      expect(out.text, `page ${page} must return page ${page}'s text`).toContain(
        `PAGE-${page}-START`,
      );
    }
  });

  it("refuses page 0 at the schema", async () => {
    // Refused as a validation error the model can correct, rather than reaching
    // the reader and being silently clamped to page 1.
    const { t } = tools();
    expect(await schemaAccepts(t.read_pdf_page!.inputSchema, { page: 0 })).toBe(false);
    expect(await schemaAccepts(t.read_pdf_page!.inputSchema, { page: 1 })).toBe(true);
  });

  it("refuses a page past the end, and says how long the document is", async () => {
    // Models cite printed page numbers, which run ahead of physical ones. The
    // message has to carry the real count or the model retries the same page.
    const { t } = tools();
    await expect(t.read_pdf_page!.execute({ page: 6 }, options)).rejects.toThrow(/5 page/);
  });

  it("reads a range inclusive of both ends", async () => {
    const { t } = tools();
    const out = (await t.read_pdf_range!.execute({ start: 2, end: 4 }, options)) as {
      startPage: number;
      endPage: number;
      text: string;
    };
    expect([out.startPage, out.endPage]).toEqual([2, 4]);
    for (const page of [2, 3, 4]) expect(out.text).toContain(`PAGE-${page}-START`);
    expect(out.text, "a range must not reach past the page it was asked for").not.toContain(
      "PAGE-5-START",
    );
  });
});

describe("read tool contract: truncation is continuable", () => {
  /** One page far longer than a single read returns. */
  const LONG = 12_000;

  beforeEach(() => {
    loadDoc([
      { page: 1, text: pageText(1, LONG) },
      { page: 2, text: pageText(2) },
    ]);
  });

  it("reports exactly where it stopped, and resuming there loses nothing", async () => {
    // The whole contract in one assertion: first slice + continuation must
    // reconstruct the page byte for byte. A nextOffset off by one drops or
    // duplicates a character silently — the model reads a page with a hole in
    // it and has no way to know.
    const { t } = tools();
    const first = (await t.read_pdf_page!.execute(
      { page: 1, maxChars: 1_000 },
      options,
    )) as { text: string; truncated: boolean; nextOffset: number | null; charCount: number };

    expect(first.truncated, "a 12,000-character page cannot fit in 1,000").toBe(true);
    expect(first.charCount).toBe(1_000);
    expect(first.nextOffset, "nextOffset is where the returned text ended").toBe(1_000);

    const second = (await t.read_pdf_page!.execute(
      { page: 1, offset: first.nextOffset, maxChars: 50_000 },
      options,
    )) as { text: string; truncated: boolean; nextOffset: number | null };

    expect(first.text + second.text).toBe(pageText(1, LONG));
    expect(second.truncated).toBe(false);
    expect(second.nextOffset).toBeNull();
  });

  it("does not mark a truncated page as delivered", async () => {
    // A page cut short must stay re-readable, or a long page becomes
    // unreadable past its first slice — the dedup guard would answer every
    // continuation with "already returned in full".
    const { t } = tools();
    await t.read_pdf_page!.execute({ page: 1, maxChars: 1_000 }, options);
    const again = (await t.read_pdf_page!.execute({ page: 1, maxChars: 1_000 }, options)) as {
      text: string;
      alreadyRead?: boolean;
    };
    expect(again.alreadyRead).toBeUndefined();
    expect(again.text).not.toBe(ALREADY_READ_NOTE);
  });

  it("says a whole page is whole", async () => {
    const { t } = tools();
    const out = (await t.read_pdf_page!.execute({ page: 2 }, options)) as {
      truncated: boolean;
      nextOffset: number | null;
    };
    expect(out.truncated).toBe(false);
    expect(out.nextOffset, "nothing left to resume from").toBeNull();
  });

  it("defaults to a cap the model is told about", async () => {
    // The tool description names DEFAULT_PAGE_MAX_CHARS. If the default drifts
    // from the description the model asks for continuations it does not need,
    // or stops asking for ones it does.
    const { t } = tools();
    const out = (await t.read_pdf_page!.execute({ page: 1 }, options)) as { charCount: number };
    expect(out.charCount).toBe(DEFAULT_PAGE_MAX_CHARS);
  });
});

describe("read tool contract: a blank page is a page, not the end of the budget", () => {
  // Measured against the budget, an empty page affords 0 characters. Until
  // 21.0 that ended the range as "budget reached" and told the model to stop
  // reading — so a scan's first blank separator page cut every whole-document
  // answer short there, and `nextStart` pointed back at the same blank page.
  beforeEach(() => {
    vi.mocked(ensurePageIndexed).mockImplementation(async () => {});
    loadDoc([
      { page: 1, text: pageText(1) },
      { page: 2, text: "" },
      { page: 3, text: pageText(3) },
    ]);
  });

  it("reads past it to the end of the range", async () => {
    const { t } = tools();
    const out = (await t.read_pdf_range!.execute({ start: 1, end: 3 }, options)) as {
      endPage: number;
      text: string;
      truncated: boolean;
      budgetExceeded?: boolean;
      note?: string;
    };
    expect(out.budgetExceeded).toBeUndefined();
    expect(out.note).not.toBe(BUDGET_NOTE);
    expect(out.truncated).toBe(false);
    expect(out.endPage).toBe(3);
    expect(out.text).toContain("PAGE-3-START");
    expect(out.text).toContain(`--- Page 2 ---\n${EMPTY_PAGE_NOTE}`);
  });

  it("counts its marker against maxChars, and says where to go on", async () => {
    // Codex review on #154: forty blank pages at the 2,000-character minimum
    // passed the cap while reporting the range whole.
    loadDoc(Array.from({ length: 80 }, (_, i) => ({ page: i + 1, text: "" })));
    const { t } = tools();
    const out = (await t.read_pdf_range!.execute({ start: 1, end: 80, maxChars: 2000 }, options)) as {
      text: string;
      truncated: boolean;
      nextStart: number | null;
      nextOffset: number | null;
      budgetExceeded?: boolean;
    };
    expect(out.text.length).toBeLessThanOrEqual(2000);
    expect(out.truncated).toBe(true);
    expect(out.nextStart).toBeGreaterThan(1);
    expect(out.nextOffset).toBe(0);
    expect(out.budgetExceeded, "the cap, not the budget").toBeUndefined();
  });

  it("costs nothing", async () => {
    const { budget, t } = tools();
    await t.read_pdf_range!.execute({ start: 2, end: 2 }, options);
    expect(budget.used).toBe(0);
  });

  afterEach(() => {
    vi.mocked(ensurePageIndexed).mockRestore();
  });

  it("says so when it is read on its own", async () => {
    const { t } = tools();
    const out = (await t.read_pdf_page!.execute({ page: 2 }, options)) as {
      text: string;
      note?: string;
      budgetExceeded?: boolean;
    };
    expect(out.text).toBe("");
    expect(out.note).toBe(EMPTY_PAGE_NOTE);
    expect(out.budgetExceeded).toBeUndefined();
  });
});

describe("read tool contract: a page that could not be indexed", () => {
  // A test runtime has no OCR, so a page with no text layer fails to index —
  // the same shape as a missing key or a vision timeout in the app.
  beforeEach(() => {
    loadDoc([
      { page: 1, text: pageText(1) },
      { page: 2, text: "" },
      { page: 3, text: pageText(3) },
    ]);
  });

  it("is listed with its reason, and the range carries on past it", async () => {
    const { t } = tools();
    const out = (await t.read_pdf_range!.execute({ start: 1, end: 3 }, options)) as {
      endPage: number;
      text: string;
      budgetExceeded?: boolean;
      indexingFailedPages?: string;
      indexingFailedReasons?: string[];
    };
    expect(out.budgetExceeded).toBeUndefined();
    expect(out.endPage).toBe(3);
    expect(out.text).toContain("PAGE-3-START");
    expect(out.indexingFailedPages).toBe("2");
    expect(out.indexingFailedReasons, "the reason must survive the range").toHaveLength(1);
  });
});

describe("read tool contract: a page is handed over once", () => {
  it("answers a repeat with a note instead of the text, and charges nothing", async () => {
    // The text is still a few messages above. Sending it again buys no
    // information and costs the whole page — and, for a page with no text
    // layer, a second billed vision call.
    const { budget, t } = tools();
    await t.read_pdf_page!.execute({ page: 2 }, options);
    const charged = budget.used;
    expect(charged).toBeGreaterThan(0);

    const again = (await t.read_pdf_page!.execute({ page: 2 }, options)) as {
      text: string;
      alreadyRead: boolean;
      charCount: number;
    };
    expect(again.alreadyRead).toBe(true);
    expect(again.text).toBe(ALREADY_READ_NOTE);
    expect(again.charCount).toBe(0);
    expect(budget.used, "a repeat must cost nothing").toBe(charged);
  });

  it("counts the markers of pages already read against maxChars (22.0)", async () => {
    loadDoc(Array.from({ length: 120 }, (_, i) => ({ page: i + 1, text: pageText(i + 1, 40) })));
    const { t } = tools();
    // Read them all once, then ask for the whole range again.
    let next: number | null = 1;
    while (next !== null) {
      const r = (await t.read_pdf_range!.execute({ start: next, end: 120, maxChars: 50_000 }, options)) as {
        nextStart: number | null;
      };
      next = r.nextStart;
    }
    const again = (await t.read_pdf_range!.execute({ start: 1, end: 120, maxChars: 2000 }, options)) as {
      text: string;
      truncated: boolean;
      nextStart: number | null;
    };
    expect(again.text.length).toBeLessThanOrEqual(2000);
    expect(again.truncated).toBe(true);
    expect(again.nextStart).toBeGreaterThan(1);
  });

  it("holds across the two readers, not just inside one", async () => {
    // 7.2 put this guard in the range reader alone and the single-page tool —
    // which has its own path — silently fell outside it. Read a range, then a
    // page inside it, and the page went over the wire twice.
    const { budget, t } = tools();
    await t.read_pdf_range!.execute({ start: 1, end: 3 }, options);
    const charged = budget.used;

    const inside = (await t.read_pdf_page!.execute({ page: 2 }, options)) as {
      alreadyRead?: boolean;
    };
    expect(inside.alreadyRead, "page 2 was already sent as part of 1-3").toBe(true);
    expect(budget.used).toBe(charged);
  });
});

describe("read tool contract: a figure is described once", () => {
  /** Two figures on page 1 — a wide one and a small one — and none on page 2. */
  const FIGURES = [
    { page: 1, rect: { x: 40, y: 400, width: 400, height: 300 } }, // largest
    { page: 1, rect: { x: 40, y: 100, width: 200, height: 150 } },
    { page: 2, rect: { x: 40, y: 100, width: 10, height: 10 } }, // a rule, skipped
  ];

  beforeEach(() => {
    loadDoc([1, 2].map((page) => ({ page, text: pageText(page) })), undefined, undefined, FIGURES);
    vi.mocked(describeFigure).mockClear();
  });

  it("says there is no vision model, before spending anything, when the setup has none (22.0)", async () => {
    vision.available = false;
    try {
      const { budget, t } = tools();
      const out = (await t.read_figure!.execute({ page: 1 }, options)) as { note?: string };
      expect(out.note).toBe(NO_VISION_NOTE);
      expect(budget.scans).toBe(0);
      expect(describeFigure).not.toHaveBeenCalled();
    } finally {
      vision.available = true;
    }
  });

  it("says the figure was not looked at when the allowance is spent, not that the page has no text", async () => {
    const { budget, t } = tools();
    budget.scans = budget.maxScans;
    const out = (await t.read_figure!.execute({ page: 1 }, options)) as { note?: string };
    expect(out.note).toBe(FIGURE_LIMIT_NOTE);
    expect(describeFigure).not.toHaveBeenCalled();
  });

  it("answers a repeat with a note instead of a second billed call", async () => {
    // A figure costs a vision call every time it is read, and until 20.0 the
    // same chart could be described twice in one turn — the same crop, the
    // same words, billed again. Pages have been handed over once per run since
    // 7.2; figures now share that rule and that delivered-set.
    const { budget, t } = tools();
    const first = (await t.read_figure!.execute({ page: 1 }, options)) as {
      description: string;
    };
    expect(first.description).toBe("A chart of miss rates.");
    expect(describeFigure).toHaveBeenCalledTimes(1);
    const charged = budget.used;
    const scans = budget.scans;

    const again = (await t.read_figure!.execute({ page: 1 }, options)) as {
      description: string;
      alreadyRead: boolean;
    };
    expect(describeFigure, "the second read must not reach the model").toHaveBeenCalledTimes(1);
    expect(again.alreadyRead).toBe(true);
    expect(again.description).toBe(ALREADY_DESCRIBED_NOTE);
    expect(budget.scans, "a repeat spends none of the scan allowance").toBe(scans);
    expect(budget.used, "a repeat costs nothing").toBe(charged);
  });

  it("still describes a different figure on the same page", async () => {
    // The dedup key names the figure, not the page: index 2 is another chart.
    const { t } = tools();
    await t.read_figure!.execute({ page: 1, index: 2 }, options);
    await t.read_figure!.execute({ page: 1, index: 2 }, options);
    await t.read_figure!.execute({ page: 1, index: 1 }, options);
    expect(describeFigure).toHaveBeenCalledTimes(2);
  });

  it("describes the figure again in the next run", async () => {
    // What `prepareCall` does between questions: a fresh budget for a fresh
    // answer. The description is in the previous turn's transcript, not this
    // one, so the model has to be able to ask for it again.
    const { budget, t } = tools();
    await t.read_figure!.execute({ page: 1 }, options);
    budget.used = 0;
    budget.scans = 0;
    budget.gen += 1;
    budget.delivered.clear();

    await t.read_figure!.execute({ page: 1 }, options);
    expect(describeFigure).toHaveBeenCalledTimes(2);
  });
});

describe("read tool contract: the budget refuses rather than throws", () => {
  it("reports budgetExceeded with a note the model can act on", async () => {
    // A run that hits its ceiling must still be able to answer from what it
    // read. Throwing would end the run with nothing.
    const { budget, t } = tools();
    budget.used = budget.max;

    const out = (await t.read_pdf_page!.execute({ page: 1 }, options)) as {
      text: string;
      charCount: number;
      budgetExceeded: boolean;
      note: string;
      truncated: boolean;
      nextOffset: number | null;
    };
    expect(out.budgetExceeded).toBe(true);
    expect(out.text).toBe("");
    expect(out.charCount).toBe(0);
    expect(out.truncated, "an empty refusal is not a truncated read").toBe(false);
    expect(out.nextOffset, "there is nothing to resume").toBeNull();
    expect(out.note, "the note must tell the model to stop reading").toMatch(/do not read more/i);
  });

  it("refuses a search the same way, with no hits rather than an error", async () => {
    const { budget, t } = tools();
    budget.used = budget.max;
    const out = (await t.search_in_document!.execute({ query: "p3" }, options)) as {
      hits: unknown[];
      budgetExceeded: boolean;
    };
    expect(out.budgetExceeded).toBe(true);
    expect(out.hits).toEqual([]);
  });

  it("never returns more of a page than the budget had left", async () => {
    // The cap is on what reaches the context, so a page bigger than the
    // remaining allowance must come back clipped, not whole. The budget is in
    // estimated tokens, and this page is ASCII (four characters per token), so
    // 500 tokens of it is 2,000 characters.
    loadDoc([{ page: 1, text: "a".repeat(12_000) }]);
    const { budget, t } = tools();
    budget.used = budget.max - 500;

    const out = (await t.read_pdf_page!.execute({ page: 1 }, options)) as { charCount: number };
    expect(out.charCount).toBe(2_000);
    expect(budget.used).toBe(budget.max);
  });

  it("gives a Chinese page the same token ceiling as an English one", async () => {
    // What the character budget could not do: a CJK character is about one
    // token, so counting UTF-16 characters gave a Chinese document roughly
    // three times the tokens for the same allowance. Both scripts get the same
    // tokens here — and so different numbers of characters, which is the point.
    loadDoc([{ page: 1, text: "合".repeat(8_000) }]);
    const { budget, t } = tools();
    budget.used = budget.max - 500;

    const out = (await t.read_pdf_page!.execute({ page: 1 }, options)) as { charCount: number };
    expect(out.charCount, "500 CJK characters ≈ 500 tokens").toBe(500);
    expect(budget.used).toBe(budget.max);
  });
});

describe("read tool contract: a search hit says where it was found", () => {
  it("carries the page it was found on and the text around it — and nothing else", async () => {
    // A hit is `{ page, snippet }`. The internal `SearchHit` also has `index`
    // and `match`, and `document/search.ts` maps them away on purpose: every
    // hit is sent to a model and paid for, and neither field tells it anything
    // the snippet does not. The exact-shape assertion is the point — a field
    // quietly added back here costs tokens on every search in every run.
    const { t } = tools();
    const out = (await t.search_in_document!.execute({ query: "PAGE-3-START" }, options)) as {
      hits: Array<Record<string, unknown>>;
      truncated: boolean;
    };
    expect(out.hits.length).toBeGreaterThan(0);
    const hit = out.hits[0]!;
    expect(Object.keys(hit).sort()).toEqual(["page", "snippet"]);
    expect(hit.page, "hits are anchored to a 1-based page").toBe(3);
    expect(hit.snippet, "the snippet embeds the match").toContain("PAGE-3-START");
  });

  it("distinguishes 'exactly this many matches' from 'there are more'", async () => {
    // The tool probes one hit past the cap for this. Without it a model cannot
    // tell a complete result from a clipped one and stops searching too early.
    const { t } = tools();
    const exact = (await t.search_in_document!.execute(
      { query: "PAGE-1-START", maxResults: 1 },
      options,
    )) as { truncated: boolean };
    expect(exact.truncated, "one match, one asked for: nothing was left out").toBe(false);

    const more = (await t.search_in_document!.execute(
      { query: "p3", maxResults: 1 },
      options,
    )) as { hits: unknown[]; truncated: boolean };
    expect(more.hits).toHaveLength(1);
    expect(more.truncated, "page 3 repeats 'p3' many times").toBe(true);
  });
});

describe("read tool contract: an aborted run cannot spend the next one's budget", () => {
  it("charges nothing when the generation moved on mid-flight", async () => {
    // A tool promise still in flight when the reader hits stop lands AFTER
    // prepareCall has reset the budget for the next question. Without the
    // generation guard the abandoned run's pages are billed to the new one —
    // which then refuses reads it should have been allowed.
    const { budget, t } = tools();
    const inFlight = t.read_pdf_page!.execute({ page: 1 }, options);

    // The run is abandoned and the next one begins before the read resolves.
    budget.gen += 1;
    const before = budget.used;
    await inFlight;

    expect(budget.used, "a stale run's read must not be charged").toBe(before);
  });

  it("still charges a read that belongs to the current run", async () => {
    // The other half: a guard that refuses everything would pass the test above
    // and make the budget meaningless.
    const { budget, t } = tools();
    await t.read_pdf_page!.execute({ page: 1 }, options);
    expect(budget.used).toBeGreaterThan(0);
  });
});

/**
 * Printed page numbers reaching the tool that reads pages.
 *
 * `page-labels.ts` unit-tests the resolution. This is the WIRING, and the
 * wiring is the part this project keeps finding dead: a page citation that
 * rendered nowhere, a per-send context that was built and thrown away, a
 * mark drawn through the wrong conversion. All three type-checked and all
 * three had passing tests on either side of the seam.
 */
describe("read tool contract: a page can be asked for by its printed number", () => {
  /** Front matter in roman, then the body restarts at 1 on sheet 3. */
  const LABELS = ["i", "ii", "1", "2", "3"];

  beforeEach(() => {
    loadDoc([1, 2, 3, 4, 5].map((page) => ({ page, text: pageText(page) })), LABELS);
  });

  it("reads the sheet a printed number is printed on, not the nth sheet", () => {
    // The whole feature in one assertion. The reader says "page 1" meaning the
    // body's first page; that is sheet 3.
    return tools()
      .t.read_pdf_page!.execute({ page: 1, label: "1" }, options)
      .then((out) => {
        const r = out as never as { page: number; text: string };
        expect(r.page).toBe(3);
        expect(r.text).toContain("PAGE-3-START");
      });
  });

  it("ignores case and punctuation, as a reader types them", async () => {
    const { t } = tools();
    const r = (await t.read_pdf_page!.execute({ page: 1, label: "II" }, options)) as {
      page: number;
    };
    expect(r.page).toBe(2);
  });

  it("falls back to the position when the label resolves to nothing", async () => {
    // The model may pass a label for a document that prints none, or one that
    // prints it on several pages. Reading the page it also asked for is a
    // better answer than failing the call.
    const { t } = tools();
    const missing = (await t.read_pdf_page!.execute({ page: 4, label: "zzz" }, options)) as {
      page: number;
    };
    expect(missing.page).toBe(4);

    loadDoc([1, 2, 3].map((page) => ({ page, text: pageText(page) })));
    const noLabels = (await tools().t.read_pdf_page!.execute(
      { page: 2, label: "1" },
      options,
    )) as { page: number };
    expect(noLabels.page).toBe(2);
  });

  it("reports what the page is printed as, so an answer can cite it", async () => {
    const { t } = tools();
    const r = (await t.read_pdf_page!.execute({ page: 2 }, options)) as { printedAs?: string };
    expect(r.printedAs).toBe("ii");
  });

  it("says nothing extra for a page printed as its own number", async () => {
    // Sheet 5 is printed "3"... which differs, so it does report. Sheet 4 of a
    // plainly-numbered document must not: every field here is paid for.
    loadDoc([1, 2, 3].map((page) => ({ page, text: pageText(page) })));
    const { t } = tools();
    const r = (await t.read_pdf_page!.execute({ page: 2 }, options)) as { printedAs?: string };
    expect(r.printedAs).toBeUndefined();
  });
});

/**
 * The notes already on the document reaching the model.
 *
 * `pdf-annotations.ts` unit-tests the extraction against objects copied from a
 * real pdf.js dump. This is the WIRING — that they reach the survey's output at
 * all, and that they cost nothing when a document has none.
 */
describe("read tool contract: notes already written on the document", () => {
  const NOTE = {
    page: 2,
    id: "6R",
    subtype: "Highlight",
    contents: "Is eight weeks long enough?",
    author: "Reviewer A",
    quoted: "The trial ran for eight weeks.",
    rect: { x: 38, y: 714, width: 382, height: 20 },
  };

  it("carries them in the survey, with the page, the author and the words", async () => {
    loadDoc([1, 2, 3].map((page) => ({ page, text: pageText(page) })), undefined, [NOTE]);
    const { t } = tools();
    const out = (await t.document_outline!.execute({}, options)) as {
      notesInDocument?: string[];
    };
    expect(out.notesInDocument).toBeDefined();
    expect(out.notesInDocument!.join("\n")).toContain("p2");
    expect(out.notesInDocument!.join("\n")).toContain("Reviewer A");
    expect(out.notesInDocument!.join("\n")).toContain("Is eight weeks long enough?");
    expect(out.notesInDocument!.join("\n")).toContain("The trial ran for eight weeks");
  });

  it("says nothing at all about a document nobody has written on", async () => {
    // The overwhelming majority. Every field in this result is paid for on the
    // request that carries it.
    loadDoc([1, 2, 3].map((page) => ({ page, text: pageText(page) })));
    const { t } = tools();
    const out = (await t.document_outline!.execute({}, options)) as {
      notesInDocument?: string[];
      notesOmitted?: number;
    };
    expect(out.notesInDocument).toBeUndefined();
    expect(out.notesOmitted).toBeUndefined();
  });

  it("says how many it left out rather than pretending the list is whole", async () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      ...NOTE,
      id: `n${i}`,
      contents: `A comment long enough to matter, number ${i}, on this document.`,
    }));
    loadDoc([1, 2, 3].map((page) => ({ page, text: pageText(page) })), undefined, many);
    const { t } = tools();
    const out = (await t.document_outline!.execute({}, options)) as {
      notesInDocument?: string[];
      notesOmitted?: number;
    };
    expect(out.notesOmitted).toBeGreaterThan(0);
    expect(out.notesInDocument!.length + out.notesOmitted!).toBe(400);
  });
});

describe("read tool contract: a revised page says what its strike markup means (v31 R-02)", () => {
  const revised = "Setup fee: <s>$500</s> $350 per site, payable within thirty days of the invoice date.";

  it("notes struck-out text on a single page and a range, and not on a page without it", async () => {
    loadDoc([
      { page: 1, text: revised },
      { page: 2, text: pageText(2) },
    ]);
    const single = (await tools().t.read_pdf_page!.execute({ page: 1 }, options)) as { note?: string };
    expect(single.note).toBe(STRUCK_NOTE);
    const range = (await tools().t.read_pdf_range!.execute({ start: 1, end: 2 }, options)) as { note?: string };
    expect(range.note).toBe(STRUCK_NOTE);
    const plain = (await tools().t.read_pdf_page!.execute({ page: 2 }, options)) as { note?: string };
    expect(plain.note).toBeUndefined();
  });
});
