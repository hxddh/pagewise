import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimedActions, doneBy, mayAskFor, stillAsked, triedBy } from "./asked-action";

const claimedAction = (answer: string) => claimedActions(answer)[0] ?? null;

const PAGES = vi.hoisted(() => ["The warranty is thirty-six months from acceptance.", "The buyer pays within thirty days."]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const doc = { kind: "pdf", totalPages: 2, path: "/d.pdf", pages: PAGES.map((text, i) => ({ page: i + 1, text })) };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc }) };
});
import { __resetRunSteeringForTests, openRunSteering, steerRun } from "./agent-steering";
import { answerTextParts, fixCitations, isAppNote, isCitationCheckMessage } from "./citation-fixes";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { BUILTIN_PLAYBOOKS, buildDraftFromRecordPrompt, buildPlaybookPrompt } from "./playbooks";
import { createUsageMetadataTracker, noteOpeningPages } from "./run-metadata";

describe("what an answer says was done, and what a call did (58.0)", () => {
  it.each([
    ["已在文档中标出乙方的主要义务，并已记录。", "mark"],
    ["I have recorded the conclusion.", "record"],
    ["The land has been marked with posts.", null],
    ['双方已记录交接情况〔p2 "记录"〕。', null],
    ["乙方应记录故障。", null],
    ["我已将不可抗力条款标出。", "mark"],
    ["我把主要义务标注出来了。", "mark"],
    ["我标注了三处。", "mark"],
    ["已为您把报告导出。", "export"],
    ["我已经帮您把会议结论记录。", "record"],
    ["我建议标注付款期限和违约责任。", null],
    ["我会在需要时导出报告。", null],
    ["我可以帮您标出这些条款。", null],
    ["我没有标注任何内容。", null],
    ["已找到付款条款，建议标注。", null],
    ["如果需要，我把结论记录下来。", null],
  ] as const)("reads what the answer says it did: %s", (answer, action) => {
    expect(claimedAction(answer)).toBe(action);
  });

  it.each([
    ["已撤销之前对第5页的标记。", ["unmark"]],
    ["I've removed all the highlights.", ["unmark"]],
    ["已将该条记录撤回。", ["withdraw"]],
    ["The deadlines are now highlighted.", ["mark"]],
    ["以上风险点均已在文档中标注。", ["mark"]],
    ["已标出付款期限，并已将结论记录。", ["mark", "record"]],
    ["乙方可取消标注。", []],
    ["The debt is now marked by the agency as paid.", []],
  ] as const)("reads all an answer says it did: %s", (answer, actions) => {
    expect(claimedActions(answer)).toEqual(actions);
  });

  it("what the document says was done is not the answer's own doing", () => {
    for (const said of ["文中已标注的数字为 12。", "公司已将数据记录在附录。", "已记录的事件共 5 起。"]) expect(claimedAction(said)).toBeNull();
  });

  it("counts a call that did it, not one that was refused", () => {
    expect(doneBy({ toolName: "record", output: { recorded: true } })).toBe("record");
    expect(doneBy({ toolName: "record", output: { recorded: false, reason: "pass pages and claim" } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 0 } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 2 } })).toBe("mark");
    expect(doneBy({ toolName: "show", output: { shown: true, page: 1, highlighted: true } })).toBeNull();
  });
});

