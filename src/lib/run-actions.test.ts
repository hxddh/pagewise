import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  marks: [] as Array<{ id: string; page: number; text: string; origin?: string }>,
  entries: [] as Array<{ id: string; author?: string }>,
  looked: new Map<number, { text: string }>(),
}));
vi.mock("./mark-store", async (orig) => ({ ...(await orig<object>()), getMarks: () => store.marks }));
vi.mock("./finding-store", async (orig) => ({ ...(await orig<object>()), activeFindings: () => store.entries }));
vi.mock("./ocr/ocr-service", async (orig) => ({ ...(await orig<object>()), cachedOcrPage: (_: string, page: number) => store.looked.get(page) }));
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const pages = ["The fee is 5%.", "Notice is thirty days.", "", "Signed in Paris."].map((text, i) => ({ page: i + 1, text, source: "text" }));
  const doc = { kind: "pdf", totalPages: 4, path: "/d.pdf", pages };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc, getPages: () => pages }) };
});

import { __resetRunSteeringForTests } from "./agent-steering";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { asksForWhole, runHistory } from "./run-actions";
import { createUsageMetadataTracker, noteOpeningPages } from "./run-metadata";

const part = (toolName: string, output: object) => ({ type: `tool-${toolName}`, toolCallId: "c", state: "output-available", input: {}, output });
const message = (role: "user" | "assistant", ...parts: Array<string | object>) =>
  ({ id: "m", role, parts: parts.map((p) => (typeof p === "string" ? { type: "text", text: p } : p)) }) as unknown as UIMessage;
const user = (text: string) => message("user", text);
const mark = (text: string, page = 1) => ({ id: "k", page, text, origin: "assistant" });

/** A run over these messages: what the model was told, and what the reader is. */
function runOf(...messages: UIMessage[]) {
  const queue = vi.fn();
  const step = checkCitationsOnce({ queue }, "/d.pdf", undefined, runHistory(messages));
  const finish = () => createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[]; coverage?: object };
  return {
    say: (text: string) => step({ text }),
    call: (toolName: string, output: object) => step({ toolCalls: [{ toolName }], toolResults: [{ toolName, output }] }),
    notes: () => queue.mock.calls.map((c) => c[0] as string).filter((n) => n.startsWith("Action check")),
    notDone: () => finish().notDone,
    coverage: () => finish().coverage,
  };
}

beforeEach(() => {
  __resetRunSteeringForTests();
  noteOpeningPages([]);
  store.marks = [];
  store.entries = [];
  store.looked = new Map([[3, { text: " " }]]);
});

