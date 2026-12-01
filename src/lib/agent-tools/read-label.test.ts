import { describe, expect, it } from "vitest";
import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";

/** read_pdf_page({ label }) (v31.3): a label is a page, or the model is told it is not. */
const PATH = "/docs/e.pdf";
const options = { context: { defaultDocPath: PATH } } as never;
const load = (pageLabels?: string[]) => {
  docCache.clear();
  docCache.set({ path: PATH, name: "e.pdf", kind: "pdf", totalPages: 20, stamp: "s", ...(pageLabels ? { pageLabels } : {}),
    pages: Array.from({ length: 20 }, (_, i) => ({ page: i + 1, text: `PAGE-${i + 1} ` + "lorem ipsum ".repeat(30), source: "ocr" as const })) } as never);
};
type Read = { page: number; note?: string };

describe("read_pdf_page by label", () => {
  it("reads sheet 12 for label 12 in a document that prints no labels, not page 1", async () => {
    load();
    const out = (await (createDocumentTools(newReadBudget()) as any).read_pdf_page.execute({ label: "12" }, options)) as Read;
    expect(out.page).toBe(12);
  });
  it("says a label was not found even when the page also needs its OCR note", async () => {
    load(Array.from({ length: 20 }, (_, i) => ["i", "ii", "iii"][i] ?? String(i - 2)));
    const out = (await (createDocumentTools(newReadBudget()) as any).read_pdf_page.execute({ label: "xiv" }, options)) as Read;
    expect(out.note).toMatch(/not found/);
  });
});
