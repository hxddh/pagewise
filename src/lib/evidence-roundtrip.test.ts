import { beforeEach, describe, expect, it, vi } from "vitest";

const baked = vi.hoisted(() => ({ hidden: [] as string[][] }));
const laid = vi.hoisted(() => ({ content: null as unknown }));
vi.mock("./pdf", () => ({
  pageTextContent: async () => laid.content,
  getPageGeometry: async () => ({ view: [0, 0, 612, 792] }),
  hideBakedAnnotations: async (_path: string, ids: string[]) => void baked.hidden.push([...ids]),
}));
// Every file is where it was: a second path with the same bytes is a copy, not a rename.
vi.mock("./file-identity", async (orig) => ({ ...(await orig<object>()), stillThere: async () => true }));
// The page's own words under the highlight: one run spanning 72–372 on the highlighted line.
const runs = vi.hoisted(() => ({ fail: false }));
const anchored = vi.hoisted(() => ({ rect: { x: 72, y: 700, width: 228, height: 12 } }));
vi.mock("./finding-anchors", () => ({
  resolvePlacement: async () => ({ status: "located", anchor: { page: 3, rects: [anchored.rect], bounds: anchored.rect } }),
  pageRuns: async () => runs.fail ? { reason: "failed", items: [] } : ({
    reason: "ok",
    source: "native",
    items: [
      { text: "Notice goes by courier to the address above.", rect: { x: 72, y: 700, width: 300, height: 12 } },
      { text: "Another line entirely.", rect: { x: 72, y: 600, width: 200, height: 12 } },
    ],
  }),
}));

import { __resetEvidenceRoundtripForTests, evidenceSettled, restoreEvidence, stageEvidence } from "./evidence-roundtrip";
import { readableAnnotations } from "./pdf-annotations";
import { docCache } from "./doc-cache";
import { FINDING_RGB, MARK_RGB } from "./evidence-colors";
import { __resetMarkStoreForTests, addMark, flushMarks, getMarks, loadMarks, removeMark, redoMarkChange, undoMarkChange } from "./mark-store";
import { __resetFindingStoreForTests, addFinding, loadFindings, setFindingClaim } from "./finding-store";
import { quotedPart } from "./quote-rect";
import { useMemoryStoreBackend } from "./store-testkit";
import type { QuoteRect } from "./types";

const PATH = "/docs/lease-with-evidence.pdf";
const store = useMemoryStoreBackend();

// What pdf.js hands back for the export's own annotations (annotate.rs: /NM pagewise-…, /T the author).
const RAW = [
  {
    subtype: "Highlight",
    id: "12R",
    // What pdf.js really returns for an exported mark: no /NM, no /Subj — only the author (Codex on #208).
    titleObj: { str: "Reader · PageWise" },
    contentsObj: { str: "check the courier clause" },
    rect: [72, 700, 300, 712],
    quadPoints: [{ x: 72, y: 712 }, { x: 300, y: 712 }, { x: 72, y: 700 }, { x: 300, y: 700 }],
  },
  { subtype: "Square", id: "13R", titleObj: { str: "Reader · PageWise" }, contentsObj: { str: "" }, rect: [100, 100, 200, 180] },
  { subtype: "Text", id: "14R", titleObj: { str: "Alice" }, contentsObj: { str: "a colleague's comment" }, rect: [10, 10, 20, 20] },
];

function openExport(path = PATH) {
  const all = readableAnnotations(RAW, 3, { includePageWise: true });
  docCache.set({
    path,
    name: "lease-with-evidence.pdf",
    kind: "pdf",
    totalPages: 5,
    stamp: "s1",
    identity: "sha:copy",
    pages: [],
    outline: [],
    links: [],
    figures: [],
    annotations: all.filter((a) => !a.pagewise),
    evidence: all.filter((a) => a.pagewise),
  } as never);
}

