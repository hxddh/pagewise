import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { storeFile, useMemoryStoreBackend } from "../lib/store-testkit";

/**
 * The chat store's file, in memory. It holds one key per document — plus the
 * saved-at and fingerprint keys — so the tests read and seed it as the map of
 * keys it is.
 */
const disk = useMemoryStoreBackend();
const store = storeFile(disk, "pagewise-v3-chats.json");

/** Whether Rust finds a good backup of a conversation and puts it back. */
const backup = vi.hoisted(() => ({ restore: async (_name: string): Promise<boolean> => false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (_cmd: string, args: { name: string }) => backup.restore(args.name) }));

// hydrate path pulls in settings; not needed here.
vi.mock("../lib/messages-utils", () => ({
  hydrateChatMessages: async (m: unknown) => m,
  normalizeUIMessages: (m: unknown) => (Array.isArray(m) ? m : []),
}));
const stillOnDisk = vi.hoisted(() => new Set<string>());
/** What is at a path now, where a test says: another file saved under a name has other content. */
const contentAt = vi.hoisted(() => new Map<string, string>());
vi.mock("../lib/file-identity", () => ({
  stillThere: async (path: string, identity?: string) =>
    contentAt.has(path) ? !identity || contentAt.get(path) === identity : stillOnDisk.has(path),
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

    disk.files.set("chats/1ef7be41.json", "[]");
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

  it("does not bring back a turn taken out of a conversation that waits to be saved whole (59.0)", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1", "a1", "q2"), "id1");
    // Read while the save of the shorter one is failing.
    disk.failNextWrite();
    const save = saveChat("/a.pdf", messages("q1", "a1"), "id1").catch(() => {});
    const seen = loadChat("/a.pdf", "id1");
    await save;
    expect(await seen).toEqual(messages("q1", "a1"));
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
  });

  it("is told of when it is damaged and has no backup, and its bytes are kept beside the next one (59.0)", async () => {
    const { loadChat, saveChat } = await import("./persist");
    const { unreadableStores } = await import("../lib/store-health");
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
    const name = [...disk.files.keys()].find((n) => n.startsWith("chats/"))!;
    disk.files.set(name, '[{"id":"q1"');
    expect(await loadChat("/a.pdf", "id1")).toEqual([]);
    expect(unreadableStores()).toMatchObject([{ file: name }]);
    await saveChat("/a.pdf", messages("q2"), "id1");
    expect(disk.files.get(`${name}.damaged`)).toBe('[{"id":"q1"');
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q2"));
  });

  it("is put back from its backup first, and is not set aside then", async () => {
    const { clearChat, loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1", "a1"), "id1");
    const name = [...disk.files.keys()].find((n) => n.startsWith("chats/"))!;
    const good = disk.files.get(name)!;
    disk.files.set(name, "[{");
    // While Rust does not answer, nothing is begun in its place.
    backup.restore = () => Promise.reject(new Error("no answer"));
    expect(await loadChat("/a.pdf", "id1")).toEqual([]);
    await expect(saveChat("/a.pdf", messages("q2"), "id1")).rejects.toThrow();
    expect(disk.files.get(name)).toBe("[{");
    await clearChat("/a.pdf");
    backup.restore = async (n) => (disk.files.set(n, good), true);
    expect(await loadChat("/a.pdf", "id1")).toEqual(messages("q1", "a1"));
    expect(disk.files.has(`${name}.damaged`)).toBe(false);
    backup.restore = async () => false;
  });

  it("follows the file renamed before it could be saved (59.0)", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/a.pdf", messages("q1"), "id1");
    disk.failNextWrite();
    await saveChat("/a.pdf", messages("q1", "q2"), "id1").catch(() => {});
    contentAt.delete("/a.pdf");
    expect(await loadChat("/b.pdf", "id1")).toEqual(messages("q1", "q2"));
    await vi.waitFor(() => expect([...disk.files.entries()].find(([n]) => n.startsWith("chats/"))![1]).toContain("q2"), { timeout: 7_000 });
    expect([...disk.files.keys()].filter((n) => n.startsWith("chats/"))).toHaveLength(1);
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

describe("a conversation and the content it was held on (54.0)", () => {
  const messages = (...ids: string[]) => ids.map((id) => ({ id })) as never;
  beforeEach(() => {
    disk.reset();
    vi.resetModules();
    contentAt.clear();
  });
  afterEach(() => contentAt.clear());

  /** "contract.pdf" with a conversation is kept as "contract-v1.pdf", and v2 takes its name. */
  async function replaced() {
    const persist = await import("./persist");
    contentAt.set("/contract.pdf", "v1");
    await persist.saveChat("/contract.pdf", messages("q1", "a1"), "v1");
    contentAt.set("/contract-v1.pdf", "v1");
    contentAt.set("/contract.pdf", "v2");
    return persist;
  }

  it("is found by the old version set aside, opened first, and stays with the new one", async () => {
    const { loadChat, saveChat } = await replaced();
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual(messages("q1", "a1"));
    await saveChat("/contract-v1.pdf", messages("q1", "a1", "on v1"), "v1");
    expect(await loadChat("/contract.pdf", "v2")).toEqual(messages("q1", "a1"));
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual(messages("q1", "a1", "on v1"));
  });

  it("is found by it after the new one was opened too, without what was asked of the new one", async () => {
    const { clearChat, loadChat, saveChat } = await replaced();
    await loadChat("/contract.pdf", "v2");
    await saveChat("/contract.pdf", messages("q1", "a1", "q2", "a2"), "v2");
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual(messages("q1", "a1"));
    expect(await loadChat("/contract.pdf", "v2")).toEqual(messages("q1", "a1", "q2", "a2"));
    // Cleared here, it does not come back from there.
    await clearChat("/contract-v1.pdf");
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual([]);
    // And the new one renamed in its turn takes its own.
    contentAt.delete("/contract.pdf");
    expect(await loadChat("/contract-v2.pdf", "v2")).toEqual(messages("q1", "a1", "q2", "a2"));
  });

  it("is told apart when the file changed while it was open", async () => {
    const { loadChat, saveChat } = await replaced();
    await saveChat("/contract.pdf", messages("q1", "a1", "q2"), "v2");
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual(messages("q1", "a1"));
  });

  it("is put with the one the path had, when the same name is used for each old version", async () => {
    const { loadChat, saveChat } = await import("./persist");
    await saveChat("/draft-old.pdf", messages("on v1"), "v1");
    contentAt.set("/draft.pdf", "v2");
    await saveChat("/draft.pdf", messages("on v2"), "v2");
    contentAt.set("/draft-old.pdf", "v2");
    contentAt.set("/draft.pdf", "v3");
    expect(await loadChat("/draft-old.pdf", "v2")).toEqual(messages("on v1", "on v2"));
    expect(await loadChat("/draft-old.pdf", "v2")).toEqual(messages("on v1", "on v2"));
    expect(await loadChat("/draft.pdf", "v3")).toEqual(messages("on v2"));
  });

  it("is each copy's own when two files are the same, whichever is renamed", async () => {
    const { loadChat, saveChat } = await import("./persist");
    for (const p of ["/h1.pdf", "/h2.pdf"]) {
      contentAt.set(p, "same");
      await saveChat(p, messages(p), "same");
    }
    contentAt.delete("/h1.pdf");
    contentAt.set("/h1-renamed.pdf", "same");
    expect(await loadChat("/h1-renamed.pdf", "same")).toEqual(messages("/h1.pdf"));
    expect(await loadChat("/h2.pdf", "same")).toEqual(messages("/h2.pdf"));
    // A third copy is a new document.
    contentAt.set("/h3.pdf", "same");
    expect(await loadChat("/h3.pdf", "same")).toEqual([]);
  });

  it("is tried again when the one to copy cannot be read", async () => {
    const { loadChat } = await replaced();
    const read = disk.read;
    disk.read = async (name) => {
      if (name.startsWith("chats/")) throw new Error("os error 32");
      return read(name);
    };
    try {
      expect(await loadChat("/contract-v1.pdf", "v1")).toEqual([]);
    } finally {
      disk.read = read;
    }
    expect(await loadChat("/contract-v1.pdf", "v1")).toEqual(messages("q1", "a1"));
  });
});

describe("what is learnt of an answer after its conversation was left (62.0)", () => {
  const chat = [{ id: "q", role: "user", parts: [{ type: "text", text: "q" }] }, { id: "a", role: "assistant", metadata: { finishedAt: 1 }, parts: [{ type: "text", text: "a" }] }] as never;

  it("is put with it where it is kept, and nowhere when it was cleared", async () => {
    const { clearChat, loadChat, noteOnMessage, saveChat } = await import("./persist");
    await saveChat("/left.pdf", chat, "1:left");
    await noteOnMessage("/left.pdf", "a", { secondReading: { k: true } });
    await noteOnMessage("/left.pdf", "gone", { secondReading: { k: true } });
    expect((await loadChat("/left.pdf", "1:left")).map((m) => m.metadata)).toEqual([undefined, { finishedAt: 1, secondReading: { k: true } }]);
    await clearChat("/left.pdf");
    await noteOnMessage("/left.pdf", "a", { secondReading: { k: true } });
    expect(await loadChat("/left.pdf", "1:left")).toEqual([]);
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
