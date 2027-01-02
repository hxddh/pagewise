import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  marks: [] as Array<{ id: string; page: number; text: string; origin?: string }>,
  entries: [] as Array<{ id: string; author?: string; claim?: string }>,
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

import { __resetRunSteeringForTests, openRunSteering, steerRun } from "./agent-steering";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { runHistory } from "./run-actions";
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
  const finish = () => createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[]; coverage?: object; readOn?: { tokens: number; whole?: string } };
  return {
    say: (text: string) => step({ text }),
    call: (toolName: string, output: object, input: object = {}) => step({ toolCalls: [{ toolName }], toolResults: [{ toolName, output, input }] }),
    notes: () => queue.mock.calls.map((c) => c[0] as string).filter((n) => n.startsWith("Action check")),
    notDone: () => finish().notDone,
    coverage: () => finish().coverage,
    readOn: () => finish().readOn,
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
  it("an undo said and not made is asked about once, then told", async () => {
    store.marks = [mark("The fee is 5%.")];
    const run = runOf(user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked."), user("Undo that"));
    await run.say("I have removed the highlight.");
    expect(run.notes()).toHaveLength(1);
    await run.say("The highlight has been removed, as you asked.");
    expect(run.notes()).toHaveLength(1);
    expect(run.notDone()).toEqual(["unmark"]);
    await run.call("show", { shown: false, unmarked: 1 });
    store.marks = [];
    await run.say("The highlight is gone.");
    expect(run.notDone()).toBeUndefined();
  });

  it("an undo that came to nothing is told, whatever was said (61.0)", async () => {
    store.marks = [mark("The fee is 5%.")];
    const run = runOf(user("Remove the highlights"));
    await run.say("The fee is 5%.");
    expect(run.notDone()).toEqual(["unmark"]);
  });

  it("nothing is asked where there is nothing to take back", async () => {
    const run = runOf(user("Delete it"));
    await run.say("There is none.");
    expect([run.notes(), run.notDone()]).toEqual([[], undefined]);
  });

  it("an entry is taken back by the record's own answer", async () => {
    store.entries = [{ id: "f1" }];
    const run = runOf(user("把刚才那条记录撤回"));
    await run.say("已将该条记录撤回。");
    expect(run.notDone()).toEqual(["withdraw"]);
    await run.call("record", { withdrawn: "F1" });
    await run.say("已撤回。");
    expect(run.notDone()).toBeUndefined();
  });

  it("the marks an answer speaks of are not said to be missing while they are there", async () => {
    store.marks = [mark("The fee is 5%.")];
    const before = [user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked.")];
    const again = runOf(...before, user("Which fee is that?"));
    await again.say("I have highlighted the fee.");
    expect(again.notDone()).toBeUndefined();
    // With none there it is said.
    store.marks = [];
    const none = runOf(user("Which fee is that?"));
    await none.say("I have highlighted the fee.");
    expect([none.notes(), none.notDone()]).toEqual([[], ["mark"]]);
  });

  it("an old mark or entry does not bear out a new claim (62.0)", async () => {
    store.marks = [mark("The fee is 5%.")];
    store.entries = [{ id: "f1", claim: "The fee is 5%." }];
    const before = [user("Mark the fee"), message("assistant", part("show", { marked: 1 }), "Marked."), user("Which clauses are risky?")];
    for (const [says, not] of [
      ["I have highlighted the termination notice for you.", ["mark"]],
      ["The termination notice has been recorded in the record.", ["record"]],
      ["我已为您标出解约通知。", undefined], // No word of it can be compared with English.
      ["I have already highlighted the termination notice.", undefined],
      ["The fee is now highlighted.", undefined],
      ["I have highlighted it.", undefined],
    ] as const) {
      const run = runOf(...before);
      await run.say(says);
      expect(run.notDone(), says).toEqual(not);
    }
    store.marks = [mark("服务费为百分之五。")];
    const zh = () => runOf(user("标出费用"), message("assistant", part("show", { marked: 1 }), "已标出。"), user("哪些条款有风险？"));
    for (const [says, not] of [["我已为您标出解约通知。", ["mark"]], ["我之前已标出解约通知。", undefined], ["我已为您标出费用。", undefined]] as const) {
      const run = zh();
      await run.say(says);
      expect(run.notDone(), says).toEqual(not);
    }
    // Done in this run, it is so.
    const run = runOf(...before);
    await run.call("show", { marked: 1 });
    await run.say("I have highlighted the termination notice for you.");
    expect(run.notDone()).toBeUndefined();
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

  it("\"the same for\" may ask for what was done before it", async () => {
    const run = runOf(user("把费用标出来"), message("assistant", part("show", { marked: 1 }), "已标出。"), user("第二条也照这样做"));
    await run.say("第二条已处理。");
    expect(run.notes()).toEqual([expect.stringMatching(/a clause's number is not its page/)]);
  });
});

describe("how much was read, under an answer that something is not there (60.0)", () => {
  it.each(["What is this document about?", "违约金是多少？", "Is there a penalty?", "Summarize the whole document"])("whatever was asked: %s", async (question) => {
    noteOpeningPages([1]);
    const run = runOf(user(question));
    await run.say("The fee is 5% 〔p1 \"The fee is 5%\"〕. The document does not mention a penalty. 〔—〕");
    expect(run.coverage()).toEqual({ read: 1, of: 4 });
    const none = runOf(user(question));
    await none.say("The fee is 5% 〔p1 \"The fee is 5%\"〕.");
    expect(none.coverage()).toBeUndefined();
  });

  it("is counted from what was read, a blank page aside", async () => {
    noteOpeningPages([1]);
    const run = runOf(user("Is there a penalty?"));
    await run.say("文档未提及违约金。");
    expect(run.coverage()).toEqual({ read: 1, of: 4 });
    for (const page of [2, 4]) await run.call("read", { pages: [{ page, text: "x" }] });
    await run.say("文档中没有提及违约金。〔—〕");
    expect(run.coverage()).toBeUndefined();
    // Not looked at: a scan, for all that is known.
    store.looked.clear();
    await run.say("文档没有规定违约金。〔—〕");
    expect(run.coverage()).toEqual({ read: 3, of: 4 });
  });

  it("a page read in part is still to be read by who reads them all (62.0)", async () => {
    noteOpeningPages([1]);
    const run = runOf(user("Is there a penalty?"));
    await run.call("read", { pages: [{ page: 2, text: "the first half", complete: false }], next: { pages: "2", offset: 14 } });
    await run.say("The document does not mention a penalty. 〔—〕");
    expect(run.coverage()).toEqual({ read: 2, of: 4 });
    expect(run.readOn()!.whole).toBe("1");
    await run.call("read", { pages: [{ page: 2, text: "the rest" }, { page: 3, text: "all of it" }] }, { pages: "2-3", offset: 14 });
    store.looked.clear();
    await run.say("The document still does not mention a penalty. 〔—〕");
    expect(run.readOn()!.whole).toBe("1, 3");
  });

  // 61.0: in other words, or with the mark after the full stop.
  it.each([
    "合同中没有关于转租的内容。", "合同里没有关于转租的条款。", "文中找不到该信息。", "未见相关约定。", "There is no clause on subletting.", "I could not find anything about subletting.",
    "The agreement is silent on subletting.", "No court is named. 〔—〕", "The fee is 5% 〔p1 \"The fee is 5%\"〕. No court is named. 〔—〕", "The document does not provide any details of it.",
  ])("however it is said: %s", async (answer) => {
    noteOpeningPages([1]);
    const run = runOf(user("Is there a penalty?"));
    await run.say(answer);
    expect(run.coverage()).toEqual({ read: 1, of: 4 });
  });

  it.each([
    "The Supplier has no liability for lost profits.", "The supplier does not provide insurance.", "乙方没有提供任何担保，甲方未列出设备清单。", "The tenant may not sublet.", "未经甲方同意，乙方不得转租。",
    "No fee is due before 1 May.", "The fee is 5%.",
  ])("and not under what the document does say: %s", async (answer) => {
    noteOpeningPages([1]);
    const run = runOf(user("Is there a penalty?"));
    await run.say(answer);
    expect(run.coverage()).toBeUndefined();
  });

  it("nor is the wording needed where it looked and found nothing", async () => {
    noteOpeningPages([1]);
    const run = runOf(user("Gibt es eine Vertragsstrafe?"));
    await run.call("search", { hits: [] });
    await run.say("Eine Vertragsstrafe ist nicht geregelt.");
    expect(run.coverage()).toEqual({ read: 1, of: 4 });
    await run.call("search", { hits: [{ page: 2 }] });
    await run.say("Ja, es gibt eine.");
    expect(run.coverage()).toBeUndefined();
  });

  it("counts what the conversation had read", async () => {
    const read = message("assistant", part("read", { pages: [1, 2].map((page) => ({ page, text: "x" })) }), "Yes.");
    const all = runOf(user("Hi"), read, user("Is there a penalty?"));
    await all.say("The document does not mention a penalty.");
    expect(all.coverage()).toEqual({ read: 2, of: 4 });
  });
});

describe("every page read before the answer (62.0)", () => {
  const swept = { pages: [1, 2, 3, 4], hint: "", kept: { coverage: { read: 4, of: 4, asked: true } } };
  const answered = async (said?: string) => {
    const step = checkCitationsOnce({ queue: vi.fn() }, "/d.pdf", undefined, { ...runHistory([user("What is the fee?")]), swept });
    if (said) {
      openRunSteering({ steer: async () => ({ type: "delivered" }) } as unknown as Parameters<typeof openRunSteering>[0]);
      steerRun(said);
      await Promise.resolve();
      await Promise.resolve();
      await step({ toolCalls: [{ toolName: "read" }], toolResults: [{ toolName: "read", output: { pages: [{ page: 2, text: "Notice is thirty days." }] }, input: {} }] });
    }
    await step({ text: 'The fee is 5%〔p1 "The fee is 5%"〕.' });
    return createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { coverage?: object; readOn?: object };
  };

  it("was for the question: of what the reader asks for since, the pages really read are said, and all can be read again", async () => {
    expect(await answered()).toMatchObject({ coverage: { read: 4, of: 4, asked: true } });
    const since = await answered("Also list the termination grounds");
    expect(since.coverage).toEqual({ read: 1, of: 4 });
    expect(since.readOn).toMatchObject({ tokens: expect.any(Number) });
    // Words that look for nothing else leave it as it was.
    expect((await answered("ok")).coverage).toMatchObject({ asked: true });
  });
});