beforeEach(() => {
  baked.hidden = [];
  store.reset();
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
  __resetEvidenceRoundtripForTests();
});

describe("an exported PDF with evidence, opened again (v32)", () => {
  it("keeps PageWise's own annotations apart from the document's notes, even without a comment", () => {
    const all = readableAnnotations(RAW, 3, { includePageWise: true });
    expect(all.filter((a) => a.pagewise).map((a) => a.subtype)).toEqual(["Highlight", "Square"]);
    expect(all.filter((a) => !a.pagewise).map((a) => a.contents)).toEqual(["a colleague's comment"]);
  });

  it("restores them as marks with their notes, on the page where they were drawn", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    const [hl, box] = getMarks(PATH);
    // The export writes the note, not the quotation: the words are read back from the page (Codex on #208).
    expect(hl!.text).toMatch(/^Notice goes by courier to the/);
    expect(hl!.text).not.toContain("above"); // the highlight ends before it
    expect(hl!.text).not.toContain("Another line");
    expect(hl).toMatchObject({ page: 3, note: "check the courier clause" });
    // 72,700–712 bottom-left on a 792pt page is 80pt from the top.
    expect(hl!.rects[0]).toEqual({ x: 72, y: 80, width: 228, height: 12 });
    expect(box).toMatchObject({ kind: "region" });
  });

  it("restores once, beside work the document already has (52.0)", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    await restoreEvidence(PATH);
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(2);

    __resetMarkStoreForTests();
    __resetEvidenceRoundtripForTests();
    store.reset();
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "mine", stamp: "s1" });
    expect(await restoreEvidence(PATH)).toBe(2);
    expect(getMarks(PATH)).toHaveLength(3);
  });

  it("knows its own mark by the line it was written as, though the record keeps a box a word (56.0)", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    const boxes = [72, 150, 228].map((x) => ({ x, y: 80, width: 72, height: 12 }));
    addMark(PATH, { page: 3, rects: boxes, text: "Notice goes by courier", note: "check the courier clause", stamp: "s1" });
    expect(await restoreEvidence(PATH)).toBe(1); // the box alone
    expect(getMarks(PATH).filter((m) => m.kind !== "region")).toHaveLength(1);
  });

  it("waits for both the stored marks and the stored findings before restoring", async () => {
    openExport();
    expect(await restoreEvidence(PATH)).toBe(0);
    await loadMarks(PATH, "sha:copy", "s1");
    expect(await restoreEvidence(PATH)).toBe(0);
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
  });

  it.each(["marks.json", "findings.json"])("restores when a %s that could not be read at opening is read later (Codex on #268)", async (file) => {
    const { __setStoreBackendForTests } = await import("./atomic-store");
    const { createMemoryStoreBackend } = await import("./store-testkit");
    const { flushFindings } = await import("./finding-store");
    const disk = createMemoryStoreBackend();
    const read = disk.read;
    let held = true;
    disk.read = async (name) => {
      if (held && name === file) throw new Error("os error 32");
      return read(name);
    };
    __setStoreBackendForTests(disk);
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(0);
    held = false;
    await flushMarks();
    await flushFindings();
    await vi.waitFor(() => expect(getMarks(PATH)).toHaveLength(2));
    __setStoreBackendForTests(store);
  });

  it("restores beside findings the document already has, and not a finding twice (52.0)", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addFinding(PATH, { pages: [3], claim: "Notice is by courier.", evidence: "by courier", stamp: "s1" });
    const written = { ...RAW[0], id: "15R", titleObj: { str: "PageWise" }, contentsObj: { str: "Notice is by courier.\n\nWording found on page 3 by PageWise" } };
    docCache.set({ ...docCache.get(PATH)!, evidence: readableAnnotations([...RAW, written], 3, { includePageWise: true }).filter((a) => a.pagewise) });
    expect(await restoreEvidence(PATH)).toBe(2);
    expect(getMarks(PATH).map((m) => m.note)).toEqual(["check the courier clause", ""]);
  });

  it("knows a conclusion longer than a note is read (59.0)", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    const long = "Notice is by courier, says the reader. ".repeat(80).trim();
    const { id } = addFinding(PATH, { pages: [3], claim: "Notice is by courier.", evidence: "by courier", stamp: "s1" })!;
    setFindingClaim(PATH, id, long, "s1");
    const written = { ...RAW[0], id: "15R", titleObj: { str: "PageWise" }, contentsObj: { str: `${long}\n\nWording found on page 3 by PageWise` } };
    docCache.set({ ...docCache.get(PATH)!, evidence: readableAnnotations([written], 3, { includePageWise: true }) });
    expect(await restoreEvidence(PATH)).toBe(0);
  });

  it("knows a finding over its words, by estimate from a copy made before 60.0, and over their whole line from one before 55.0", async () => {
    const line = anchored.rect;
    const text = "Notice goes by courier to the address above";
    const from = text.indexOf("by courier");
    const rect: QuoteRect = { ...line, part: { text, from, to: from + 10 } };
    anchored.rect = rect;
    // A justified line: the words are 45 to 65 hundredths along, further than the estimate has them.
    const at = [...text, ""].map((_, i) => (i < 12 ? i * 100 : i <= 22 ? 4500 + (i - 12) * 200 : 6500 + Math.round(((i - 22) * 3500) / (text.length - 22))));
    laid.content = { items: [{ str: text, dir: "ltr", transform: [12, 0, 0, 12, 72, 700], width: 228, height: 12, fontName: "f", hasEOL: true, at }], styles: {}, lang: null };
    try {
      openExport();
      await loadMarks(PATH, "sha:copy", "s1");
      await loadFindings(PATH, "sha:copy");
      addFinding(PATH, { pages: [3], claim: "Notice is by courier.", evidence: "by courier", stamp: "s1" });
      const contentsObj = { str: "Notice is by courier.\n\nWording found on page 3 by PageWise" };
      const over = (id: string, r: { x: number; width: number }) => {
        const [x, to] = [r.x, r.x + r.width];
        return { ...RAW[0], id, titleObj: { str: "PageWise" }, contentsObj, rect: [x, 700, to, 712], quadPoints: [{ x, y: 712 }, { x: to, y: 712 }, { x, y: 700 }, { x: to, y: 700 }] };
      };
      const raw = [over("30R", line), over("31R", quotedPart(rect)), over("32R", { x: 72 + 228 * 0.45, width: 228 * 0.2 })];
      docCache.set({ ...docCache.get(PATH)!, evidence: readableAnnotations(raw, 3, { includePageWise: true }) });
      expect(await restoreEvidence(PATH)).toBe(0);
      expect(getMarks(PATH)).toEqual([]);
    } finally {
      anchored.rect = line;
      laid.content = null;
    }
  });

  it("keeps a colleague's note that only begins like a finding, or is over other words (Codex on #266)", async () => {
    const written = (id: string, contents: string, more = {}) => ({ ...RAW[0], id, titleObj: { str: "Bo · PageWise" }, contentsObj: { str: contents }, ...more });
    const elsewhere = { rect: [72, 600, 272, 612], quadPoints: [{ x: 72, y: 612 }, { x: 272, y: 612 }, { x: 72, y: 600 }, { x: 272, y: 600 }] };
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addFinding(PATH, { pages: [3], claim: "Notice is by courier.", evidence: "by courier", stamp: "s1" });
    const raw = [
      written("20R", "Notice is by courier. Check the recipient address"),
      written("21R", "Notice is by courier.\n\nWording found on page 3 by PageWise", elsewhere),
      // The finding's own, from a copy written with the other language set.
      written("22R", "Notice is by courier.\n\nPageWise 已在第 3 页找到原文"),
    ];
    docCache.set({ ...docCache.get(PATH)!, evidence: readableAnnotations(raw, 3, { includePageWise: true }) });
    expect(await restoreEvidence(PATH)).toBe(2);
    expect(getMarks(PATH).map((m) => m.note)).toEqual(["Notice is by courier. Check the recipient address", "Notice is by courier.\n\nWording found on page 3 by PageWise"]);
  });
});

