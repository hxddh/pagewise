import { beforeEach, describe, expect, it } from "vitest";

import {
  MAX_CLAIM_TEXT,
  __resetFindingStoreForTests,
  addFinding,
  flushFindingStore,
  loadFindings,
  setFindingClaim,
  setFindingStruck,
} from "./finding-store";
import { useMemoryStoreBackend } from "./store-testkit";

/**
 * Striking a kept answer and keeping it again revives the same finding (same
 * id) with the new answer's body. The body sidecar skipped every id it had
 * already written, so the new body lived in memory only: after a restart the
 * reader saw the old one (v31 R-06).
 */
const store = useMemoryStoreBackend();
const PATH = "/docs/report.pdf";
const input = (body: string) => ({
  pages: [3],
  claim: "Enrolment closed in May.",
  evidence: "enrolment closed on 31 May",
  body,
  stamp: "s1",
  // Kept again from an answer: only the reader revives an entry they struck (v31.4).
  author: "reader" as const,
});

beforeEach(() => {
  store.reset();
  __resetFindingStoreForTests();
});

describe("reviving a struck finding with a new body", () => {
  it("writes the new body to disk", async () => {
    const first = addFinding(PATH, input("OLD BODY"));
    await flushFindingStore();
    setFindingStruck(PATH, first!.id, true);
    await flushFindingStore();

    const revived = addFinding(PATH, input("NEW BODY"));
    expect(revived?.id).toBe(first?.id);
    await flushFindingStore();

    __resetFindingStoreForTests();
    const loaded = await loadFindings(PATH);
    expect(loaded.find((f) => f.id === first!.id)?.body).toBe("NEW BODY");
  });
});

/** The end of a conclusion the reader rewrote was cut off without a word (59.0). */
it("keeps a conclusion the reader rewrote whole, and the assistant's to its length", async () => {
  const long = `${"结论的每一个字都要留下。".repeat(300)}end`;
  const own = addFinding(PATH, { pages: [1], claim: long, stamp: "s1" })!;
  expect(own.claim).toHaveLength(MAX_CLAIM_TEXT);
  expect(setFindingClaim(PATH, own.id, ` ${long}\n`, "s1")).toBe(true);
  await flushFindingStore();
  __resetFindingStoreForTests();
  expect((await loadFindings(PATH))[0]!.claim).toBe(long);
});