describe("words that may ask for something, and nothing done (60.0)", () => {
  const notDone = () => (createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[] }).notDone?.join();
  const said = "The warranty lasts 36 months from acceptance. It covers the tube and the detector for all 36 months.";
  const call = (toolName: string, input: object, output: object) => ({ toolCalls: [{ toolName, input }], toolResults: [{ toolName, output }] });
  const marked = call("show", { marks: [{}] }, { marked: 1 });
  const run = (question: string) => {
    const queue = vi.fn();
    const sent = (id: string) => queue.mock.calls.filter((c) => (c[1] as { id: string }).id.startsWith(id)).length;
    return { queue, step: checkCitationsOnce({ queue }, "/d.pdf", undefined, question), asked: () => sent("action-check"), quotes: () => sent("citation-check:missing") };
  };
  const steer = async (words: string) => {
    openRunSteering({ steer: async () => ({ type: "delivered" }) } as unknown as Parameters<typeof openRunSteering>[0]);
    steerRun(words);
    await Promise.resolve();
    await Promise.resolve();
  };
  beforeEach(() => {
    __resetRunSteeringForTests();
    noteOpeningPages([1, 2]);
  });

  it("asks the model once whether they did, and goes on with the answer when they did not", async () => {
    const { queue, step, asked, quotes } = run("标记物的半衰期是多少？请用英文回答");
    await step({ text: said });
    expect(queue.mock.calls[0]?.[0]).toMatch(/nothing was marked.*If the reader asked for that.*reply only 〔—〕/);
    const { id } = queue.mock.calls[0]![1] as { id: string };
    expect([isAppNote(id), isCitationCheckMessage(id)]).toEqual([true, false]);
    await step({ text: "〔—〕" });
    // The answer has no quotes: it is still asked for them.
    expect([asked(), quotes(), notDone()]).toEqual([1, 1, undefined]);
    expect(queue.mock.calls[1]?.[0]).toMatch(/1\. The warranty lasts 36 months/);
  });

  it("is settled by the call", async () => {
    const { step, asked, quotes } = run("Record this.");
    await step({ text: said });
    await step(call("record", {}, { recorded: true }));
    await step({ text: "Recorded." });
    expect([asked(), quotes(), notDone()]).toEqual([1, 0, undefined]);
    const before = run("Record this.");
    await before.step(call("record", {}, { recorded: true }));
    await before.step({ text: said });
    expect(before.asked()).toBe(0);
  });

  it("tells the reader what was tried and failed, and what was said and not so", async () => {
    const tried = run("Highlight the fee");
    await tried.step({ text: said });
    await tried.step(call("show", { marks: [{}] }, { marked: 0, notFound: [{}] }));
    await tried.step({ text: "〔—〕" });
    expect(notDone()).toBe("mark");
    const claimed = run("Record this.");
    await claimed.step({ text: said });
    await claimed.step({ text: "I have recorded it." });
    expect(notDone()).toBe("record");
    // Neither: the app does not know that it was asked for.
    const silent = run("Who keeps the record?");
    await silent.step({ text: said });
    await silent.step({ text: "〔—〕" });
    expect(notDone()).toBeUndefined();
  });

  it("keeps what was asked for by name and not done, whatever the answer says (61.0)", async () => {
    const left = () => (createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[] }).notDone;
    const silent = run("标出所有免责条款，并把结论记录下来");
    await silent.step({ text: said });
    await silent.step({ text: "〔—〕" });
    expect(left()).toEqual(["mark", "record"]);
    await silent.step(marked);
    await silent.step({ text: "One is marked." });
    expect(left()).toEqual(["record"]);
    // Words lit for a look are no mark, and a question is no request.
    const lit = run("Highlight the fee");
    await lit.step(call("show", { page: 1, quote: "x" }, { shown: true, highlighted: true }));
    await lit.step({ text: said });
    expect(left()).toEqual(["mark"]);
    // Of marks there are none to take back, and one that is there still is.
    await run("Remove the highlights").step({ text: said });
    expect(left()).toBeUndefined();
    await run("Which records must be kept?").step({ text: said });
    expect(left()).toBeUndefined();
  });

  it.each([
    ["Actually, don't highlight it", undefined],
    ["算了", undefined],
    ["In plain words, please.", ["mark"]],
    ["And record it", ["mark", "record"]],
  ])("holds to it through what is said next: %s", async (words, left) => {
    const { step } = run("Highlight the payment clause");
    await steer(words);
    await step({ text: said });
    expect((createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[] }).notDone).toEqual(left);
  });

  it("has nothing done that was only said, and tells the reader", async () => {
    const { step, asked } = run("付款期限是多久？");
    await step({ text: '买方在三十日内付款〔p2 "within thirty days"〕。我已将该条款标出。' });
    expect([asked(), notDone()]).toEqual([0, "mark"]);
  });

  it("never asks after the app's own instructions, and does after what the reader added to them", async () => {
    const prompts = ["en", "zh-CN"].flatMap((locale) => [...BUILTIN_PLAYBOOKS.map((p) => buildPlaybookPrompt(p, locale)), buildDraftFromRecordPrompt(locale)]);
    for (const prompt of prompts) {
      const { step, asked } = run(prompt);
      await step({ text: said });
      expect(asked()).toBe(0);
    }
    const { step, asked } = run(`${prompts[0]}\n\nAnd highlight the risks`);
    await step({ text: said });
    expect(asked()).toBe(1);
  });

  it("leaves an answer that there is no such thing alone", async () => {
    const { step, asked } = run("Mark the arbitration clause");
    await step({ text: "The document has no arbitration clause〔—〕." });
    expect([asked(), notDone()]).toEqual([0, undefined]);
    // Said of the looking, and not of the document (61.0).
    const found = run("标出所有免责条款");
    await found.step({ text: "我没有找到可以标出的免责条款。" });
    expect([found.asked(), notDone()]).toEqual([0, "mark"]);
  });

  it.each([
    ["Actually, do not highlight anything; just explain.", 0],
    ["算了，不用标了", 0],
    ["In plain words, please.", 0],
    ["Mark the warranty too.", 1],
    ["Don't mark it, record it", 1],
  ])("goes by what the reader says while it is written: %s", async (words, times) => {
    const { step, asked } = run("Highlight the payment clause");
    await steer(words);
    await step({ text: said });
    expect(asked()).toBe(times);
  });

  it("what was done before it was asked for again is not that", async () => {
    const { step, asked } = run("Highlight the payment clause");
    await step(marked);
    await steer("Mark the warranty too.");
    await step({ text: said });
    expect(asked()).toBe(1);
    await step(marked);
    await step({ text: "Both are marked." });
    expect([asked(), notDone()]).toEqual([1, undefined]);
  });

  describe("the reply", () => {
    const text = (t: string) => ({ type: "text", text: t });
    const note = { type: "steering-message", id: "action-check:1" };
    const shown = (...reply: object[]) => fixCitations([text(said), note, ...reply] as Array<{ type: string; text?: string }>).parts.flatMap((p) => p.text ?? []);
    const act = { type: "tool-show", state: "output-available", output: { marked: 1 } };
    it.each([["a dash", "〔—〕"], ["the answer again", `${said} Done.`], ["another answer", "The document does not say. 〔—〕"], ["a claim", "I have marked it."]])("does not show, nor stand for the answer: %s", (_, reply) => {
      expect(shown(text(reply))).toEqual([said]);
      expect(answerTextParts([text(said), note, text(reply)], false)).toEqual([said]);
    });
    it("shows where something was done, once", () => {
      expect(shown(text("Let me mark it."), act, text("One place is marked."))).toEqual([said, "One place is marked."]);
      expect(shown(act, text(said))).toEqual([said]);
      expect(shown(act, text("〔—〕"))).toEqual([said]);
    });
    it("leaves the quotes asked for after it to find their sentences", () => {
      const missing = { type: "steering-message", id: "citation-check:missing:1", text: "1. The warranty lasts 36 months from acceptance" };
      expect(shown(text("〔—〕"), missing, text('1 → 〔p1 "thirty-six months"〕'))[0]).toContain('from acceptance 〔p1 "thirty-six months"〕.');
    });
    it("leaves what a conversation from before has", () => expect(fixCitations([note, text("已标出。")]).parts).toHaveLength(2));
  });

  it("shows a line said again beside the corrections once", () => {
    const none = "文档未详细说明其他逾期付款的违约责任。〔—〕";
    const parts = [
      { type: "text", text: `逾期付款要付违约金。〔p5 "每逾期一日"〕\n${none}` },
      { type: "steering-message", id: "citation-check:1" },
      { type: "text", text: none },
    ];
    expect(fixCitations(parts).parts.flatMap((p) => p.text ?? []).join("\n").split(none)).toHaveLength(2);
  });
});