describe("Undo and what an export brought in (53.0)", () => {
  it("takes back the reader's own highlight, not the marks that came in after it", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "mine", stamp: "s1" });
    const n = await restoreEvidence(PATH);
    expect(n).toBeGreaterThan(0);
    undoMarkChange(PATH);
    expect(getMarks(PATH)).toHaveLength(n);
    expect(getMarks(PATH).some((m) => m.text === "mine")).toBe(false);
    redoMarkChange(PATH);
    expect(getMarks(PATH)).toHaveLength(n + 1);
  });
});

describe("what the export writes comes back whole (Codex on #208)", () => {
  it("restores a long note in full, as long as a mark's note may be", async () => {
    const { MAX_NOTE_TEXT } = await import("./mark-store");
    const { PAGEWISE_MAX_CONTENTS } = await import("./pdf-annotations");
    expect(PAGEWISE_MAX_CONTENTS).toBe(MAX_NOTE_TEXT);
    const long = "x".repeat(1_500);
    const [a] = readableAnnotations(
      [{ subtype: "Highlight", id: "1R", titleObj: { str: "Reader · PageWise" }, contentsObj: { str: long }, rect: [1, 1, 2, 2] }],
      1,
      { includePageWise: true },
    );
    expect(a!.contents).toHaveLength(1_500);
  });

  it("writes a reader-kept finding under an author a reopened export knows as its own", async () => {
    const { findingAnnotations } = await import("./export-annotated");
    const labels = { assistant: "PageWise", reader: "Reader", finding: "Finding", mark: "Mark", foundOnPage: (p: number) => `p${p}`, confirmed: "ok" };
    const placement = { status: "located", anchor: { page: 2, rects: [{ x: 1, y: 1, width: 2, height: 2 }], bounds: { x: 1, y: 1, width: 2, height: 2 } } };
    const out = findingAnnotations(
      [{ finding: { id: "f1", pages: [2], claim: "c", evidence: "e", createdAt: 1, stamp: "s", author: "reader" } as never, trust: "located" }],
      new Map([["f1", placement]]) as never,
      labels as never,
    );
    expect(out[0]?.author).toBe("Reader · PageWise");
  });
});

