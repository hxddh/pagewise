import { beforeEach, describe, expect, it, vi } from "vitest";
import { askedActions, claimedActions, doneBy, wantedActions, type AskedAction } from "./asked-action";

const askedAction = (question: string) => askedActions(question)[0] ?? null;
const claimedAction = (answer: string) => claimedActions(answer)[0] ?? null;

const PAGES = vi.hoisted(() => ["The warranty is thirty-six months from acceptance.", "The buyer pays within thirty days."]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const doc = { kind: "pdf", totalPages: 2, path: "/d.pdf", pages: PAGES.map((text, i) => ({ page: i + 1, text })) };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc }) };
});
import { __resetRunSteeringForTests, openRunSteering, steerRun } from "./agent-steering";
import { fixCitations, isAppNote, isCitationCheckMessage } from "./citation-fixes";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { createUsageMetadataTracker, noteOpeningPages } from "./run-metadata";

describe("what the reader asked to have done (58.0)", () => {
  it.each([
    ["把关于质保期的结论记录下来。", "record"],
    ["Record the conclusion about memory use.", "record"],
    ["What is the fee? Please record this.", "record"],
    ["请把乙方的主要义务在文档里标出来。", "mark"],
    ["mark the key obligations", "mark"],
    ["Highlight the two situations where admission does not help.", "mark"],
    ["Can you highlight every deadline?", "mark"],
    ["能不能帮我把付款条款高亮", "mark"],
    ["Export the report", "export"],
    ["导出批注版", "export"],
    ["How do I mark a passage?", null],
    ["怎么把这段标出来？", null],
    ["Remove the marks you made", "unmark"],
    ["合同里有没有标注交货日期？", null],
    ["What is the record date?", null],
    ["Keep the answer short: what is the fee?", null],
    ["验收记录由谁保存？", null],
    ["Who must keep the maintenance record?", null],
    ["Does the vendor record the calls?", null],
    ["Mark Twain wrote which chapter?", null],
    ["甲方逾期付款要承担什么责任？", null],
    ["> 验收时，请记录设备编号，并标出缺陷。\n\n这段是什么意思？", null],
    ["> Record the serial number. Please mark the defects.\n\nExplain this", null],
    ["“请记录设备编号”是谁的义务？", null],
    ["请逐项审阅：\n1. [验收] 缺陷：请标出缺陷\n2. [验收] 编号：导出清单", null],
    ['Translate "highlight the fee clause"', null],
    ["> 乙方应付款。\n\n请把这句标出来", "mark"],
    ["把“违约金”标出来", "mark"],
    ["Highlight “thirty days”", "mark"],
  ] as const)("%s", (question, action) => {
    expect(askedAction(question)).toBe(action);
  });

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

  it("counts a call that did it, not one that was refused", () => {
    expect(doneBy({ toolName: "record", output: { recorded: true } })).toBe("record");
    expect(doneBy({ toolName: "record", output: { recorded: false, reason: "pass pages and claim" } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 0 } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 2 } })).toBe("mark");
    expect(doneBy({ toolName: "show", output: { shown: true, page: 1, highlighted: true } })).toBeNull();
  });
});

