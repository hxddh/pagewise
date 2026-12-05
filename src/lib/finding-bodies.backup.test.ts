import { beforeEach, describe, expect, it } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";
import { __resetFindingBodiesForTests, pruneBodies } from "./finding-bodies";
import { bodyFileName } from "./atomic-store";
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