describe("an export with more evidence than a document's marks can hold (Codex on #208)", () => {
  it("restores none of it rather than part", async () => {
    const { importMarks, MAX_MARKS_PER_DOC } = await import("./mark-store");
    await loadMarks(PATH, "sha:copy", "s1");
    const many = Array.from({ length: MAX_MARKS_PER_DOC + 1 }, (_, i) => ({
      page: 1,
      rects: [{ x: i % 500, y: 1, width: 1, height: 1 }],
      text: "",
      stamp: "s1",
    }));
    expect(importMarks(PATH, many)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(0);
  });
});

describe("a page that cannot be placed (Codex on #208)", () => {
  it("restores nothing and stays retryable", async () => {
    const pdf = await import("./pdf");
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    const spy = vi.spyOn(pdf, "getPageGeometry").mockRejectedValueOnce(new Error("page gone"));
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(0);
    spy.mockRestore();
    expect(await restoreEvidence(PATH)).toBe(2);
  });
});

describe("a restored region over several lines (Codex on #208)", () => {
  it("reads its words line by line", async () => {
    const { coveredText } = await import("./evidence-roundtrip");
    const items = [
      { text: "line.", rect: { x: 140, y: 700, width: 40, height: 12 } },
      { text: "Second", rect: { x: 72, y: 685, width: 60, height: 12 } },
      { text: "First", rect: { x: 72, y: 700, width: 60, height: 12 } },
      { text: "line.", rect: { x: 140, y: 685, width: 40, height: 12 } },
    ];
    expect(coveredText(items, [{ x: 60, y: 680, width: 200, height: 40 }])).toBe("First line. Second line.");
  });
});

describe("what a restore must not lose (Codex on #208)", () => {
  it("keeps a note's line breaks", () => {
    const [a] = readableAnnotations(
      [{ subtype: "Highlight", id: "1R", titleObj: { str: "Reader · PageWise" }, contentsObj: { str: "First point.\n\n- a\n- b" }, rect: [1, 1, 2, 2] }],
      1,
      { includePageWise: true },
    );
    expect(a!.contents).toBe("First point.\n\n- a\n- b");
  });

  it("restores nothing while a page's text cannot be read, and tries again later", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    runs.fail = true;
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(0);
    runs.fail = false;
    expect(await restoreEvidence(PATH)).toBe(2);
  });
});

