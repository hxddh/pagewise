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
