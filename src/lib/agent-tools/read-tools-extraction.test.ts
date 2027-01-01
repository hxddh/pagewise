import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalToolOutput } from "./final-output-testkit";

// The extraction a fast-shell open starts in the background, resolved by the test.
const pending = vi.hoisted(() => ({ extraction: null as Promise<void> | null }));
vi.mock("../load-document", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../load-document")>()),
  waitForDocumentExtraction: async () => {
    if (pending.extraction) await pending.extraction;
  },
}));

// The figure path's billed vision calls; which figures a page offers stays real.
vi.mock("../read-figure", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../read-figure")>();
  return {
    ...actual,
    lookImage: vi.fn(async () => ({ bytes: new Uint8Array([1]), mediaType: "image/jpeg" })),
    describeImage: vi.fn(async () => "A bar chart."),
  };
});
vi.mock("../../model/roles", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureRole: vi.fn(async () => ({ capabilities: { vision: false, tools: true } })),
}));
vi.mock("../../model/vision", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  visionAvailable: vi.fn(async () => true),
}));

import { createDocumentTools, newReadBudget } from "./index";
import { describeImage, lookImage } from "../read-figure";
import { docCache } from "../doc-cache";
import type { DocHeading } from "../types";

const PATH = "/docs/extracting.pdf";
const options = { context: { defaultDocPath: PATH } } as never;
const OUTLINE: DocHeading[] = [
  { title: "1 Introduction", page: 1, level: 1 },
  { title: "2 Methods", page: 4, level: 1 },
];
const FIGURE = { page: 2, rect: { x: 40, y: 400, width: 400, height: 300 } };

function commit(extracted: boolean) {
  docCache.set({
    path: PATH,
    name: "extracting.pdf",
    kind: "pdf",
    totalPages: 10,
    stamp: "s",
    // What onFastShell commits: empty pages, no outline, no figures.
    outline: extracted ? OUTLINE : [],
    figures: extracted ? [FIGURE] : [],
    ...(extracted ? {} : { extracting: true }),
    pages: Array.from({ length: 10 }, (_, i) => ({
      page: i + 1,
      text: extracted ? `PAGE-${i + 1} ` + "lorem ipsum dolor sit amet ".repeat(20) : "",
      source: "native" as const,
    })),
  } as never);
}

/** Open on the fast shell; the full extraction lands 20 ms later. */
function fastShellThenExtract() {
  commit(false);
  pending.extraction = new Promise<void>((resolve) =>
    setTimeout(() => {
      commit(true);
      resolve();
    }, 20),
  );
}

const tools = () => createDocumentTools(newReadBudget()) as any;

// A tool that did not wait leaves the extraction pending; let it land before
// the next test commits its own shell.
afterEach(async () => {
  await pending.extraction;
});

beforeEach(() => {
  docCache.clear();
  pending.extraction = null;
  vi.mocked(describeImage).mockClear();
  vi.mocked(lookImage).mockClear();
});

describe("read tools used while the document is still extracting", () => {
  it("outline waits and reports the real outline, not every page unindexed", async () => {
    fastShellThenExtract();
    const out = await finalToolOutput<any>(tools().outline.execute({}, options));
    expect(out.unindexedPageCount ?? 0).toBe(0);
    expect(out.bookmarks?.length ?? 0).toBe(2);
  });

  it("read waits and finds a section heading the extraction delivers", async () => {
    fastShellThenExtract();
    const out = await tools().read.execute({ section: "2 Methods" }, options);
    expect(out.section).toBe("2 Methods");
    expect(out.pages[0].text).toContain("PAGE-4 ");
  });

  it("look waits and crops the figure the extraction delivers", async () => {
    fastShellThenExtract();
    const out = await tools().look.execute({ page: 2, figure: 1 }, options);
    expect(out).toMatchObject({ target: "figure", figure: 1, description: "A bar chart." });
    expect(vi.mocked(lookImage).mock.calls[0]![3]).toEqual(FIGURE.rect);
  });
});

describe("outline's section map", () => {
  it("is not built for a short document, which the model is told to read instead", async () => {
    commit(true);
    const out = await finalToolOutput<any>(tools().outline.execute({ sections: true }, options));
    expect(out.sectionMap).toBeUndefined();
    expect(out.sectionMapNote ?? out.note ?? JSON.stringify(out)).toContain("10-page document: read it instead");
  });
});
