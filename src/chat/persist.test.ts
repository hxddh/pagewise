import { beforeEach, describe, expect, it, vi } from "vitest";

import { storeFile, useMemoryStoreBackend } from "../lib/store-testkit";

/**
 * The chat store's file, in memory. It holds one key per document — plus the
 * saved-at and fingerprint keys — so the tests read and seed it as the map of
 * keys it is.
 */
const disk = useMemoryStoreBackend();
const store = storeFile(disk, "pagewise-v3-chats.json");

// hydrate path pulls in settings; not needed here.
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

describe("how many conversations are kept (52.0)", () => {
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
  });

  it("all of them: the 101st does not cost the oldest", async () => {
    const { loadChat, saveChat, sweepChatFiles } = await import("./persist");
    for (let i = 0; i < 130; i++) await saveChat(`/doc-${i}.pdf`, [{ id: `m${i}` }] as never);
    await sweepChatFiles();
    expect(await loadChat("/doc-0.pdf")).toEqual([{ id: "m0" }]);
    expect(await loadChat("/doc-129.pdf")).toEqual([{ id: "m129" }]);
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

  it("externalizes chat transcripts into chats/<uuid>.json sidecars and sweeps the ones nothing names (30.0)", async () => {
    const { clearChat, loadChat, saveChat, sweepChatFiles } = await import("./persist");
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

    disk.files.set("chats/left-behind.json", "[]");
    await sweepChatFiles();
    expect([...disk.files.keys()].filter((k) => k.startsWith("chats/"))).toHaveLength(2);
    expect(await loadChat("/doc-c.pdf")).toEqual([{ id: "c1", text: "z".repeat(4000) }]);
  });
});
