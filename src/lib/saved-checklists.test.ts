import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ data: new Map<string, unknown>(), saves: 0 }));
vi.mock("./atomic-store", () => ({
  writeAnew: (_file: string, _runtime: unknown, write: () => Promise<unknown>) => write(),
  createAtomicStore: (file: string) => {
    expect(file).toBe("reader-context.json");
    return {
      get: async (k: string) => disk.data.get(k),
      set: async (k: string, v: unknown) => void disk.data.set(k, JSON.parse(JSON.stringify(v))),
      save: async () => void (disk.saves += 1),
    };
  },
}));

import {
  MAX_SAVED_CHECKLISTS,
  __resetChecklistStoreForTests,
  checklistName,
  loadChecklists,
  removeChecklist,
  sanitizeChecklists,
  saveChecklist,
} from "./saved-checklists";

beforeEach(() => {
  disk.data.clear();
  disk.saves = 0;
  __resetChecklistStoreForTests();
});

describe("the reader's saved checklists (v44)", () => {
  it("keeps a run checklist, newest first, and the same text only once", async () => {
    await saveChecklist("## Vendor review\n- Cap: liability cap", 1);
    await saveChecklist("- Termination notice", 2);
    await saveChecklist("## Vendor review\n- Cap: liability cap", 3);
    const list = await loadChecklists();
    expect(list.map((c) => c.name)).toEqual(["Vendor review", "Termination notice"]);
    expect(list[0]!.savedAt).toBe(3);
    expect(disk.saves).toBe(3);
  });

  it("stays small: the oldest falls off", async () => {
    for (let i = 0; i < MAX_SAVED_CHECKLISTS + 3; i += 1) await saveChecklist(`- Item ${i}`, i);
    const list = await loadChecklists();
    expect(list).toHaveLength(MAX_SAVED_CHECKLISTS);
    expect(list[0]!.text).toBe(`- Item ${MAX_SAVED_CHECKLISTS + 2}`);
  });

  it("keeps the whole of a long one, and never a part (61.0)", async () => {
    const text = Array.from({ length: 120 }, (_, i) => `- Item ${i}: what the contract says of the matter, and on which page`).join("\n");
    expect((await saveChecklist(text, 1))[0]!.text).toBe(text);
    expect((await loadChecklists())[0]!.text).toBe(text);
    expect(await saveChecklist("- A long one\n".repeat(9_000), 2)).toHaveLength(1);
  });

  it("forgets one on request, and ignores blank text", async () => {
    const [kept] = await saveChecklist("- One", 1);
    expect(await saveChecklist("   ")).toHaveLength(1);
    expect(await removeChecklist(kept!.id)).toEqual([]);
  });

  it("reads corrupt data as nothing rather than failing the panel", () => {
    expect(sanitizeChecklists("nope")).toEqual([]);
    expect(sanitizeChecklists([{ id: 1 }, { id: "a", text: "- x", savedAt: 1 }])).toEqual([
      { id: "a", text: "- x", name: "x", savedAt: 1 },
    ]);
    expect(checklistName("\n  1. First item\n- second")).toBe("First item");
  });
});
