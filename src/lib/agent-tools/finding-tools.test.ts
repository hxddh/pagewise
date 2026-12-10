// @isolate — reads the per-document finding and page caches as a fresh run sees them;
// another file sharing the module graph leaves entries behind.
import { asSchema } from "ai";
import { beforeEach, describe, expect, it } from "vitest";


import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";
import {
  __resetFindingStoreForTests,
  activeFindings,
  getFindings,
  loadFindings,
} from "../finding-store";
import { PRUNE_DOCUMENT_TOOLS, RECORD_TOOL } from "../document-tool-names";

const PATH = "/docs/paper.pdf";

function loadDoc() {
  docCache.set({
    path: PATH,
    name: "paper.pdf",
    kind: "pdf",
    page_count: 9,
    stamp: "stamp-1",
    pages: [],
    outline: [],
    links: [],
    figures: [],
  } as never);
}

const options = { context: { defaultDocPath: PATH } } as never;

beforeEach(async () => {
  __resetFindingStoreForTests();
  loadDoc();
  // An open document's record is in memory, as the workbench loads it on open.
  await loadFindings(PATH);
});

/**
 * The two tools that write.
 *
 * The store's own tests cover what it stores. These cover the seam the store
 * cannot see: what the model is actually allowed to send, and what the run
 * pays for a write.
 */
describe("the writing tools", () => {
  it("refuses a claim with no pages at the schema, not just at the store", async () => {
    // Belt and braces on the one requirement this record cannot bend. The store
    // also refuses it, but a schema refusal is reported back to the model as a
    // validation error it can correct, rather than as a silent no-op.
    const { record } = createDocumentTools(newReadBudget()) as never as {
      record: { inputSchema: unknown };
    };
    // Through the same `validate` the SDK runs before executing a call: the
    // schema is a `jsonSchema()` wrapper since `compactToolSchemas`, so there
    // is no `safeParse` to reach for.
    const accepts = async (value: unknown) =>
      (await asSchema(record.inputSchema as never).validate?.(value))?.success ?? false;
    expect(await accepts({ pages: [], claim: "something" }), "empty pages must not validate").toBe(
      false,
    );

    expect(await accepts({ pages: [3], claim: "something" })).toBe(true);
  });

  it("writes a finding without charging the read budget", async () => {
    // The read budget caps how much of the document one run may pull into
    // context. Writing pulls nothing, so charging it would make recording
    // compete with reading for the same allowance — and the agent would learn
    // to stop recording in exactly the long runs where the record helps most.
    const budget = newReadBudget();
    const tools = createDocumentTools(budget) as never as Record<
      string,
      { execute: (i: unknown, o: unknown) => Promise<unknown> }
    >;

    const before = budget.used;
    const result = (await tools.record!.execute(
      { pages: [4, 2], claim: "The trial ran for eight weeks.", evidence: "…eight-week…" },
      options,
    )) as { recorded: boolean; pages: number[] };

    expect(result.recorded).toBe(true);
    expect(result.pages).toEqual([2, 4]);
    expect(budget.used, "a write must not consume the read allowance").toBe(before);
    expect(getFindings(PATH)).toHaveLength(1);
  });

  it("supersedes an earlier claim through record with replaces", async () => {
    const tools = createDocumentTools(newReadBudget()) as never as Record<
      string,
      { execute: (i: unknown, o: unknown) => Promise<unknown> }
    >;
    const first = (await tools.record!.execute(
      { pages: [2], claim: "Six weeks." },
      options,
    )) as { id: string };

    const revision = (await tools.record!.execute(
      { replaces: first.id, pages: [5], claim: "Eight weeks.", why: "Page 5 states it directly." },
      options,
    )) as { recorded: boolean; replaced: string };

    expect(revision.recorded).toBe(true);
    expect(revision.replaced).toBe(first.id);
    // Both kept, one active.
    expect(getFindings(PATH)).toHaveLength(2);
    expect(activeFindings(PATH).map((f) => f.claim)).toEqual(["Eight weeks."]);
  });

  it("reports rather than throws when a revision cannot be applied", async () => {
    // A refused write must not end the run. The model gets a reason and can
    // carry on answering.
    const tools = createDocumentTools(newReadBudget()) as never as Record<
      string,
      { execute: (i: unknown, o: unknown) => Promise<unknown> }
    >;
    const result = (await tools.record!.execute(
      { replaces: "no-such-id", pages: [1], claim: "x" },
      options,
    )) as { recorded: boolean; reason: string };
    expect(result.recorded).toBe(false);
    expect(result.reason).toMatch(/no entry no-such-id/i);
  });

  it("refuses a page past the end of the document, and names the real range", async () => {
    // The 11.0 review wrote `note_finding({ pages: [999] })` against a
    // three-page file and got `recorded: true`. A claim on a page that does
    // not exist is exactly as untraceable as one with no page at all — and it
    // would have been told to the model as known on the next question.
    docCache.set({
      path: PATH,
      name: "paper.pdf",
      kind: "pdf",
      totalPages: 3,
      stamp: "stamp-1",
      pages: [],
    } as never);
    const tools = createDocumentTools(newReadBudget()) as never as Record<
      string,
      { execute: (i: unknown, o: unknown) => Promise<unknown> }
    >;
    const noted = (await tools.record!.execute(
      { pages: [999], claim: "Nothing here." },
      options,
    )) as { recorded: boolean; reason?: string };
    expect(noted.recorded).toBe(false);
    expect(noted.reason).toMatch(/999/);
    expect(noted.reason).toMatch(/1–3/);
    expect(getFindings(PATH)).toHaveLength(0);

    const ok = (await tools.record!.execute(
      { pages: [3], claim: "The last page." },
      options,
    )) as { recorded: boolean; id: string };
    expect(ok.recorded).toBe(true);

    const revised = (await tools.record!.execute(
      { replaces: ok.id, pages: [2, 4], claim: "Still wrong." },
      options,
    )) as { recorded: boolean; reason?: string };
    expect(revised.recorded).toBe(false);
    expect(revised.reason).toMatch(/\b4\b/);
    expect(activeFindings(PATH).map((f) => f.claim)).toEqual(["The last page."]);
  });

  it("keeps finding results out of the history pruner", () => {
    // Everything in PRUNE_DOCUMENT_TOOLS gets replaced by a one-line summary in
    // persisted history. These results are already one line — and they carry
    // the id that a later revise_finding has to name. Pruning it would leave
    // the agent able to see it was wrong and unable to say which claim it was
    // wrong about.
    expect(PRUNE_DOCUMENT_TOOLS.has(RECORD_TOOL)).toBe(false);
  });
});
