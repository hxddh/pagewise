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
});
