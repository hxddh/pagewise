import { beforeEach, describe, expect, it, vi } from "vitest";

import { storeFile, useMemoryStoreBackend } from "../lib/store-testkit";

/**
 * The chat store's file, in memory. It holds one key per document — plus the
 * saved-at and fingerprint keys — so the tests read and seed it as the map of
 * keys it is.
 */
const disk = useMemoryStoreBackend();
const store = storeFile(disk, "pagewise-v3-chats.json");

// hydrate path pulls in settings; not needed for the prune tests.
vi.mock("../lib/messages-utils", () => ({
  hydrateChatMessages: async (m: unknown) => m,
  normalizeUIMessages: (m: unknown) => (Array.isArray(m) ? m : []),
}));
const stillOnDisk = vi.hoisted(() => new Set<string>());
vi.mock("../lib/file-identity", () => ({
  stillThere: async (path: string) => stillOnDisk.has(path),
}));
vi.mock("../lib/persist-messages", () => ({
  prepareMessagesForPersist: (m: unknown) => m,
}));

describe("pruneOrphanedChats", () => {
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
  });

  it("does nothing while under the cap — chats for non-recent docs survive", async () => {
    for (let i = 0; i < 20; i++) store.set(`/doc-${i}.pdf`, [{ id: "m" }]);
    const { pruneOrphanedChats } = await import("./persist");
    // Only 2 recents, but 20 chats < cap → nothing pruned (N1 regression guard).
    await pruneOrphanedChats(["/doc-0.pdf", "/doc-1.pdf"], 100);
    expect(store.size()).toBe(20);
  });

  it("trims oldest non-recent chats down to the cap, always keeping recents", async () => {
    for (let i = 0; i < 12; i++) store.set(`/doc-${i}.pdf`, [{ id: "m" }]);
    const { pruneOrphanedChats } = await import("./persist");
    // Cap 8: must drop 4. Keep recents (the two NEWEST) even though they're
    // last in insertion order; drop the 4 oldest non-recent keys.
    await pruneOrphanedChats(["/doc-10.pdf", "/doc-11.pdf"], 8);
    expect(store.size()).toBe(8);
    expect(store.has("/doc-10.pdf")).toBe(true);
    expect(store.has("/doc-11.pdf")).toBe(true);
    // Oldest four dropped.
    expect(store.has("/doc-0.pdf")).toBe(false);
    expect(store.has("/doc-3.pdf")).toBe(false);
    expect(store.has("/doc-4.pdf")).toBe(true);
  });

  it("never drops a recent even if the store is all recents over the cap", async () => {
    for (let i = 0; i < 5; i++) store.set(`/r-${i}.pdf`, [{ id: "m" }]);
    const { pruneOrphanedChats } = await import("./persist");
    const recents = ["/r-0.pdf", "/r-1.pdf", "/r-2.pdf", "/r-3.pdf", "/r-4.pdf"];
    await pruneOrphanedChats(recents, 2);
    // Nothing is droppable (all recent) → store untouched despite exceeding cap.
    expect(store.size()).toBe(5);
  });
});