describe("asked for and not done (58.0)", () => {
  const notDone = () => (createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string[] }).notDone?.join();
  const said = "The warranty lasts 36 months from acceptance. It covers the tube and the detector for all 36 months.";
  beforeEach(() => {
    __resetRunSteeringForTests();
    noteOpeningPages([1, 2]);
  });

  it("is told to the model once, then to the reader, and no citations are asked for", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, "Record this.");
    await hook({ text: said });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(queue.mock.calls[0]?.[0]).toMatch(/nothing was recorded\. Call record/);
    const { id } = queue.mock.calls[0]![1] as { id: string };
    expect([isAppNote(id), isCitationCheckMessage(id)]).toEqual([true, false]);
    await hook({ text: `I have recorded it. ${said}` });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(notDone()).toBe("record");
  });

  it("is settled by the call", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, "Record this.");
    await hook({ text: said });
    await hook({ toolCalls: [{}], toolResults: [{ toolName: "record", output: { recorded: true } }] });
    await hook({ text: said });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(notDone()).toBeUndefined();
  });

  it("shows an answer given again once", () => {
    const parts = [
      { type: "step-start" },
      { type: "text", text: "已在文档中标出质保期条款。" },
      { type: "steering-message", id: "action-check:1" },
      { type: "text", text: "已在文档中标出质保期条款。共一处。" },
    ];
    expect(fixCitations(parts).parts.flatMap((p) => p.text ?? [])).toEqual(["已在文档中标出质保期条款。共一处。"]);
    const other = [...parts.slice(0, 3), { type: "text", text: "共标出一处。" }];
    expect(fixCitations(other).parts).toHaveLength(4);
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

  it("is not put off by one thing not being there in an answer that quotes others", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, "请把乙方的主要义务在文档里标出来。");
    await hook({ text: `乙方负责免费维修。〔p1 "abc"〕文档未说明其他义务。〔—〕` });
    await hook({ text: "文档未说明其他义务。〔—〕" });
    expect(notDone()).toBe("mark");
  });

  it("follows what the reader says while it is written", async () => {
    const steer = (type: string) => ({ steer: async () => ({ type }) }) as unknown as Parameters<typeof openRunSteering>[0];
    const marks = (queue: ReturnType<typeof vi.fn>) => queue.mock.calls.filter(([note]) => /nothing was marked/.test(String(note))).length;
    const after = async (words: string) => {
      openRunSteering(steer("delivered"));
      const queue = vi.fn();
      const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, "Highlight the payment clause");
      steerRun(words);
      await Promise.resolve();
      await Promise.resolve();
      await hook({ text: said });
      return { nudged: marks(queue), notDone: notDone() };
    };
    expect(await after("Actually, do not highlight anything; just explain.")).toEqual({ nudged: 0, notDone: undefined });
    expect(await after("算了，不用标了")).toEqual({ nudged: 0, notDone: undefined });
    // Said about something else: the model is not pressed, and the reader is told.
    expect(await after("In plain words, please.")).toEqual({ nudged: 0, notDone: "mark" });
    expect(await after("Mark the warranty too.")).toEqual({ nudged: 1, notDone: "mark" });
    expect(wantedActions("标出违约金", ["另外，请导出报告"])).toEqual({ wanted: ["mark", "export"], pressing: ["export"] });
    // Called off by name, with something else asked for or not.
    const left = (first: string, ...then: string[]) => wantedActions(first, then).wanted;
    expect(left("Highlight the fee", "Don't highlight anything; record the conclusion instead")).toEqual(["record"]);
    expect(left("把结论记录下来", "不要记录，标出付款期限")).toEqual(["mark"]);
    expect(left("Highlight the fee and record the total", "Don't highlight anything")).toEqual(["record"]);
    expect(left("标出违约金，并把结论记录下来", "不要标记了")).toEqual(["record"]);
    expect(left("Remove the highlights", "Don't remove the highlights")).toEqual([]);
    expect(left("Highlight the fee and record the total", "Never mind, export the report")).toEqual(["export"]);
    expect(left("Highlight the fee", "Don't forget to highlight the notice period")).toEqual(["mark"]);
    expect(left("把结论记录下来", "分别标出两个期限")).toEqual(["record", "mark"]);
    expect(left("标出违约金，并把结论记录下来", "不要把对买方有很大风险的那些条款都标出来")).toEqual(["record"]);
    // The latest word of two that contradict each other, whichever came first.
    expect(wantedActions("Remove all highlights", ["Highlight the fee instead"]).wanted).toEqual(["mark"]);
    expect(wantedActions("Highlight the fee", ["Remove the highlights"]).wanted).toEqual(["unmark"]);
    expect(wantedActions("把刚才那条记录撤回", ["把结论记录下来"]).wanted).toEqual(["record"]);
    expect(wantedActions("解释这一条", ["请标出违约金"])).toEqual({ wanted: ["mark"], pressing: ["mark"] });
  });

  it("what was done before it was asked for again is not that", async () => {
    openRunSteering({ steer: async () => ({ type: "delivered" }) } as unknown as Parameters<typeof openRunSteering>[0]);
    const marked = { toolCalls: [{}], toolResults: [{ toolName: "show", output: { marked: 1 } }] };
    const queue = vi.fn();
    const pressed = () => queue.mock.calls.filter(([note]) => /nothing was marked/.test(String(note))).length;
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, "Highlight the payment clause");
    await hook(marked);
    expect(notDone()).toBeUndefined();
    steerRun("Mark the warranty too.");
    await Promise.resolve();
    await Promise.resolve();
    await hook({ text: said });
    expect([pressed(), notDone()]).toEqual([1, "mark"]);
    await hook(marked);
    await hook({ text: `${said} Both are marked.` });
    expect([pressed(), notDone()]).toEqual([1, undefined]);
    // Asked for something else, what was done stays done.
    steerRun("In plain words, please.");
    await Promise.resolve();
    await Promise.resolve();
    await hook({ text: `${said} Plainly.` });
    expect([pressed(), notDone()]).toEqual([1, undefined]);
  });

  it("has nothing done that was only said, not asked for, and tells the reader", async () => {
    const queue = vi.fn();
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "付款期限是多久？")({ text: '买方在三十日内付款〔p2 "within thirty days"〕。我已将该条款标出。' });
    expect(queue.mock.calls.filter(([note]) => /Action check/.test(String(note)))).toEqual([]);
    expect(notDone()).toBe("mark");
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "付款期限是多久？")({ text: '买方在三十日内付款〔p2 "within thirty days"〕。我建议标注该条款。' });
    expect(queue.mock.calls.filter(([note]) => /Action check/.test(String(note)))).toEqual([]);
  });

  it("leaves a question, and an answer that there is no such thing, alone", async () => {
    const queue = vi.fn();
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "How do I record this?")({ text: "Press Keep." });
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "Mark the arbitration clause")({ text: "The document has no arbitration clause〔—〕." });
    expect(queue).not.toHaveBeenCalled();
    expect(notDone()).toBeUndefined();
  });
});

