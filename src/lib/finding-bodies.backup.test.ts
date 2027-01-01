import { beforeEach, describe, expect, it } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";
import { __resetFindingBodiesForTests, externalizeBodies, hydrateBodies, markBodyPending, pruneBodies } from "./finding-bodies";
import { bodyFileName } from "./atomic-store";
import { __resetStoreHealthForTests, unreadableStores } from "./store-health";
import type { Finding } from "./finding-store";

const store = useMemoryStoreBackend();

describe("pruning finding bodies beside the record's backup (38.0)", () => {
  beforeEach(() => {
    store.reset();
    __resetFindingBodiesForTests();
  });

  it("keeps a body the last good copy still names, and drops a true orphan", async () => {
    store.seed(bodyFileName("aaaaaaaa-1"), "kept answer");
    store.seed(bodyFileName("bbbbbbbb-2"), "deleted, but in the backup");
    store.seed(bodyFileName("cccccccc-3"), "deleted everywhere");
    store.seed("findings.bak.json", { findings: { version: 1, docs: [{ path: "/a.pdf", findings: [{ id: "aaaaaaaa-1" }, { id: "bbbbbbbb-2" }] }] } });
    await pruneBodies([{ findings: [{ id: "aaaaaaaa-1" } as Finding] }]);
    expect(store.files.has(bodyFileName("aaaaaaaa-1"))).toBe(true);
    expect(store.files.has(bodyFileName("bbbbbbbb-2"))).toBe(true);
    expect(store.files.has(bodyFileName("cccccccc-3"))).toBe(false);
  });

  it("prunes as before when there is no backup, or it is not JSON", async () => {
    store.seed(bodyFileName("bbbbbbbb-2"), "orphan");
    await pruneBodies([{ findings: [] }]);
    expect(store.files.has(bodyFileName("bbbbbbbb-2"))).toBe(false);
    store.seed(bodyFileName("bbbbbbbb-2"), "orphan");
    store.files.set("findings.bak.json", "{ not json");
    await pruneBodies([{ findings: [] }]);
    expect(store.files.has(bodyFileName("bbbbbbbb-2"))).toBe(false);
  });
});

describe("a kept answer's file (59.0)", () => {
  const ID = "aaaaaaaa-1";
  const kept = (body?: string) => ({ id: ID, ...(body ? { body } : {}) }) as Finding;
  beforeEach(() => {
    store.reset();
    __resetFindingBodiesForTests();
    __resetStoreHealthForTests();
  });

  it.each(["{ half", "{}", ""])("is told of when it is damaged, and left as it is: %s", async (text) => {
    store.files.set(bodyFileName(ID), text);
    const { findings } = await hydrateBodies([kept()]);
    expect(findings).toEqual([kept()]);
    expect(unreadableStores()).toMatchObject([{ file: bodyFileName(ID) }]);
    await externalizeBodies([{ findings }]);
    expect(store.files.get(bodyFileName(ID))).toBe(text);
  });

  it("is written again from the record when that still has the text", async () => {
    store.files.set(bodyFileName(ID), "{ half");
    const { findings } = await hydrateBodies([kept("the answer")]);
    await externalizeBodies([{ findings }]);
    expect(unreadableStores()).toEqual([]);
    expect(store.peek(bodyFileName(ID))).toBe("the answer");
  });

  it("is written once more when it changed while it was being written", async () => {
    const { write } = store;
    markBodyPending(ID, "first");
    store.write = async (name, text) => {
      store.write = write;
      markBodyPending(ID, "second");
      await write(name, text);
    };
    await externalizeBodies([{ findings: [kept("first")] }]);
    await externalizeBodies([{ findings: [kept("second")] }]);
    expect(store.peek(bodyFileName(ID))).toBe("second");
  });

  it("is waited for when another of the same save failed", async () => {
    const { write } = store;
    let refuse = () => {};
    let settled = false;
    markBodyPending(ID, "one");
    markBodyPending("bbbbbbbb-2", "two");
    store.write = (name) => (name === bodyFileName(ID) ? Promise.reject(new Error("disk full")) : new Promise((_, reject) => (refuse = () => reject(new Error("disk full")))));
    const docs = [{ findings: [kept("one"), { id: "bbbbbbbb-2", body: "two" } as Finding] }];
    const save = externalizeBodies(docs).catch(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);
    refuse();
    await save;
    store.write = write;
    await externalizeBodies(docs);
    expect([ID, "bbbbbbbb-2"].map((id) => store.peek(bodyFileName(id)))).toEqual(["one", "two"]);
  });

  it("is written when it changed while it was being read for a copy of the document (60.0)", async () => {
    markBodyPending(ID, "first");
    await externalizeBodies([{ findings: [kept("first")] }]);
    const { read } = store;
    store.read = async (name) => {
      const text = await read(name);
      markBodyPending(ID, "second");
      return text;
    };
    await hydrateBodies([kept("first")]);
    store.read = read;
    await externalizeBodies([{ findings: [kept("second")] }]);
    expect(store.peek(bodyFileName(ID))).toBe("second");
  });

  it("has the newest text, not the one another document's save finds in the index, nor the one on the disk", async () => {
    markBodyPending(ID, "first");
    await externalizeBodies([{ findings: [kept("first")] }]);
    markBodyPending(ID, "second");
    // Read again before it is written: a rename.
    expect((await hydrateBodies([kept("second")])).findings[0]!.body).toBe("second");
    await externalizeBodies([{ findings: [kept("first")] }]);
    expect(store.peek(bodyFileName(ID))).toBe("second");
  });
});
