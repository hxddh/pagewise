import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

  it("is found after a rename though its content had changed since it was saved (53.0)", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/old/paper.pdf", [{ id: "m1" }] as never, "fnv1a64:abc:1");
    stillOnDisk.add("/old/paper.pdf");
    expect(await loadChat("/old/paper.pdf", "fnv1a64:def:2")).toEqual([{ id: "m1" }]);
    stillOnDisk.clear();
    expect(await loadChat("/new/paper.pdf", "fnv1a64:def:2")).toEqual([{ id: "m1" }]);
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

describe("a conversation that is there and could not be read (53.0)", () => {
  const read = disk.read;
  const messages = (...ids: string[]) => ids.map((id) => ({ id })) as never;
  /** Reads of names starting with this fail, as when another program holds the file. */
  let held: string | null = null;
  beforeEach(() => {
    held = null;
    disk.reset();
    vi.resetModules();
    disk.read = async (name) => {
      if (held !== null && name.startsWith(held)) throw new Error("os error 32");
      return read(name);
    };
  });
  afterEach(() => {
    disk.read = read;
    vi.useRealTimers();
  });

  it.each(["chats/", "pagewise-v3-chats.json"])("is not replaced by what is asked meanwhile (%s)", async (name) => {
    await (await import("./persist")).saveChat("/a.pdf", messages("q1", "a1"), "id1");
    vi.resetModules();
    const { loadChat, saveChat } = await import("./persist");
    const { unreadableStores, unsavedWrites } = await import("../lib/store-health");
    held = name;
    expect(await loadChat("/a.pdf", "id1")).toEqual([]);
    expect(unreadableStores()).toHaveLength(1);
    await expect(saveChat("/a.pdf", messages("q2"), "id1")).rejects.toThrow();
    expect(unsavedWrites()).toEqual(["conversation"]);
    held = null;
    await saveChat("/a.pdf", messages("q2", "a2"), "id1");
    await saveChat("/a.pdf", messages("q2", "a2", "q3"), "id1");
    expect(unsavedWrites()).toEqual([]);
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1", "q2", "a2", "q3"));
  });

  it("gets what was asked meanwhile by itself, once it can be read", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
    held = "chats/";
    await loadChat("/a.pdf", "id1");
    await saveChat("/a.pdf", messages("q2"), "id1").catch(() => {});
    // Opened again while it waits: the earlier turns and the new one are both there.
    held = null;
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1", "q2"));
    await vi.waitFor(() => expect([...disk.files.entries()].find(([n]) => n.startsWith("chats/"))![1]).toContain("q2"), { timeout: 7_000 });
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1", "q2"));
  }, 10_000);

  it("outlives clearing the part of it the reader could see", async () => {
    const { clearChat, loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
    held = "chats/";
    await loadChat("/a.pdf", "id1");
    held = null;
    await saveChat("/a.pdf", messages("q2"), "id1");
    await clearChat("/a.pdf");
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1"));
  });

  it.each([true, false])("a clear made during a save comes after it (the save is made: %s) (Codex on #268)", async (made) => {
    const { clearChat, loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
    held = "chats/";
    await loadChat("/a.pdf", "id1");
    held = null;
    let reached = () => {};
    let release = () => {};
    const reading = new Promise<void>((done) => (reached = done));
    const go = new Promise<void>((done) => (release = done));
    disk.read = async (name) => {
      if (name.startsWith("chats/")) {
        reached();
        await go;
        if (!made) throw new Error("os error 32");
      }
      return read(name);
    };
    const save = saveChat("/a.pdf", messages("q2"), "id1").catch(() => {});
    await reading;
    const clear = clearChat("/a.pdf");
    release();
    await Promise.all([save, clear]);
    disk.read = read;
    // Nor does what waited to be saved again come back.
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1"));
  });
});

describe("a conversation that could not be saved (54.0)", () => {
  const messages = (...ids: string[]) => ids.map((id) => ({ id })) as never;
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
  });

  it("is kept while the reader is in another document, and saved by itself later", async () => {
    const { loadChat, saveChat } = await import("./persist");
    const { unsavedWrites } = await import("../lib/store-health");
    await saveChat("/a.pdf", messages("q1", "old"), "ida");
    disk.failWrites();
    // Asked again: the answer before it is gone from the conversation, and does not come back with it.
    await saveChat("/a.pdf", messages("q1", "a1"), "ida").catch(() => {});
    disk.allowWrites();
    await saveChat("/b.pdf", messages("b1"), "idb");
    expect(unsavedWrites()).toEqual(["conversation"]);
    expect(await loadChat("/a.pdf", "ida")).toEqual(messages("q1", "a1"));
    await vi.waitFor(() => expect(unsavedWrites()).toEqual([]), { timeout: 7_000 });
    vi.resetModules();
    expect(await (await import("./persist")).loadChat("/a.pdf", "ida")).toEqual(messages("q1", "a1"));
  }, 10_000);

  it("is not written over a later save that landed", async () => {
    const { loadChat, saveChat } = await import("./persist");
    vi.useFakeTimers();
    try {
      disk.failWrites();
      await saveChat("/a.pdf", messages("q1"), "ida").catch(() => {});
      disk.allowWrites();
      const later = vi.advanceTimersByTimeAsync(5_000);
      await Promise.all([saveChat("/a.pdf", messages("q1", "a1"), "ida"), later]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await loadChat("/a.pdf", "ida")).toEqual(messages("q1", "a1"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("is still said to wait when another conversation is cleared, and not when it is", async () => {
    const { clearChat, saveChat } = await import("./persist");
    const { unsavedWrites } = await import("../lib/store-health");
    await saveChat("/b.pdf", messages("b1"), "idb");
    disk.failWrites();
    await saveChat("/a.pdf", messages("q1"), "ida").catch(() => {});
    disk.allowWrites();
    await clearChat("/b.pdf");
    expect(unsavedWrites()).toEqual(["conversation"]);
    await clearChat("/a.pdf");
    expect(unsavedWrites()).toEqual([]);
  });
});

describe("conversations and an index put back from its backup (53.0)", () => {
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
  });
  const files = () => [...disk.files.keys()].filter((k) => k.startsWith("chats/"));

  it("keeps the ones begun since that copy", async () => {
    const { saveChat } = await import("./persist");
    await saveChat("/old.pdf", [{ id: "m1" }] as never);
    const backup = disk.files.get("pagewise-v3-chats.json")!;
    await saveChat("/new.pdf", [{ id: "m2" }] as never);
    // `restore_last_good` (store_io.rs): the damaged index is set aside, the backup takes its place.
    disk.files.set("pagewise-v3-chats.json.damaged", "{torn");
    disk.seed("pagewise-v3-chats.json", backup);
    disk.seed("pagewise-v3-chats.bak.json", backup);
    vi.resetModules();
    await (await import("./persist")).sweepChatFiles();
    expect(files()).toHaveLength(2);
  });

  it("keeps all of them when the index is gone", async () => {
    const { saveChat } = await import("./persist");
    await saveChat("/a.pdf", [{ id: "m1" }] as never);
    disk.files.delete("pagewise-v3-chats.json");
    vi.resetModules();
    await (await import("./persist")).sweepChatFiles();
    expect(files()).toHaveLength(1);
  });
});