/** Phrase, what it asks for, and what was said before it. */
const PHRASES: ReadonlyArray<readonly [string, readonly AskedAction[], string?]> = [
  // Asked for, in a clause of its own.
  ["Find the clauses that are risky and highlight them", ["mark"]],
  ["Highlight risky clauses", ["mark"]],
  ["Mark risky clauses in the contract", ["mark"]],
  ["Highlight clauses that favour the landlord", ["mark"]],
  ["Tell me where the deadlines are and mark them", ["mark"]],
  ["Check whether the fees are capped and record what you find", ["record"]],
  ["Review this contract for risks and mark them.", ["mark"]],
  ["In section 3, highlight the deadline", ["mark"]],
  ["On page 4 underline every date", ["mark"]],
  ["What does clause 5 say? Then mark it.", ["mark"]],
  ["Could you please highlight anything about renewal?", ["mark"]],
  ["I want the payment terms highlighted", ["mark"]],
  ["I'd like you to mark Section 5", ["mark"]],
  ["Have the termination clause highlighted", ["mark"]],
  ["Can you have the report exported?", ["export"]],
  ["Explain why clause 5 is risky and highlight it", ["mark"]],
  ["Put a mark on the renewal clause", ["mark"]],
  ["Make a note of the notice period", ["record"]],
  ["Highlight the deadlines and record the conclusion", ["mark", "record"]],
  ["Mark the fees, record the total, and export the report", ["mark", "record", "export"]],
  ["Undo the marks and highlight clause 5 instead", ["unmark", "mark"]],
  ["哪些条款对我不利？标出来", ["mark"]],
  ["检查合同是否有自动续期条款，如有请标注", ["mark"]],
  ["看看有没有违约金条款，有的话标出来", ["mark"]],
  ["全文涉及金额的地方都标黄", ["mark"]],
  ["请重点标注第三条", ["mark"]],
  ["请审查这份合同对买方的风险，并把有风险的条款标出来", ["mark"]],
  ["把对买方有风险的条款标出来，最多三条", ["mark"]],
  ["填一下这份检查清单，并记录结果", ["record"]],
  ["标出付款期限，并把结论记录下来", ["mark", "record"]],
  ["第5条也标一下", ["mark"]],
  ["有风险的地方标红", ["mark"]],
  ["Flag the risky clauses", ["mark"]],
  ["能把违约金标出来吗？", ["mark"]],
  // The same again, by what was asked before.
  ["Do that again for section 5", ["mark"], "Highlight the deadlines in section 4"],
  ["Same for clause 10", ["mark"], "Mark the risky clauses"],
  ["Clause 10 as well", ["mark"], "Mark the risky clauses"],
  ["第十条也照这样做", ["mark"], "把有风险的条款标出来"],
  ["第5节也同样处理", ["record"], "把第4节的结论记录下来"],
  ["Do that again for section 5", [], "What does section 4 say?"],
  ["第十条也照这样做", [], "解释一下第九条"],
  // Taken back.
  ["Remove the highlights", ["unmark"]],
  ["Take those highlights off", ["unmark"]],
  ["Please clear all your marks", ["unmark"]],
  ["Unmark clause 5", ["unmark"]],
  ["Delete the last entry from the record", ["withdraw"]],
  ["Undo that", ["unmark"], "Mark the fees"],
  ["Undo that", ["mark"], "Remove the highlights"],
  ["Undo that", [], "Export the report"],
  ["把你刚才标的都撤销", ["unmark"]],
  ["取消标注", ["unmark"]],
  ["把高亮去掉", ["unmark"]],
  ["刚才的标注都删掉", ["unmark"]],
  ["把刚才那条记录撤回", ["withdraw"]],
  ["撤销刚才的操作", ["withdraw"], "把结论记录下来"],
  // Asked about, or told by the document: none.
  ["Why did you highlight clause 5?", []],
  ["What did you put in my record?", []],
  ["Which clauses did you mark and record?", []],
  ["How do I remove a highlight?", []],
  ["Is the renewal clause marked?", []],
  ["Have you highlighted the termination clause?", []],
  ["Have you exported the report?", []],
  ["Have the fees been marked?", []],
  ["I need the clause you highlighted", []],
  ["I need the recorded conclusion translated", []],
  ["I want the highlighted clause explained", []],
  ["I need the conclusion recorded", ["record"]],
  ["I want the fees highlighted in every section", ["mark"]],
  ["Does the vendor mark and record the calls?", []],
  ["The vendor shall keep logs, record the calls and export the data. What is that?", []],
  ["Explain how they mark and record the calls", []],
  ["Can the tenant remove fixtures?", []],
  ["When may the buyer withdraw?", []],
  ["Don't highlight anything", []],
  ["Is it the same for clause 5?", []],
  ["Mark-to-market losses in 2023", []],
  ["Explain the export restrictions", []],
  ["你刚才标了哪些条款？", []],
  ["标好了吗？", []],
  ["刚才的结论有没有记下来？", []],
  ["为什么标注第五条？", []],
  ["标注在哪里？", []],
  ["你标出来的地方为什么有风险", []],
  ["怎么取消标注？", []],
  ["合同可以撤销吗？", []],
  ["取消订单要付多少违约金？", []],
  ["不要标注，只解释", []],
  ["不要把所有内容标出来", []],
  ["先别把第3条也标出来", []],
  ["不用全部标注", []],
  ["无需将全文条款标出", []],
  ["能不能不要把内容记录下来", []],
  ["第十条不要照这样做", [], "把有风险的条款标出来"],
  ["别忘了把条款标出来", ["mark"]],
  ["不要遗漏，把所有内容都标出来", ["mark"]],
  ["不需要付款的条款都标出来", ["mark"]],
  ["不要解释，把条款标出来", ["mark"]],
  ["不再标注的条款有哪些", []],
  ["乙方应清点设备，标注编号，并记录结果。这是什么意思？", []],
  ["第3条标注了什么？", []],
  ["第5条也是这样吗？", [], "把第4条标出来"],
  ["标的额是多少", []],
];

