import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./pdf", () => ({
  getPageGeometry: async () => ({ view: [0, 0, 612, 792] }),
}));
// The page's own words under the highlight: one run spanning 72–372 on the highlighted line.
vi.mock("./finding-anchors", () => ({
  pageRuns: async () => ({
    source: "native",
    items: [
      { text: "Notice goes by courier to the address above.", rect: { x: 72, y: 700, width: 300, height: 12 } },
      { text: "Another line entirely.", rect: { x: 72, y: 600, width: 200, height: 12 } },
    ],
  }),
}));

import { __resetEvidenceRoundtripForTests, restoreEvidence } from "./evidence-roundtrip";
import { readableAnnotations } from "./pdf-annotations";
import { docCache } from "./doc-cache";
import { __resetMarkStoreForTests, addMark, getMarks, loadMarks } from "./mark-store";
import { __resetFindingStoreForTests, addFinding, loadFindings } from "./finding-store";
import { useMemoryStoreBackend } from "./store-testkit";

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

function openExport() {
  const all = readableAnnotations(RAW, 3, { includePageWise: true });
  docCache.set({
    path: PATH,
    name: "lease-with-evidence.pdf",
    kind: "pdf",
    totalPages: 5,
    stamp: "s1",
    pages: [],
    outline: [],
    links: [],
    figures: [],
    annotations: all.filter((a) => !a.pagewise),
    evidence: all.filter((a) => a.pagewise),
  } as never);
}

beforeEach(() => {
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

  it("restores once, and never over work the document already has", async () => {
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
    expect(await restoreEvidence(PATH)).toBe(0);
  });

  it("waits for both the stored marks and the stored findings before restoring", async () => {
    openExport();
    expect(await restoreEvidence(PATH)).toBe(0);
    await loadMarks(PATH, "sha:copy", "s1");
    expect(await restoreEvidence(PATH)).toBe(0);
    await loadFindings(PATH, "sha:copy");
    expect(await restoreEvidence(PATH)).toBe(2);
  });

  it("never restores over findings the document already has (Codex on #208)", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await loadFindings(PATH, "sha:copy");
    addFinding(PATH, { pages: [3], claim: "Notice is by courier.", evidence: "by courier", stamp: "s1" });
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(0);
  });
});
