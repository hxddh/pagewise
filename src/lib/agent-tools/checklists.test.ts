import { beforeEach, describe, expect, it } from "vitest";
import { useMemoryStoreBackend } from "../store-testkit";
import { __resetChecklistStoreForTests, saveChecklist } from "../saved-checklists";
import { searchChecklists } from "./checklists";

useMemoryStoreBackend();

beforeEach(() => {
  __resetChecklistStoreForTests();
});

/** The assistant reaches the reader's checklists through `search` (45.0). */
describe("the reader's checklists, for the assistant", () => {
  it("lists the built-in playbooks and the reader's own", async () => {
    await saveChecklist("# NDA review\n- Term: how long it lasts\n- Carve-outs");
    const { checklists } = (await searchChecklists(undefined, "en")) as { checklists: Array<{ id: string; name: string; items: number; kind: string }> };
    expect(checklists.map((c) => c.kind)).toEqual(["built-in", "built-in", "built-in", "saved"]);
    expect(checklists[0]).toMatchObject({ id: "contract-risk", name: "Contract Risk Review" });
    expect(checklists[3]).toMatchObject({ name: "NDA review", items: 2 });
  });

  it("returns the one named, with the same instructions the Record panel's button sends", async () => {
    await saveChecklist("# NDA review\n- Term: how long it lasts\n- Carve-outs");
    const out = (await searchChecklists("nda", "en")) as { checklist: { name: string }; run: string };
    expect(out.checklist.name).toBe("NDA review");
    expect(out.run).toMatch(/call `record`/);
    expect(out.run).toContain("Term: how long it lasts");
    // The reader's pasted text is fenced as data, as the panel fences it.
    expect(out.run).toMatch(/<data|```|BEGIN/i);
  });

  it("names the built-in playbooks in the reader's language", async () => {
    const out = (await searchChecklists("contract-risk", "zh-CN")) as { checklist: { name: string }; run: string };
    expect(out.checklist.name).toBe("合同风险审查");
    expect(out.run).toMatch(/^请按以下核查清单/);
  });

  it("says what it could not find, and lists what there is", async () => {
    const out = (await searchChecklists("lease", "en")) as { notFound: string; checklists: Array<{ id: string }> };
    expect(out.notFound).toBe("lease");
    expect(out.checklists.map((c) => c.id)).toContain("contract-risk");
  });
});