/** Refusals, however they are put: none is a request, and each calls off what was asked for. */
const REFUSALS = [
  "Don't highlight, record or export anything", "Please don't. The highlights are distracting.", "Don't highlight anything, the marks distract me",
  "Highlight the fee\n\nActually, do not highlight anything", "I can mark it myself", "Without marking anything, tell me the fee", "Never mind, the highlights are fine",
  "Leave the marks as they are", "No need to take the marks off", "不要标注，也不用记录", "别标了并且别记录", "请不要标有风险的条款", "我自己标", "保留标注", "不要。标注太多了", "不要标注，记录或导出",
  "I want no clauses highlighted", "I need nothing recorded", "I want none of the document exported", "I'd like nothing marked",
  "Have nothing highlighted", "I want it explained, not highlighted", "I don't want it highlighted", "I do not need this recorded",
  "I'd rather not have it highlighted", "Highlight nothing", "Mark no clauses", "Record none of this", "Please highlight nothing here",
  "Never highlight anything", "Avoid highlighting", "No highlights please", "No marks", "No recording", "Please avoid marking the text",
  "Refrain from marking anything", "Don't bother marking it", "You needn't record this", "There is no need to export it",
  "I never asked you to mark it", "Not to be highlighted", "Export nothing", "Skip the highlighting", "Can you not highlight it",
  "Could you please not record this", "Please do not mark it", "Get no pages exported", "I'd prefer nothing highlighted",
  "I want neither clause marked", "什么都不要标", "什么都别标", "一条都别标", "一个也不要标注", "我不希望你标注", "没必要标注", "请勿标注", "标注就不用了", "高亮先不要", "不标注", "先不标注", "先不要记录",
  "不记录", "暂不导出", "无须标注", "不得标注", "禁止标注", "免得标注", "不希望把条款标出来", "不需要你把条款标出来", "不用你把条款标出来", "我没让你把条款标出来", "没有必要把条款标出来", "没必要把内容都导出", "谁让你把条款标出来的",
  "不要帮我把条款标出来", "千万不要把条款标出来", "请先不要把条款标出来", "你别把条款标出来", "你不用把条款标出来", "以后不要把条款标出来", "现在不要把条款标出来", "这次不要把条款标出来", "条款不要标出来", "这些条款都不要标出来", "所有条款都不用标出来",
  "把条款标出来就不必了", "不把条款标出来", "先不把条款标出来", "第3条就别标了", "别再标注了", "停止标注", "不许把条款标出来", "请不要再把内容记录下来", "我不想你把条款标出来", "我不要把条款标出来", "也不要把条款标出来", "但不要把条款标出来",
  "只解释，不要把条款标出来", "暂时先别把条款标出来", "尽量不要把条款标出来", "最好不要把条款标出来", "最好别把条款标出来", "不要把对买方有很大风险的那些条款都标出来", "别将条款标出来", "不要再标注", "不用逐条标注",
];