describe("the record, not the export's paint, is what is shown (Codex on #208)", () => {
  it("stops painting the baked copies once they are restored as marks", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    expect(baked.hidden).toEqual([["12R", "13R"]]);
  });

  it("hides them once they are in the record beside what it held", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addMark(PATH, { page: 3, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "kept", stamp: "s1" });
    expect(await restoreEvidence(PATH)).toBe(2);
    expect(baked.hidden).toEqual([["12R", "13R"]]);
  });
});

describe("a scan that finishes while the document is still being staged (Codex on #208)", () => {
  it("is kept for the commit, and restored then", async () => {
    const all = readableAnnotations(RAW, 3, { includePageWise: true });
    stageEvidence(PATH, "s1", all.filter((a) => a.pagewise));
    docCache.set({ path: PATH, name: "x.pdf", kind: "pdf", totalPages: 5, stamp: "s1", pages: [], outline: [], links: [], figures: [] } as never);
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
  });
});

describe("a record the reader emptied on purpose (Codex on #208)", () => {
  it("stays empty after a restart, with the export's paint still hidden", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    for (const m of getMarks(PATH)) removeMark(PATH, m.id);
    await flushMarks();
    // A restart: session state gone, stored files kept.
    __resetMarkStoreForTests();
    __resetFindingStoreForTests();
    __resetEvidenceRoundtripForTests();
    baked.hidden = [];
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(0);
    expect(baked.hidden).toEqual([["12R", "13R"]]);
  });
});

describe("an export opened again in the same session (Codex on #208)", () => {
  it("hides the baked copies on the fresh PDF too", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    // Switched away and back: the PDF and its annotation storage are new, the session's memory is not.
    baked.hidden = [];
    openExport();
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(baked.hidden).toEqual([["12R", "13R"]]);
  });
});

describe("two files with the same exported bytes (Codex on #208)", () => {
  it("restores into each one's own record", async () => {
    const COPY = "/elsewhere/lease-with-evidence.pdf";
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    openExport(COPY);
    await loadMarks(COPY, "sha:copy", "s1");
    await loadFindings(COPY, "sha:copy");
    expect(getMarks(COPY)).toHaveLength(0);
    expect(await restoreEvidence(COPY)).toBe(2);
    expect(getMarks(COPY)).toHaveLength(2);
  });
});

describe("a crash right after a restore (Codex on #208)", () => {
  it("finds the restored marks on disk, not only the note that they were restored", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
    // No flush: the session ends at once.
    __resetMarkStoreForTests();
    __resetFindingStoreForTests();
    __resetEvidenceRoundtripForTests();
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    expect(getMarks(PATH)).toHaveLength(2);
  });
});