describe("what was done, by the results and the stores (59.0)", () => {
  it("an undo said and not made is asked for once, then told", async () => {
    store.marks = [mark("The fee is 5%.")];
    const run = runOf(user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked."), user("Undo that"));
    await run.say("I have removed the highlight.");
    expect(run.notes()).toEqual([expect.stringContaining("`unmark`")]);
    await run.say("The highlight has been removed, as you asked.");
    expect(run.notes()).toHaveLength(1);
    expect(run.notDone()).toEqual(["unmark"]);
    await run.call("show", { shown: false, unmarked: 1 });
    store.marks = [];
    await run.say("The highlight is gone.");
    expect(run.notDone()).toBeUndefined();
  });

  it("\"the same\" is what the reader last asked for, while an answer was written too", async () => {
    const steer = (text: string, id = "s") => ({ type: "steering-message", id, parts: [{ type: "text", text }] });
    const before = (...steers: object[]) => [user("Highlight clause 5"), message("assistant", ...steers, part("record", { recorded: true }), "Recorded."), user("Do the same for clause 10")];
    const run = runOf(...before(steer("Don't highlight it; record the conclusion instead"), steer("Export it", "action-check:1")));
    await run.call("record", { recorded: true });
    await run.say("Clause 10 is in the record.");
    expect(run.notes()).toEqual([]);
    expect(run.notDone()).toBeUndefined();
    const none = runOf(...before(steer("Don't highlight it")));
    await none.say("Clause 10 sets the notice period.");
    expect(none.notes()).toEqual([]);
  });

  it("nothing is asked for where there is nothing to take back", async () => {
    const run = runOf(user("Remove the highlights"));
    await run.say("There were none.");
    expect([run.notes(), run.notDone()]).toEqual([[], undefined]);
  });

  it("an entry is taken back by the record's own answer", async () => {
    store.entries = [{ id: "f1" }];
    const run = runOf(user("把刚才那条记录撤回"));
    await run.say("已将该条记录撤回。");
    expect(run.notes()).toEqual([expect.stringContaining("withdraw")]);
    await run.call("record", { withdrawn: "F1" });
    await run.say("已撤回。");
    expect(run.notDone()).toBeUndefined();
  });

  it("each of several things asked for is checked", async () => {
    const run = runOf(user("Highlight the fee and record the conclusion"));
    await run.call("show", { marked: 1 });
    store.marks = [mark("The fee is 5%.")];
    await run.say("The fee is highlighted and recorded.");
    expect(run.notes()).toEqual([expect.stringMatching(/nothing was recorded/)]);
    expect(run.notes()[0]).not.toMatch(/nothing was marked/);
    await run.say("Done.");
    expect(run.notDone()).toEqual(["record"]);
  });

  it("the marks an answer speaks of are not said to be missing while they are there", async () => {
    store.marks = [mark("The fee is 5%.")];
    const before = [user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked.")];
    const again = runOf(...before, user("Which fee is that?"));
    await again.say("I have highlighted the fee.");
    expect(again.notDone()).toBeUndefined();
    // Asked for again, and quoted: it is marked.
    const same = runOf(user("Highlight the fee"));
    await same.say("It is already marked 〔p1 \"The fee is 5%\"〕.");
    expect([same.notes(), same.notDone()]).toEqual([[], undefined]);
    // With none there it is said.
    store.marks = [];
    const none = runOf(user("Which fee is that?"));
    await none.say("I have highlighted the fee.");
    expect([none.notes(), none.notDone()]).toEqual([[], ["mark"]]);
  });

  it("what was marked and then taken back is no longer marked", async () => {
    const run = runOf(user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked."), user("Undo that"), message("assistant", part("show", { unmarked: 1 }), "Removed."), user("Which fee is that?"));
    await run.say("I have highlighted the fee.");
    expect(run.notDone()).toEqual(["mark"]);
  });

  it("a retry goes on from what the answer had done and read", async () => {
    const run = runOf(user("Highlight the fee"), message("assistant", part("read", { pages: [{ page: 1, text: "The fee is 5%." }] }), part("show", { marked: 1 }), "Marked"));
    await run.say("The fee is marked.");
    expect([run.notes(), run.notDone()]).toEqual([[], undefined]);
    // Asked again after it was done, in that same answer.
    const steer = { type: "steering-message", id: "s1", parts: [{ type: "text", text: "Highlight the notice too" }] };
    const more = runOf(user("Highlight the fee"), message("assistant", part("show", { marked: 1 }), steer, "Marked"));
    await more.say("The notice is marked.");
    expect(more.notes()).toHaveLength(1);
  });

  it("\"the same for\" is asked for by what came before", async () => {
    const run = runOf(user("把费用标出来"), message("assistant", part("show", { marked: 1 }), "已标出。"), user("第二条也照这样做"));
    await run.say("第二条已处理。");
    expect(run.notes()).toEqual([expect.stringMatching(/places you just named.*a clause's number is not its page/)]);
  });
});

describe("how much was read, for the whole document (59.0)", () => {
  it.each([
    ["Summarize the whole document", true],
    ["Review all 194 pages for risks", true],
    ["Read it cover to cover and list the deadlines", true],
    ["Summarize this contract", true],
    ["总结全文", true],
    ["请通读整份合同并列出风险", true],
    ["总结这份合同", true],
    ["把这份合同的所有页都检查一遍", true],
    ["What is the fee?", false],
    ["Summarize this contract's payment terms", false],
    ["Summarize section 4", false],
    ["总结这份合同的付款条款", false],
    ["Does the entire agreement clause apply?", false],
    ["Which law governs the whole agreement?", false],
    ["违约金是多少？", false],
    ["> the whole document\n\nExplain this", false],
  ])("%s: %s", (question, whole) => expect(asksForWhole(question)).toBe(whole));

  it("is counted from what was read, a blank page aside", async () => {
    noteOpeningPages([1]);
    const run = runOf(user("Summarize the whole document"));
    await run.say("It sets a fee.");
    expect(run.coverage()).toEqual({ read: 1, of: 4 });
    await run.call("read", { pages: [{ page: 2, text: "Notice is thirty days." }] });
    await run.say("It sets a fee and a notice period.");
    expect(run.coverage()).toEqual({ read: 2, of: 4 });
    await run.call("read", { pages: [{ page: 4, text: "Signed in Paris." }] });
    await run.say("It sets a fee and a notice period, and was signed in Paris.");
    expect(run.coverage()).toBeUndefined();
    // Not looked at: a scan, for all that is known.
    store.looked.clear();
    await run.say("It sets a fee and a notice period, and was signed in Paris, France.");
    expect(run.coverage()).toEqual({ read: 3, of: 4 });
  });

  it("counts what the conversation had read, and says nothing of an ordinary question", async () => {
    const read = message("assistant", part("read", { pages: [1, 2].map((page) => ({ page, text: "x" })) }), "Yes.");
    const all = runOf(user("Hi"), read, user("Summarize the whole document"));
    await all.say("It sets a fee.");
    expect(all.coverage()).toEqual({ read: 2, of: 4 });
    const one = runOf(user("What is the fee?"));
    await one.say("5%.");
    expect(one.coverage()).toBeUndefined();
  });
});
