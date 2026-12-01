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
describe("search_in_document queries[]", () => {
  it("returns hits for every synonym, not just the first one's", async () => {
    loadDoc(Array.from({ length: 20 }, (_, i) => ({
      page: i + 1,
      text: i === 17 ? "Each party shall hold harmless the other from all claims arising hereunder." : `Clause ${i + 1}. The Supplier shall indemnify the Buyer for losses under this clause.`,
    })));
    const t = createDocumentTools(newReadBudget()) as any;
    const out = await t.search_in_document.execute({ queries: ["indemnify", "hold harmless"] }, options);
    expect(out.hits.map((h: any) => h.page)).toContain(18);
  });
});
