import { describe, expect, it } from "vitest";
import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";

const PATH = "/docs/c.pdf";
const options = { context: { defaultDocPath: PATH } } as never;
function loadDoc(pages: Array<{ page: number; text: string }>) {
  docCache.clear();
  docCache.set({ path: PATH, name: "c.pdf", kind: "pdf", page_count: pages.length, totalPages: pages.length, stamp: "s",
    pages: pages.map((p) => ({ ...p, needs_vision: false, has_table: false })), outline: [], links: [], figures: [] } as never);
}
describe("search queries[]", () => {
  it("returns hits for every synonym, not just the first one's", async () => {
    loadDoc(Array.from({ length: 20 }, (_, i) => ({
      page: i + 1,
      text: i === 17 ? "Each party shall hold harmless the other from all claims arising hereunder." : `Clause ${i + 1}. The Supplier shall indemnify the Buyer for losses under this clause.`,
    })));
    const t = createDocumentTools(newReadBudget()) as any;
    const out = await t.search.execute({ queries: ["indemnify", "hold harmless"] }, options);
    expect(out.hits.map((h: any) => h.page)).toContain(18);
  });

  it("says so when the words are in a language the document is not (52.0)", async () => {
    loadDoc(Array.from({ length: 5 }, (_, i) => ({ page: i + 1, text: `Clause ${i + 1}. The Supplier shall pay a penalty for each day of late delivery under this clause.` })));
    const t = createDocumentTools(newReadBudget()) as any;
    const none = await t.search.execute({ query: "逾期违约金" }, options);
    expect(none.hits).toEqual([]);
    expect(t.search.toModelOutput({ output: none }).value).toContain("The document is in English");
    expect((await t.search.execute({ query: "warranty" }, options)).hint).toBeUndefined();
    expect((await t.search.execute({ queries: ["逾期违约金", "penalty"] }, options)).hint).toBeUndefined();
  });

  it("names the document's sections when nothing was found, and only then (57.0)", async () => {
    loadDoc(Array.from({ length: 5 }, (_, i) => ({ page: i + 1, text: `Clause ${i + 1}. The Supplier shall remedy defects in the goods within thirty days of notice.` })));
    const outline = [
      { title: "Remedies for\nDefective Goods", page: 2, level: 1 },
      { title: "Notice of a \"defect\"", page: 3, level: 2 },
      ...Array.from({ length: 60 }, (_, i) => ({ title: `Detail number ${i + 1} of the schedule`, page: 4, level: 3 })),
      { title: "Limitation of Liability", page: 5, level: 1 },
    ];
    docCache.set({ ...docCache.get(PATH)!, outline } as never);
    const t = createDocumentTools(newReadBudget()) as any;
    const none = await t.search.execute({ query: "warranty" }, options);
    expect(none.hits).toEqual([]);
    const said: string = t.search.toModelOutput({ output: none }).value;
    // Every upper heading, in the document's order, a page's quotes and line breaks out of it, and bounded.
    expect(said).toMatch(/Remedies for Defective Goods; Notice of a 'defect'; Detail number 1 of the schedule; .*Limitation of Liability; …$/);
    expect(none.hint.length).toBeLessThan(600);
    expect((await t.search.execute({ query: "defects" }, options)).hint).toBeUndefined();
    expect((await t.search.execute({ query: "warranty", in: ["record"] }, options)).hint).toBeUndefined();
    // With the other-language hint, both are said.
    const other = await t.search.execute({ query: "保修期限" }, options);
    expect(other.hint).toMatch(/The document is in English[^]*Remedies for Defective Goods/);
  });
});
