import { afterEach, describe, expect, it } from "vitest";
import { docCache } from "./doc-cache";
import { locateAcrossOnPagesWithItems, locateOnPage } from "./struck-runs";
import { locateAcrossPages } from "./quote-locate";
import type { TextItemRect } from "./types";

/**
 * Honest quotes on revised pages (v31 R-02). `read_pdf_page` hands the model
 * a revised page with its deletions as `<s>…</s>`, so an honest quote of the
 * clause around a deletion may leave the struck word out while the page's
 * runs still carry it.
 */
const PATH = "/docs/revised.pdf";
const run = (text: string, y = 600): TextItemRect => ({ text, rect: { x: 72, y, width: 420, height: 12 } });

function revisedPage(pages: string[]): void {
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "revised.pdf",
    kind: "pdf",
    totalPages: pages.length,
    pages: pages.map((text, i) => ({ page: i + 1, text, source: "native" as const })),
  });
}

afterEach(() => docCache.clear());

describe("locateOnPage (v31 R-02)", () => {
  it("finds a quote that left out the struck word, among runs that still carry it", () => {
    revisedPage(["Setup fee: <s>$500</s> $350 per site."]);
    const items = [run("Setup fee: $500 $350 per site.")];
    const found = locateOnPage(PATH, 1, items, "Setup fee: $350 per site");
    expect(found.outcome.status).toBe("located");
    expect(found.items[0]!.text).not.toContain("$500");
    expect(found.items[0]!.rect).toEqual(items[0]!.rect);
  });

  it("takes out a struck 5% without touching the -5% that replaced it (v34)", () => {
    revisedPage(["Change: <s>5%</s> -5% year on year."]);
    const items = [run("Change: 5% -5% year on year.")];
    const found = locateOnPage(PATH, 1, items, "Change: -5% year on year");
    expect(found.outcome.status).toBe("located");
    expect(found.items[0]!.text).toContain("-5%");
    expect(found.items[0]!.text).not.toMatch(/(?<!-)5%/);
  });

  it("leaves a page without deletions, and words that are not on the page, as they were", () => {
    revisedPage(["Setup fee: $350 per site."]);
    const items = [run("Setup fee: $350 per site.")];
    expect(locateOnPage(PATH, 1, items, "Setup fee: $350 per site").items).toBe(items);
    expect(locateOnPage(PATH, 1, items, "Setup fee: $990 per site").outcome.status).toBe("absent");
  });

  it("keeps a struck phrase that also stands unstruck on the page", () => {
    revisedPage(["The fee is <s>payable monthly</s> payable yearly. Rent is payable monthly."]);
    const items = [run("The fee is payable monthly payable yearly. Rent is payable monthly.")];
    expect(locateOnPage(PATH, 1, items, "The fee is payable yearly").outcome.status).toBe("absent");
  });
});

describe("locateAcrossOnPagesWithItems (v31.1)", () => {
  it("finds a quote across a page break that left out a struck word, as locateOnPage does on one page", () => {
    revisedPage(["Either party may terminate this <s>Lease</s> Agreement by giving", "ninety days written notice to the other party."]);
    const a = [run("Either party may terminate this Lease Agreement by giving")];
    const b = [run("ninety days written notice to the other party.")];
    const quote = "… terminate this Agreement by giving ninety days written notice";
    expect(locateAcrossPages(a, b, quote)).toBeNull();
    const found = locateAcrossOnPagesWithItems(PATH, 1, a, b, quote)?.located;
    expect(found?.status).toBe("located");
    expect(found?.first.rects).toEqual([a[0]!.rect]);
    expect(locateAcrossOnPagesWithItems(PATH, 1, a, b, "terminate this Agreement by giving sixty days written notice")).toBeNull();
  });
});
