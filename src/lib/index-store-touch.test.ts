import { beforeEach, describe, expect, it } from "vitest";
import { storeKey, useMemoryStoreBackend } from "./store-testkit";

const { __resetIndexStoreForTests, loadIndexedPages } = await import("./index-store");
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
