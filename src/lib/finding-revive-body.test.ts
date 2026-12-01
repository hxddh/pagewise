import { beforeEach, describe, expect, it } from "vitest";

import {
  __resetFindingStoreForTests,
  addFinding,
  flushFindingStore,
  loadFindings,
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
