import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./pdf", () => ({
  getPageGeometry: async () => ({ view: [0, 0, 612, 792] }),
}));

import { __resetEvidenceRoundtripForTests, restoreEvidence } from "./evidence-roundtrip";
import { readableAnnotations } from "./pdf-annotations";
import { docCache } from "./doc-cache";
import { __resetMarkStoreForTests, addMark, getMarks, loadMarks } from "./mark-store";
import { __resetFindingStoreForTests } from "./finding-store";
import { useMemoryStoreBackend } from "./store-testkit";

const PATH = "/docs/lease-with-evidence.pdf";
const store = useMemoryStoreBackend();

// What pdf.js hands back for the export's own annotations (annotate.rs: /NM pagewise-…, /T the author).
const RAW = [
  {
    subtype: "Highlight",
    id: "12R",
    annotationName: "pagewise-m-1",
    titleObj: { str: "Reader" },
    contentsObj: { str: "check the courier clause" },
    rect: [72, 700, 300, 712],
    quadPoints: [{ x: 72, y: 712 }, { x: 300, y: 712 }, { x: 72, y: 700 }, { x: 300, y: 700 }],
  },
  { subtype: "Square", id: "13R", annotationName: "pagewise-m-2", titleObj: { str: "Reader" }, contentsObj: { str: "" }, rect: [100, 100, 200, 180] },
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
    expect(await restoreEvidence(PATH)).toBe(2);
    const [hl, box] = getMarks(PATH);
    expect(hl).toMatchObject({ page: 3, note: "check the courier clause" });
    // 72,700–712 bottom-left on a 792pt page is 80pt from the top.
    expect(hl!.rects[0]).toEqual({ x: 72, y: 80, width: 228, height: 12 });
    expect(box).toMatchObject({ kind: "region" });
  });

  it("restores once, and never over work the document already has", async () => {
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    await restoreEvidence(PATH);
    expect(await restoreEvidence(PATH)).toBe(0);
    expect(getMarks(PATH)).toHaveLength(2);

    __resetMarkStoreForTests();
    __resetEvidenceRoundtripForTests();
    store.reset();
    openExport();
    await loadMarks(PATH, "sha:copy", "s1");
    addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "mine", stamp: "s1" });
    expect(await restoreEvidence(PATH)).toBe(0);
  });

  it("waits for the stored marks before restoring", async () => {
    openExport();
    expect(await restoreEvidence(PATH)).toBe(0);
    await loadMarks(PATH, "sha:copy", "s1");
    expect(await restoreEvidence(PATH)).toBe(2);
  });
});
