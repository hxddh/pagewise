import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bodyFileName } from "./atomic-store";
import {
  __resetFindingStoreForTests,
  addFinding,
  flushFindingStore,
  getFindings,
  loadFindings,
  MAX_FINDINGS_PER_DOC,
} from "./finding-store";
import {
  __resetStoreHealthForTests,
  subscribeStoreProblem,
  type StoreProblemReport,
} from "./store-health";
import { storeKey, useMemoryStoreBackend } from "./store-testkit";

/**
 * A write a store must hold back rather than make (21.0): a downgraded build
 * wrote its own documents over a later version's record and then pruned every
 * other document's bodies. And one it must never hold back (57.0): a
 * conclusion, however many there are.
 */
const store = useMemoryStoreBackend();
const disk = storeKey(store, "findings.json", "findings");

const PATH = "/docs/paper.pdf";
const OTHER = "/docs/other.pdf";
const BODY_ID = "11111111-1111-4111-8111-111111111111";

let reports: StoreProblemReport[] = [];
let unsubscribe = () => {};

beforeEach(() => {
  store.reset();
  __resetFindingStoreForTests();
  __resetStoreHealthForTests();
  reports = [];
  unsubscribe = subscribeStoreProblem((r) => reports.push(r));
});
afterEach(() => {
  unsubscribe();
  __resetFindingStoreForTests();
  __resetStoreHealthForTests();
});

const stored = (id: string, page = 1) => ({
  id,
  pages: [page],
  claim: `claim ${id}`,
  evidence: "",
  createdAt: 1,
  stamp: "s",
});

describe("a record written by a later PageWise", () => {
  const later = {
    version: 99,
    docs: [{ path: OTHER, findings: [{ ...stored(BODY_ID), body: undefined }] }],
  };

  beforeEach(() => {
    disk.seed(later);
    store.seed(bodyFileName(BODY_ID), "the whole answer the reader kept");
  });

  it("is not written over by an edit made here", async () => {
    await loadFindings(PATH);
    addFinding(PATH, { pages: [2], claim: "made after a downgrade", stamp: "s", body: "x" });
    await flushFindingStore();

    expect(disk.peek(), "the later version's record is untouched").toEqual(later);
  });

  it("keeps every other document's bodies", async () => {
    await loadFindings(PATH);
    addFinding(PATH, { pages: [2], claim: "made after a downgrade", stamp: "s" });
    await flushFindingStore();

    expect(store.files.has(bodyFileName(BODY_ID)), "prune must not run").toBe(true);
  });

  it("keeps the edit in memory, and says it is not saved", async () => {
    await loadFindings(PATH);
    addFinding(PATH, { pages: [2], claim: "made after a downgrade", stamp: "s" });
    await flushFindingStore();

    expect(getFindings(PATH)).toHaveLength(1);
    expect(reports).toEqual([{ file: "findings.json", problem: "newer" }]);
  });
});

describe("a record of any length (57.0)", () => {
  /** More than 56 kept in all: its next conclusion was refused, and past that whole documents were not read. */
  const docs = [
    { path: PATH, findings: [stored("p-0")] },
    ...Array.from({ length: 12 }, (_, d) => ({
      path: `/docs/full-${d}.pdf`,
      findings: Array.from({ length: MAX_FINDINGS_PER_DOC }, (_, i) => stored(`d${d}-${i}`)),
    })),
  ];
  const written = () => disk.peek<{ docs: { path: string; findings: unknown[] }[] }>()!.docs;
  beforeEach(() => disk.seed({ version: 2, docs }));

  it("saves the next conclusion, and every other document keeps its own", async () => {
    await loadFindings(PATH);
    addFinding(PATH, { pages: [3], claim: "one more", stamp: "s" });
    await flushFindingStore();
    expect(reports).toEqual([]);
    expect(written().map((d) => d.findings.length)).toEqual([2, ...Array.from({ length: 12 }, () => MAX_FINDINGS_PER_DOC)]);
    __resetFindingStoreForTests();
    expect(await loadFindings("/docs/full-11.pdf")).toHaveLength(MAX_FINDINGS_PER_DOC);
  });

  it("refuses the reader nothing in a document that has many, and tells the assistant", async () => {
    const full = "/docs/full-3.pdf";
    await loadFindings(full);
    expect(addFinding(full, { pages: [1], claim: "the assistant's", stamp: "s" })).toBeNull();
    expect(addFinding(full, { pages: [1], claim: "mine", stamp: "s", author: "reader" })).not.toBeNull();
    expect(addFinding(full, { pages: [1], claim: "a note in the PDF", stamp: "s", origin: "pdf-annotation" })).not.toBeNull();
    await flushFindingStore();
    __resetFindingStoreForTests();
    expect(await loadFindings(full)).toHaveLength(MAX_FINDINGS_PER_DOC + 2);
  });
});
