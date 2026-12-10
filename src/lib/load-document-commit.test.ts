import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A silent hot-reload (30.0) clears checks and anchors *before* the reload,
 * while the chat stays mounted and `docCache` still holds the old stamp — so a
 * chip re-checking in that window pins the pre-reload snapshot and caches it.
 * The commit that writes the new stamp is the one moment that is certain to
 * come after every such read, so that is where they are forgotten (30.1).
 */
const clearChecks = vi.fn();
const clearAnchors = vi.fn();
vi.mock("./citation-check-store", () => ({ clearCitationChecks: (p?: string) => clearChecks(p) }));
vi.mock("./finding-anchor-cache", () => ({ clearFindingAnchors: (p?: string) => clearAnchors(p) }));
vi.mock("../document/index-queue", () => ({ scheduleIndex: () => {} }));

const { commitLoadedDocument } = await import("./load-document");
const { docCache } = await import("./doc-cache");

const doc = (stamp: string) => ({
  path: "/docs/paper.pdf",
  name: "paper.pdf",
  kind: "pdf" as const,
  pages: [{ page: 1, text: "x" }],
  totalPages: 1,
  stamp,
});

beforeEach(() => {
  docCache.clear();
  clearChecks.mockClear();
  clearAnchors.mockClear();
});

describe("committing a reloaded document", () => {
  it("forgets checks and anchors resolved against the previous stamp", () => {
    commitLoadedDocument(doc("old"), { deferScheduleIndex: true });
    expect(clearChecks).not.toHaveBeenCalled();
    commitLoadedDocument(doc("new"), { deferScheduleIndex: true });
    expect(docCache.get("/docs/paper.pdf")?.stamp).toBe("new");
    expect(clearChecks).toHaveBeenCalledWith("/docs/paper.pdf");
    expect(clearAnchors).toHaveBeenCalledWith("/docs/paper.pdf");
  });

  it("keeps them when the same snapshot is committed again (fast shell, then full)", () => {
    commitLoadedDocument(doc("same"), { deferScheduleIndex: true });
    commitLoadedDocument(doc("same"), { deferScheduleIndex: true });
    expect(clearChecks).not.toHaveBeenCalled();
  });
});
