import { beforeEach, describe, expect, it, vi } from "vitest";
import { askedAction, claimedAction, doneBy } from "./asked-action";

const PAGES = vi.hoisted(() => ["The warranty is thirty-six months from acceptance.", "The buyer pays within thirty days."]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const doc = { kind: "pdf", totalPages: 2, path: "/d.pdf", pages: PAGES.map((text, i) => ({ page: i + 1, text })) };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc }) };
});
import { __resetRunSteeringForTests } from "./agent-steering";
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
    ["Remove the marks you made", null],
    ["合同里有没有标注交货日期？", null],
    ["What is the record date?", null],
    ["Keep the answer short: what is the fee?", null],
    ["验收记录由谁保存？", null],
    ["Who must keep the maintenance record?", null],
    ["Does the vendor record the calls?", null],
    ["Mark Twain wrote which chapter?", null],
    ["甲方逾期付款要承担什么责任？", null],
  ] as const)("%s", (question, action) => {
    expect(askedAction(question)).toBe(action);
  });

  it.each([
    ["已在文档中标出乙方的主要义务，并已记录。", "mark"],
    ["I have recorded the conclusion.", "record"],
    ["The land has been marked with posts.", null],
    ['双方已记录交接情况〔p2 "记录"〕。', null],
    ["乙方应记录故障。", null],
  ] as const)("reads what the answer says it did: %s", (answer, action) => {
    expect(claimedAction(answer)).toBe(action);
  });

  it("counts a call that did it, not one that was refused", () => {
    expect(doneBy({ toolName: "record", output: { recorded: true } })).toBe("record");
    expect(doneBy({ toolName: "record", output: { recorded: false, reason: "pass pages and claim" } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 0 } })).toBeNull();
    expect(doneBy({ toolName: "show", output: { shown: true, marked: 2 } })).toBe("mark");
  });
});

describe("asked for and not done (58.0)", () => {
  const notDone = () => (createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { notDone?: string }).notDone;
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

  it("leaves a question, and an answer that there is no such thing, alone", async () => {
    const queue = vi.fn();
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "How do I record this?")({ text: "Press Keep." });
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, "Mark the arbitration clause")({ text: "The document has no arbitration clause〔—〕." });
    expect(queue).not.toHaveBeenCalled();
    expect(notDone()).toBeUndefined();
  });
});