describe("requests, clause by clause (59.0)", () => {
  it.each(PHRASES.map(([words, actions, before = ""]) => ({ words, actions, before })))("$words", ({ words, actions, before }) => {
    expect(askedActions(words, before ? [before] : [])).toEqual(actions);
  });

  it("goes back through more than one \"the same\"", () => {
    expect(askedActions("第6条也一样", ["标出第4条", "第5条也照做"])).toEqual(["mark"]);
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
});

describe("a question about marks and records asks for none (58.0)", () => {
  it.each([
    "由公式3导出公式4的条件是什么？", "请解释导出过程", "本文导出了哪些结论", "第3节的导出是否严谨",
    "记录保存多久？", "记录显示了什么", "请总结会议记录", "把会议记录总结一下", "合同要求把温度写进记录吗", "请把记录要求翻译成英文",
    "图上标出的点是什么", "图中标红的部分说明什么", "画出的曲线代表什么", "划出的区域面积多大", "给我讲讲标注规范", "请说明标注方法",
    "What does the mark on page 3 mean?", "Summarize the record", "List the marks the author gives",
  ])("%s", (question) => expect(askedAction(question)).toBeNull());

  it.each([
    ["请标出哪些条款涉及违约金", "mark"], ["在第3页标出违约金条款", "mark"], ["找出违约金并标出来", "mark"], ["麻烦把第5条划出来", "mark"], ["标记第三条", "mark"], ["对付款条款做标注", "mark"],
    ["总结这一章，并把要点记录下来", "record"], ["请记录违约金比例", "record"], ["把付款日期加到记录里", "record"], ["记下这一点", "record"],
    ["把报告导出为PDF", "export"], ["导出记录", "export"], ["导出带标注的PDF", "export"],
  ])("%s: %s", (question, action) => expect(askedAction(question)).toBe(action));

  it("what the document says was done is not the answer's own doing", () => {
    for (const said of ["文中已标注的数字为 12。", "公司已将数据记录在附录。", "已记录的事件共 5 起。"]) expect(claimedAction(said)).toBeNull();
  });
});

/** Refusals, however they are put: none is a request, and each calls off what was asked for. */
const REFUSALS = [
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
/** Requests about what is not so, or that follow a no. */
const NOT_REFUSALS = [
  "I want the clause highlighted", "I need this recorded", "Have it highlighted", "Get it exported", "Mark clause 5",
  "Don't explain, just highlight it", "Highlight clauses with no cap", "No, highlight clause 5", "Not that one, mark clause 6",
  "Highlight the clause that does not apply", "Don't forget to highlight it", "把条款标出来", "不是这条，把第5条标出来", "把没有上限的条款标出来", "把不合理的条款标出来", "不对，把第5条标出来",
  "没错，把它标出来", "请把不得转让的条款标出来", "标出不得转让的条款", "把甲方不需要付款的地方都标出来", "把未注明日期的条款都标出来", "能不能把条款标出来", "可不可以把条款标出来", "要不把条款标出来", "别忘记把条款标出来", "不妨把条款标出来",
  "把别的条款也标出来", "把禁止转让的条款都标出来", "合同里禁止转让的条款都标出来", "没有上限的条款都标出来", "你能不能把条款都标出来", "不好意思，把条款标出来", "不用解释，直接把条款标出来", "记录第3条", "导出记录", "把禁止竞争条款标出来",
  "把不得转让条款标出来", "把禁止行为标出来", "禁止行为都标出来", "把停止侵害条款标出来", "把无需通知条款都标出来", "不得将合同转让的条款都标出来", "别人的条款也标出来", "把竞业禁止条款标出来", "把不应支付的费用标出来", "把不能退款的地方都标出来",
  "先翻译，再把条款标出来", "翻译一下再标出来", "需要再标一下第5条", "我想要再标一下第5条", "把不标明价格的条款标出来", "把没记录的事项记录下来", "I need those terms highlighted",
  "Highlight no-compete clauses", "Highlight non-compete terms", "Mark the no-assignment clause", "Record the nothing-owed clause",
  "I want the no-compete clause highlighted", "I want clauses without a cap highlighted",
];

describe("a refusal is no request (59.0)", () => {
  const after = (words: string) => wantedActions("Mark it. Record it. Export it.", [words]).wanted;
  it.each(REFUSALS)("%s", (words) => {
    expect(askedActions(words)).toEqual([]);
    expect(after(words).length).toBeLessThan(3);
  });
  it.each(NOT_REFUSALS)("%s", (words) => {
    expect(askedActions(words)).toHaveLength(1);
    expect(after(words)).toHaveLength(3);
  });
});