describe("a chat follows its file", () => {
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
  });

  it("is found by fingerprint after a rename, and re-keyed to the new path", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/old/paper.pdf", [{ id: "m1" }] as never, "fnv1a64:abc:1");
    expect(await loadChat("/new/paper.pdf", "fnv1a64:abc:1")).toEqual([{ id: "m1" }]);
    expect(store.has("/new/paper.pdf")).toBe(true);
    expect(store.has("/old/paper.pdf")).toBe(false);
    // And the index now points at the new path.
    expect(await loadChat("/new/paper.pdf")).toEqual([{ id: "m1" }]);
  });

  it("keeps its age when it moves, so the prune does not take it first (v47 review)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const { loadChat, pruneOrphanedChats, saveChat } = await import("./persist");
      await saveChat("/old/paper.pdf", [{ id: "m1" }] as never, "fnv1a64:abc:1");
      vi.setSystemTime(2_000);
      await saveChat("/a.pdf", [{ id: "m" }] as never);
      vi.setSystemTime(3_000);
      await saveChat("/b.pdf", [{ id: "m" }] as never);
      vi.setSystemTime(4_000);
      expect(await loadChat("/new/paper.pdf", "fnv1a64:abc:1")).toEqual([{ id: "m1" }]);
      const savedAt = store.get<Record<string, number>>("pagewise:saved-at")!;
      expect(savedAt["/new/paper.pdf"]).toBe(1_000);
      expect("/old/paper.pdf" in savedAt).toBe(false);
      // The moved chat is still the oldest, and only it goes; a chat moved
      // without its age would sort as 0 and go, and a stale key would linger.
      await pruneOrphanedChats([], 2);
      expect(store.has("/new/paper.pdf")).toBe(false);
      expect(store.has("/a.pdf")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a moved chat with no recorded age counts as saved now, not as the oldest", async () => {
    store.write({
      "/old/paper.pdf": [{ id: "m1" }],
      "/a.pdf": [{ id: "m" }],
      "/b.pdf": [{ id: "m" }],
      "pagewise:saved-at": { "/a.pdf": 1_000, "/b.pdf": 1_001 },
      "pagewise:identity-index": { "fnv1a64:abc:1": "/old/paper.pdf" },
    });
    const { loadChat, pruneOrphanedChats } = await import("./persist");
    expect(await loadChat("/new/paper.pdf", "fnv1a64:abc:1")).toEqual([{ id: "m1" }]);
    await pruneOrphanedChats([], 2);
    expect(store.has("/new/paper.pdf")).toBe(true);
    expect(store.has("/a.pdf")).toBe(false);
    expect(store.has("/b.pdf")).toBe(true);
  });

  it("stays with the original when a byte-identical copy is opened (30.1)", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/tpl/template.pdf", [{ id: "m1" }] as never, "fnv1a64:abc:1");
    stillOnDisk.add("/tpl/template.pdf");
    try {
      expect(await loadChat("/dl/client-copy.pdf", "fnv1a64:abc:1")).toEqual([]);
      expect(store.has("/dl/client-copy.pdf")).toBe(false);
      expect(await loadChat("/tpl/template.pdf", "fnv1a64:abc:1")).toEqual([{ id: "m1" }]);
    } finally {
      stillOnDisk.clear();
    }
  });

  it("never adopts a chat whose fingerprint differs", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/old/paper.pdf", [{ id: "m1" }] as never, "fnv1a64:abc:1");
    expect(await loadChat("/new/other.pdf", "fnv1a64:zzz:2")).toEqual([]);
    expect(store.has("/old/paper.pdf")).toBe(true);
  });

  it("B8: drops the least recently saved, not the first key the store lists (16.0)", async () => {
    // The file on disk was written by an earlier session, and its keys are in
    // no meaningful order — the store plugin kept a hash map, so `keys()` has
    // none at all. The prune has to sort by the recorded save time instead.
    store.write({
      "/d.pdf": [{ id: "m" }],
      "/b.pdf": [{ id: "m" }],
      "pagewise:saved-at": { "/a.pdf": 1_000, "/b.pdf": 1_001, "/c.pdf": 1_002, "/d.pdf": 1_003 },
      "/c.pdf": [{ id: "m" }],
      "/a.pdf": [{ id: "m" }],
    });
    const { pruneOrphanedChats } = await import("./persist");
    await pruneOrphanedChats([], 2);
    expect(store.has("/a.pdf")).toBe(false);
    expect(store.has("/b.pdf")).toBe(false);
    expect(store.has("/c.pdf")).toBe(true);
    expect(store.has("/d.pdf")).toBe(true);
  });

  it("keeps the fingerprint index out of the prune", async () => {
    const { pruneOrphanedChats, saveChat } = await import("./persist");
    await saveChat("/doc-0.pdf", [{ id: "m" }] as never, "id-0");
    for (let i = 1; i < 12; i++) store.set(`/doc-${i}.pdf`, [{ id: "m" }]);
    await pruneOrphanedChats(["/doc-11.pdf"], 4);
    expect(store.has("pagewise:identity-index")).toBe(true);
  });

  it("externalizes chat transcripts into chats/<uuid>.json sidecars and prunes dropped sidecars (30.0)", async () => {
    const { clearChat, loadChat, pruneOrphanedChats, saveChat } = await import("./persist");
    await saveChat("/doc-a.pdf", [{ id: "a1", text: "x".repeat(4000) }] as never, "id-a");
    await saveChat("/doc-b.pdf", [{ id: "b1", text: "y".repeat(4000) }] as never, "id-b");
    await saveChat("/doc-c.pdf", [{ id: "c1", text: "z".repeat(4000) }] as never, "id-c");

    // Index stays tiny (< 1 KB) while full payloads sit in `chats/*.json`.
    const indexBytes = disk.files.get("pagewise-v3-chats.json")?.length ?? 0;
    expect(indexBytes).toBeLessThan(1_000);
    const sidecarsBefore = [...disk.files.keys()].filter((k) => k.startsWith("chats/"));
    expect(sidecarsBefore).toHaveLength(3);

    expect(await loadChat("/doc-b.pdf")).toEqual([{ id: "b1", text: "y".repeat(4000) }]);

    await clearChat("/doc-a.pdf");
    expect([...disk.files.keys()].filter((k) => k.startsWith("chats/"))).toHaveLength(2);

    await pruneOrphanedChats(["/doc-c.pdf"], 1);
    expect([...disk.files.keys()].filter((k) => k.startsWith("chats/"))).toHaveLength(1);
    expect(await loadChat("/doc-c.pdf")).toEqual([{ id: "c1", text: "z".repeat(4000) }]);
  });
});
