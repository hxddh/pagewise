// @isolate — reads the per-document finding and page caches as a fresh run sees them;
// another file sharing the module graph leaves entries behind.
import { asSchema } from "ai";
import { beforeEach, describe, expect, it } from "vitest";


import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";
import {
  __resetFindingStoreForTests,
  activeFindings,
  addFinding,
  confirmFinding,
  findingHandle,
  getFindings,
  loadFindings,
  setFindingStruck,
} from "../finding-store";
import { buildRecordInstructions } from "../agent-record-context";
import { renderSearchText } from "./model-output";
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
    expect(await accepts({ op: "add", pages: [], claim: "something" }), "empty pages must not validate").toBe(
      false,
    );

    expect(await accepts({ op: "add", pages: [3], claim: "something" })).toBe(true);
    // What the call does is said, not inferred (45.0).
    expect(await accepts({ pages: [3], claim: "something" }), "op is required").toBe(false);
    expect(await accepts({ op: "amend", pages: [3], claim: "something" })).toBe(false);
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
      { op: "replace", id: first.id, pages: [5], claim: "Eight weeks.", why: "Page 5 states it directly." },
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
      { op: "replace", id: "no-such-id", pages: [1], claim: "x" },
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
      { op: "replace", id: ok.id, pages: [2, 4], claim: "Still wrong." },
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

type Exec = Record<string, { execute: (i: unknown, o: unknown) => Promise<unknown> }>;

describe("the agent sees its whole record (v44)", () => {
  it("lists every live entry, newest first, paged, with ids and trust", async () => {
    for (let i = 1; i <= 60; i += 1) addFinding(PATH, { pages: [1 + (i % 9)], claim: `Claim number ${i}.`, evidence: "", stamp: "stamp-1", group: "G", key: `K${i}` });
    const all = getFindings(PATH);
    setFindingStruck(PATH, all[0]!.id, true);
    const budget = newReadBudget();
    const tools = createDocumentTools(budget) as never as Exec;
    const seen: string[] = [];
    let offset: number | undefined;
    let pages = 0;
    do {
      const out = (await tools.search!.execute({ in: ["record"], maxResults: 25, ...(offset !== undefined ? { offset } : {}) }, options)) as {
        hits: Array<{ id: string; snippet: string; trust: string; in: string; pages: number[] }>;
        total: number;
        retracted: number;
        next?: { offset: number };
      };
      expect(out.total).toBe(59);
      expect(out.retracted).toBe(1);
      for (const h of out.hits) {
        expect(h.in).toBe("record");
        expect(h.trust).toBe("unverified");
        seen.push(h.snippet);
      }
      if (pages === 0) expect(renderSearchText(out as never)).toMatch(/^25 hits \(truncated[^\n]*\nRecord: 59 entries, 1 struck or replaced not listed\n- \[\w{6} · p\d · unverified · G › K60\] Claim number 60\./);
      offset = out.next?.offset;
      pages += 1;
    } while (offset !== undefined);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(59);
    expect(seen[0]).toBe("Claim number 60.");
    expect(seen).not.toContain("Claim number 1.");
    expect(budget.used, "a listing lands in context like any search").toBeGreaterThan(0);
  });

  it("narrows the listing to a page range", async () => {
    addFinding(PATH, { pages: [2], claim: "On two.", evidence: "", stamp: "stamp-1" });
    addFinding(PATH, { pages: [7], claim: "On seven.", evidence: "", stamp: "stamp-1" });
    const tools = createDocumentTools(newReadBudget()) as never as Exec;
    const out = (await tools.search!.execute({ in: ["record"], pages: "5-9" }, options)) as { hits: Array<{ snippet: string }> };
    expect(out.hits.map((h) => h.snippet)).toEqual(["On seven."]);
    // A search with no words anywhere else still finds nothing.
    expect(((await tools.search!.execute({ in: ["text"] }, options)) as { hits: unknown[] }).hits).toEqual([]);
  });

  it("tells the agent how to see what the note leaves out", () => {
    for (let i = 0; i < 40; i += 1) addFinding(PATH, { pages: [1], claim: `A fairly long claim about the document, entry ${i}, padded out to cost budget.`, evidence: "", stamp: "stamp-1" });
    expect(buildRecordInstructions(PATH)).toMatch(/older entries not shown; search with in \["record"\] and no query lists them all/);
  });
});

describe("the agent withdraws its own entry (v44)", () => {
  it("strikes it, keeps it visible with why, and the reader can lift it", async () => {
    const tools = createDocumentTools(newReadBudget()) as never as Exec;
    const first = (await tools.record!.execute({ pages: [2], claim: "Six weeks." }, options)) as { id: string };
    const out = (await tools.record!.execute({ op: "withdraw", id: first.id, why: "Misread the table." }, options)) as { withdrawn?: string };
    expect(out.withdrawn).toBe(first.id);
    const entry = getFindings(PATH)[0]!;
    expect(entry).toMatchObject({ struck: true, why: "Misread the table.", claim: "Six weeks." });
    expect(activeFindings(PATH)).toHaveLength(0);
    // Twice is refused, not silently repeated.
    expect(((await tools.record!.execute({ op: "withdraw", id: first.id }, options)) as { reason: string }).reason).toMatch(/already struck/);
    setFindingStruck(PATH, entry.id, false);
    expect(activeFindings(PATH)).toHaveLength(1);
  });

  it("never touches an entry the reader wrote, confirmed, or that was seeded", async () => {
    const reader = addFinding(PATH, { pages: [1], claim: "Mine.", evidence: "", stamp: "stamp-1", author: "reader" })!;
    const vouched = addFinding(PATH, { pages: [1], claim: "Checked.", evidence: "", stamp: "stamp-1" })!;
    confirmFinding(PATH, vouched.id);
    const sample = addFinding(PATH, { pages: [1], claim: "Seeded.", evidence: "", stamp: "stamp-1", origin: "sample" })!;
    const tools = createDocumentTools(newReadBudget()) as never as Exec;
    for (const f of [reader, vouched, sample]) {
      const out = (await tools.record!.execute({ op: "withdraw", id: findingHandle(f.id) }, options)) as { recorded: boolean; reason: string };
      expect(out.recorded).toBe(false);
      expect(out.reason).toMatch(/reader wrote or confirmed/);
    }
    expect(getFindings(PATH).some((f) => f.struck)).toBe(false);
    expect(((await tools.record!.execute({ op: "withdraw", id: "zzzzzz" }, options)) as { reason: string }).reason).toMatch(/no entry/);
  });

  it("still needs pages and a claim to write", async () => {
    const tools = createDocumentTools(newReadBudget()) as never as Exec;
    expect(((await tools.record!.execute({ claim: "x" }, options)) as { reason: string }).reason).toMatch(/pages and claim/);
  });
});

describe("record says what it does (45.0)", () => {
  it("asks for the entry when replacing or withdrawing without one", async () => {
    const tools = createDocumentTools(newReadBudget()) as never as Record<string, { execute: (i: unknown, o: unknown) => Promise<unknown> }>;
    const opts = { context: { defaultDocPath: "/docs/none.pdf" }, toolCallId: "c" };
    expect(await tools.record!.execute({ op: "replace", pages: [1], claim: "x" }, opts)).toMatchObject({
      recorded: false,
      reason: "pass the id of the entry to replace",
    });
    expect(await tools.record!.execute({ op: "withdraw" }, opts)).toMatchObject({
      recorded: false,
      reason: "pass the id of the entry to withdraw",
    });
  });
});
