import { describe, expect, it } from "vitest";
import { buildDocumentMapInstructions } from "./agent-view-context";
import { docCache } from "./doc-cache";
describe("document map", () => {
  it("does not present a 200-page scan as 'unindexed pp. 1–61' only", () => {
    docCache.clear();
    docCache.set({ path: "/s.pdf", name: "s.pdf", kind: "pdf", page_count: 200, totalPages: 200, stamp: "s",
      pages: Array.from({ length: 200 }, (_, i) => ({ page: i + 1, text: "", needs_vision: true, has_table: false })),
      outline: [], links: [], figures: [] } as never);
    const map = buildDocumentMapInstructions("/s.pdf");
    expect(map).toMatch(/1[–-]200|200/);
  });
});
