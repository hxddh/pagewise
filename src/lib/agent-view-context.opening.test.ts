import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./finding-anchors", () => ({ pageRuns: vi.fn(async () => ({})) }));

import { buildOpeningText, buildViewContextInstructions } from "./agent-view-context";
import { docCache } from "./doc-cache";

const PATH = "/Users/alice/Contracts/lease.pdf";
function open(pages: number, perPage: number, extra: object = {}) {
  docCache.set({
    path: PATH,
    name: "lease.pdf",
    kind: "pdf",
    totalPages: pages,
    stamp: "s",
    outline: [],
    pages: Array.from({ length: pages }, (_, i) => ({ page: i + 1, text: `Page ${i + 1}. ` + "word ".repeat(perPage), source: "native" as const })),
    ...extra,
  } as never);
}

/** Page text with the question (39.0). */
describe("buildOpeningText", () => {
  beforeEach(() => docCache.clear?.());

  it("sends a short document whole and charges it to the budget", () => {
    open(4, 200);
    const got = buildOpeningText(PATH, 2, 120_000);
    expect(got.pages).toEqual([1, 2, 3, 4]);
    expect(got.tokens).toBeGreaterThan(0);
    expect(got.text).toContain("[p1]\nPage 1.");
    expect(got.text).toContain("[p4]\nPage 4.");
    expect(got.text).toContain("your reading budget this run is 120000 tokens");
  });

  it("sends only the page in view when the whole would take more than a quarter of the budget", () => {
    open(60, 400);
    const got = buildOpeningText(PATH, 7, 20_000);
    expect(got.pages).toEqual([7]);
    expect(got.text).toContain("[p7]\nPage 7.");
    expect(got.text).not.toContain("[p8]");
  });

  it("states the size alone when the page in view has no settled text", () => {
    docCache.set({
      path: PATH,
      name: "lease.pdf",
      kind: "pdf",
      totalPages: 60,
      stamp: "s2",
      outline: [],
      pages: Array.from({ length: 60 }, (_, i) => ({ page: i + 1, text: i === 6 ? "" : "word ".repeat(400), source: "native" as const })),
    } as never);
    const got = buildOpeningText(PATH, 7, 20_000);
    expect(got.pages).toEqual([]);
    expect(got.tokens).toBe(0);
    expect(got.text).toContain("Document size: about");
  });

  it("does not send the file's path, only its name", () => {
    const hint = buildViewContextInstructions({ path: PATH, docName: "lease.pdf", totalPages: 4, viewingPage: 1, userText: "q" } as never);
    expect(hint).toContain('"lease.pdf"');
    expect(hint).not.toContain("alice");
  });
});
