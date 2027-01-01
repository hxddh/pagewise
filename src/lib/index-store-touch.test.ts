import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeKey, useMemoryStoreBackend } from "./store-testkit";

const { __resetIndexStoreForTests, flushIndexStore, loadIndexedPages, MAX_CACHED_INDEX_DOCS, rememberIndexedPage } = await import("./index-store");
const store = useMemoryStoreBackend();
const blob = storeKey(store, "index-cache.json", "index");
const text = (n: number) => `page ${n} ${"x".repeat(60)}`;
const seed = () =>
  blob.seed({
    version: 1,
    docs: [{ path: "/scan.pdf", identity: "fp-abc", stamp: "s1", totalPages: 2, savedAt: 1, pages: [{ page: 1, text: text(1) }, { page: 2, text: text(2) }] }],
  });

beforeEach(() => {
  store.reset();
  __resetIndexStoreForTests();
});

describe("paid vision pages after the file is touched in place (same content, new mtime)", () => {
  it("are served at the same path when the fingerprint matches, and re-keyed to the new stamp", async () => {
    seed();
    expect((await loadIndexedPages("/scan.pdf", "s2", "fp-abc")).length).toBe(2);
    const docs = blob.peek<{ docs: { path: string; stamp: string }[] }>()!.docs;
    expect(docs).toEqual([expect.objectContaining({ path: "/scan.pdf", stamp: "s2" })]);
    // The next open finds them by stamp alone.
    expect((await loadIndexedPages("/scan.pdf", "s2")).length).toBe(2);
  });

  it("are not served when the file at that path is different content", async () => {
    seed();
    expect(await loadIndexedPages("/scan.pdf", "s2", "fp-other")).toEqual([]);
  });

  it("still follow a renamed copy to its new path", async () => {
    seed();
    expect((await loadIndexedPages("/elsewhere.pdf", "s2", "fp-abc")).length).toBe(2);
  });
});

describe("which scans are kept (60.0)", () => {
  const DAY = 24 * 3_600_000;
  const paths = () => blob.peek<{ docs: { path: string }[] }>()!.docs.map((d) => d.path);
  afterEach(() => vi.useRealTimers());

  it("are those last read, not those last scanned, with one write a day for reading", async () => {
    vi.useFakeTimers({ now: 100 * DAY });
    // The first was scanned before all the others.
    const docs = Array.from({ length: MAX_CACHED_INDEX_DOCS }, (_, i) => ({ path: `/${i}.pdf`, stamp: "s", totalPages: 1, savedAt: 10 * DAY + i, pages: [{ page: 1, text: text(1) }] }));
    blob.seed({ version: 1, docs });
    for (let i = 0; i < 5; i += 1) {
      await loadIndexedPages("/0.pdf", "s");
      await vi.advanceTimersByTimeAsync(3_600_000);
    }
    expect(store.writes).toHaveLength(1);
    __resetIndexStoreForTests();
    await loadIndexedPages("/new.pdf", "s");
    rememberIndexedPage("/new.pdf", "s", 1, 1, text(1));
    await flushIndexStore();
    expect(paths()).toContain("/0.pdf");
    expect(paths()).not.toContain("/1.pdf");
  });
});
