import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDocumentTools, newReadBudget, type ReadBudget } from "./index";
import { docCache } from "../doc-cache";
import { addMark, __resetMarkStoreForTests } from "../mark-store";
import type { LoadedDocument } from "../types";

/**
 * What rides along beside the page text, and what it costs.
 *
 * Two things were wrong and they compound. The range reader computed marks and
 * links over its whole range without asking which pages had actually returned
 * text, so a page deduplicated down to a one-line marker still shipped every
 * mark on it — the dedup saved the page and the attachments resent a piece of
 * it. And a mark's text had no cap on this path, though the outline path caps
 * it at 120 characters, even though a mark's text is by definition a passage of
 * the very page being read.
 *
 * These assert the two invariants directly: attachments follow delivery, and a
 * mark is a pointer rather than a second copy.
 */

const PATH = "/tmp/attachments.pdf";
const PAGE_TEXT = (n: number) => `Page ${n}. ${"lorem ipsum ".repeat(60)}`;
const LONG_PASSAGE = "z".repeat(500);

function loadDoc(totalPages = 4): LoadedDocument {
  const doc: LoadedDocument = {
    path: PATH,
    name: "attachments.pdf",
    kind: "pdf",
    totalPages,
    pages: Array.from({ length: totalPages }, (_, i) => ({
      page: i + 1,
      text: PAGE_TEXT(i + 1),
    })),
  };
  docCache.set(doc);
  return doc;
}

type ToolMap = ReturnType<typeof createDocumentTools>;

async function call(tools: ToolMap, name: keyof ToolMap, input: Record<string, unknown>) {
  const tool = tools[name] as unknown as {
    execute: (i: unknown, o: unknown) => Promise<unknown>;
  };
  return (await tool.execute(input, { context: { defaultDocPath: PATH } })) as Record<
    string,
    unknown
  >;
}

type MarkOut = { page: number; text: string; note?: string };

describe("attachments beside a read", () => {
  let budget: ReadBudget;
  let tools: ToolMap;

  beforeEach(() => {
    loadDoc();
    // Not forgetMarks: since 16.0 it keeps marks a write has not yet stored.
    __resetMarkStoreForTests();
    addMark(PATH, {
      page: 2,
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      text: LONG_PASSAGE,
      note: "worth comparing",
      stamp: "",
    });
    budget = newReadBudget();
    tools = createDocumentTools(budget);
  });

  afterEach(() => {
    __resetMarkStoreForTests();
    docCache.clear();
  });

  it("carries marks for the pages a read delivers, and only those", async () => {
    const range = await call(tools, "read", { pages: "1-3", maxChars: 60_000 });
    expect((range.marks as MarkOut[] | undefined)?.map((m) => m.page)).toEqual([2]);
    const other = await call(tools, "read", { pages: 3 });
    expect(other.marks).toBeUndefined();
  });

  it("carries a mark as a pointer, not a second copy of the passage", async () => {
    const read = await call(tools, "read", { pages: 2 });
    const mark = (read.marks as MarkOut[])[0]!;
    // The whole passage is already in the page text of this very result.
    expect(mark.text.length).toBeLessThanOrEqual(121);
    expect(JSON.stringify(read.pages)).toContain(PAGE_TEXT(2).slice(0, 40));
  });

  it("keeps the reader's own words whole — the note is not the page's text", async () => {
    const read = await call(tools, "read", { pages: 2 });
    const mark = (read.marks as MarkOut[])[0]!;
    expect(mark.note).toBe("worth comparing");
  });

  it("keeps the assistant's own marks apart from the reader's (45.0)", async () => {
    addMark(PATH, {
      page: 2,
      rects: [{ x: 0, y: 20, width: 10, height: 10 }],
      text: "chosen by the assistant",
      stamp: "",
      origin: "assistant",
    });
    const read = await call(tools, "read", { pages: 2 });
    expect((read.marks as MarkOut[]).map((m) => m.text)).toEqual([expect.stringMatching(/^z+/)]);
    expect((read.assistantMarks as MarkOut[]).map((m) => m.text)).toEqual(["chosen by the assistant"]);
  });
});