describe("covered text keeps CJK solid (v34)", () => {
  it("joins one-character OCR runs without spaces, and keeps spaces between words", async () => {
    const { coveredText, joinRuns } = await import("./evidence-roundtrip");
    const items = ["合", "同", "金", "额"].map((ch, i) => ({ text: ch, rect: { x: 100 + i * 12, y: 700, width: 12, height: 12 } }));
    expect(coveredText(items, [{ x: 90, y: 698, width: 100, height: 16 }])).toBe("合同金额");
    expect(joinRuns(["总额", "：", "USD", "1,500", "元"])).toBe("总额：USD 1,500 元");
    expect(joinRuns(["Total", "fee", "（含税）"])).toBe("Total fee（含税）");
    expect(joinRuns(["第一行末尾", "第二行开头"])).toBe("第一行末尾第二行开头");
  });

  it("brings a mark back in its own colour, and the assistant's as the assistant's (51.0)", async () => {
    const byte = (rgb: readonly number[]) => Uint8ClampedArray.from(rgb, (v) => v * 255);
    const [mark] = RAW;
    const raw = [
      { ...mark, id: "1R", color: byte(MARK_RGB.green) },
      { ...mark, id: "2R", color: byte(MARK_RGB.yellow) },
      { ...mark, id: "3R", titleObj: { str: "PageWise" }, color: byte(FINDING_RGB) },
    ];
    openExport();
    docCache.set({ ...docCache.get(PATH)!, evidence: readableAnnotations(raw, 3, { includePageWise: true }) });
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(3);
    expect(getMarks(PATH).map((m) => [m.color, m.origin])).toEqual([["green", undefined], [undefined, undefined], [undefined, "assistant"]]);
  });
});

describe("a copy that comes back from a colleague (52.0)", () => {
  it("adds what the colleague wrote, does not double my own, and my marks are placed on the new file again", async () => {
    // I marked the file, sent the export, and saved the returned one over it: its bytes and its stamp are new.
    await loadMarks(PATH, "sha:original", "s0");
    await loadFindings(PATH, "sha:original");
    // The export's rectangle as `annotate.rs` writes it is the mark's, within a point.
    addMark(PATH, { page: 3, rects: [{ x: 72, y: 80.5, width: 227, height: 11.5 }], text: "Notice goes by courier", note: "check the courier clause", stamp: "s0" });
    addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "only here", stamp: "s0" });
    openExport();
    expect(await evidenceSettled(PATH)).toBe(false);
    expect(await restoreEvidence(PATH)).toBe(1);
    const marks = getMarks(PATH);
    expect(marks).toHaveLength(3);
    expect(marks.map((m) => [m.page, m.stamp])).toEqual([[1, "s0"], [3, "s1"], [3, "s1"]]);
    expect(await evidenceSettled(PATH)).toBe(true);
    expect(baked.hidden).toEqual([["12R", "13R"]]);
  });

  it("two calls at once restore once", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    await Promise.all([restoreEvidence(PATH), restoreEvidence(PATH)]);
    expect(getMarks(PATH)).toHaveLength(2);
  });

  it("what does not fit the record is not hidden, and a new export is told to keep it", async () => {
    const { MAX_MARKS_PER_DOC, importMarks } = await import("./mark-store");
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    importMarks(PATH, Array.from({ length: MAX_MARKS_PER_DOC - 1 }, (_, i) => ({ page: 1, rects: [{ x: i, y: 1, width: 1, height: 1 }], text: "", stamp: "s1" })));
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(baked.hidden).toEqual([]);
    expect(await evidenceSettled(PATH)).toBe(false);
  });

  it("a document looked through and found without any is settled; one not looked through is not", async () => {
    const plain = { path: PATH, name: "x.pdf", kind: "pdf", totalPages: 5, stamp: "s1", pages: [], outline: [], links: [], figures: [] };
    docCache.set(plain as never);
    expect(await evidenceSettled(PATH)).toBe(false);
    docCache.set({ ...plain, evidenceComplete: true } as never);
    expect(await evidenceSettled(PATH)).toBe(true);
  });
});