/** Requests with a "not" in them, or after one. */
const NOT_REFUSALS = [
  "I want the clause highlighted", "I need this recorded", "Have it highlighted", "Get it exported", "Mark clause 5",
  "Don't explain, just highlight it", "Highlight clauses with no cap", "No, highlight clause 5", "Not that one, mark clause 6",
  "Highlight the clause that does not apply", "Don't forget to highlight it", "把条款标出来", "不是这条，把第5条标出来", "把没有上限的条款标出来", "把不合理的条款标出来", "不对，把第5条标出来",
  "没错，把它标出来", "请把不得转让的条款标出来", "标出不得转让的条款", "把甲方不需要付款的地方都标出来", "把未注明日期的条款都标出来", "能不能把条款标出来", "可不可以把条款标出来", "别忘记把条款标出来", "不妨把条款标出来",
  "把别的条款也标出来", "把禁止转让的条款都标出来", "合同里禁止转让的条款都标出来", "没有上限的条款都标出来", "你能不能把条款都标出来", "不好意思，把条款标出来", "不用解释，直接把条款标出来", "记录第3条", "导出记录", "把禁止竞争条款标出来",
  "把不得转让条款标出来", "把禁止行为标出来", "把停止侵害条款标出来", "把无需通知条款都标出来", "别人的条款也标出来", "把竞业禁止条款标出来", "把不应支付的费用标出来", "把不能退款的地方都标出来",
  "先翻译，再把条款标出来", "翻译一下再标出来", "需要再标一下第5条", "我想要再标一下第5条", "把不标明价格的条款标出来", "把没记录的事项记录下来", "I need those terms highlighted",
  "Highlight no-compete clauses", "Highlight non-compete terms", "Mark the no-assignment clause", "Record the nothing-owed clause",
  "I want the no-compete clause highlighted",
];

