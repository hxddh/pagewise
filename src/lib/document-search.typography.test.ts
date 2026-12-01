import { describe, expect, it } from "vitest";
import { searchDocumentPages } from "./document-search";
import { searchForAgent } from "../document/search";
describe("search: typographic apostrophes/hyphens", () => {
  it("DocumentSearch finds Seller's in a PDF that typesets Seller’s", () => {
    expect(searchDocumentPages([{ page: 4, text: "the Seller’s obligations" }] as never, "Seller's obligations", 200).length).toBe(1);
  });
  it("DocumentSearch finds non-compete typeset with U+2010", () => {
    expect(searchDocumentPages([{ page: 4, text: "The non‐compete clause" }] as never, "non-compete", 200).length).toBe(1);
  });
  it("assistant search does not lose the curly-apostrophe page when another page matches exactly", () => {
    const pages = [
      { page: 1, text: "Summary: the Seller's obligations are listed below." },
      { page: 7, text: "7.2 The Seller’s obligations include delivery within 30 days." },
    ];
    expect(searchForAgent(pages, "Seller's obligations", 13).map((h) => h.page)).toContain(7);
  });
});