describe("words that may ask for something", () => {
  it.each(REFUSALS)("a refusal never does: %s", (words) => {
    expect(mayAskFor(words, { again: true })).toEqual([]);
    // Nor with the question it was said after, as when that is asked again with it.
    expect(mayAskFor(`Mark it. Record it. Export it.\n\n${words}`).length).toBeLessThan(3);
  });
  it.each(NOT_REFUSALS)("%s", (words) => expect(mayAskFor(words)).not.toEqual([]));
  // 61.0: what is to be marked has a "not" in its name; a note, and keeping and downloading, are asked for in words of their own.
  it.each([
    ["标出所有免责条款", "mark"], ["高亮免责条款", "mark"], ["标出不可抗力条款", "mark"], ["标出不合理条款", "mark"], ["不可抗力条款标出来", "mark"], ["免责条款都标出来", "mark"],
    ["请标出甲方无需承担责任之处", "mark"], ["画出没有上限违约金条款", "mark"], ["给这段加个批注", "mark"], ["贴个便签在第3页", "mark"], ["Put a note on clause 3", "mark"],
    ["Annotate the payment terms", "mark"], ["Bookmark page 4", "mark"], ["收藏这条结论", "record"], ["Save this conclusion", "record"], ["Add this to my notes", "record"],
    ["Keep this for later", "record"], ["下载成PDF", "export"], ["生成一份PDF给我", "export"], ["Save this as a PDF", "export"],
  ])("asks for it: %s", (words, action) => {
    expect(mayAskFor(words)).toEqual([action]);
    expect(stillAsked([], words)).toEqual([action]);
  });
  it.each(["不要标出免责条款", "别高亮不可抗力条款", "免责条款不要标", "标注没必要", "先不急着标注", "我不喜欢高亮", "标注先别", "不可抗力条款就别标了", "不要加批注", "别收藏", "不用下载成PDF", "Don't put a note on clause 3", "Do not annotate it", "Don't save this conclusion"])("and is refused: %s", (words) => {
    expect(mayAskFor(words)).toEqual([]);
    expect(stillAsked(["mark", "record", "export"], words).length).toBeLessThan(3);
  });
  it.each(["Who may terminate?", "Which note explains the revenue?", "Which clause takes away my rights?", "软件可以下载几次？", "收藏品归谁所有？"])("asks for nothing: %s", (words) => expect(mayAskFor(words)).toEqual([]));
  it.each(["Which records must be kept?", "How is the contract price marked up?", "What does it say about removing the marks?", "甲方要保存哪些记录？", "合同什么情况下可以取消？", "标记物的半衰期是多少？"])("is not sure to be a request: %s", (words) =>
    expect(stillAsked([], words)).toEqual([]));
  it.each(["哪些条款标注过？", "这里标注了什么？", "记录过吗？"])("asks about what was done: %s", (words) => expect(stillAsked([], words)).toEqual([]));
  it.each(["Can you highlight the fee?", "What about highlighting the fee?", "能不能把风险标出来？", "标出哪些条款对我方不利"])("is one, put as a question: %s", (words) => expect(stillAsked([], words)).toEqual(["mark"]));

  it.each(["Do that again for section 5", "Same for clause 10", "第十条也照这样做", "第5节也同样处理"])("once something was done, %s", (words) => {
    expect(mayAskFor(words)).toEqual([]);
    expect(mayAskFor(words, { again: true })).not.toEqual([]);
  });
  it.each(["Remove the highlights", "Undo that", "把你刚才标的都撤销", "把刚才那条记录撤回"])("where there is something to take back, %s", (words) => {
    expect(mayAskFor(words)).toEqual(["undo"]);
    expect(mayAskFor(words, { undo: false })).toEqual([]);
  });
  it.each(["What is the fee?", "甲方逾期付款要承担什么责任？", "标的额是多少", "招标文件的截止日期", "> 请标出缺陷。\n\n这段是什么意思？", 'Translate "highlight the fee clause"', "Who signed the market study?"])("a question: %s", (words) =>
    expect(mayAskFor(words)).toEqual([]));
  it("tells a call that set out to do something from one that showed a page", () => {
    expect(triedBy({ toolName: "show", input: { page: 2, quote: "x" } })).toBeNull();
    expect(triedBy({ toolName: "show", input: { unmark: true, marks: [] } })).toBe("unmark");
    expect(triedBy({ toolName: "record", input: { op: "withdraw", id: "F1" } })).toBe("withdraw");
  });
});

describe("what is exported is not asked for again (62.0)", () => {
  it.each([
    "Export the record", "Please export the record as PDF", "Save the record as PDF", "Download my notes and highlights as a PDF", "Export all the highlights", "Export highlights",
    "导出记录", "把记录导出来", "导出全部标注", "将高亮和批注导出为PDF", "请导出我的记录和标注", "Can you export the annotations?",
    "Export my highlighted clauses", "导出标注过的条款",
  ])("an export alone: %s", (words) => expect(stillAsked([], words)).toEqual(["export"]));

  it.each<[string, string[]]>([
    ["Export it and highlight the fee", ["export", "mark"]], ["Highlight the fee and export it", ["export", "mark"]], ["Record this and export the record", ["export", "record"]],
    ["标注费用条款并导出", ["export", "mark"]], ["导出后标注费用条款", ["export", "mark"]], ["记录下来再导出", ["export", "record"]], ["Mark the clause", ["mark"]],
  ])("and what else is asked for stays: %s", (words, asked) => expect([...stillAsked([], words)].sort()).toEqual(asked));

  it("a refused export refuses no record", () => {
    expect(stillAsked(["record"], "Don't export the record")).toEqual(["record"]);
    expect(mayAskFor("Don't export the record")).toEqual([]);
  });
});
