import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { DOCUMENT_TOOL_NAMES } from "./document-tool-names";
import {
  liveActivity,
  segmentMessageParts,
  summarizeToolSteps,
  toolActivityLabel,
  toolStepFromPart,
  toolStepLabel,
  type ToolStepInfo,
} from "./tool-steps-summary";

const t = (key: string, vars?: Record<string, string | number>) => {
  const map: Record<string, string> = {
    "agent.toolSearch": `已搜索“${vars?.query ?? ""}”`,
    "agent.toolWorking": "已调用工具",
    "agent.toolReadPage": `已读取第 ${vars?.page} 页`,
    "agent.toolIndex": "已浏览文档",
    "agent.activitySearch": "正在搜索文档…",
    "agent.activityReadRange": "正在阅读页面…",
    "agent.activityWorking": "处理中…",
    "agent.toolsSummarySearch": `已搜索 ${vars?.count} 次`,
    "agent.toolsSummaryRead": `已读取 ${vars?.count} 次`,
    "agent.toolsSummaryIndex": `已浏览文档 ${vars?.count} 次`,
    "agent.toolsSummaryOther": `已调用工具 ${vars?.count} 次`,
    "agent.toolsSummarySep": " · ",
    "agent.toolsSummarySteps": `已完成 ${vars?.count} 个步骤`,
  };
  return map[key] ?? key;
};

describe("summarizeToolSteps", () => {
  it("does not aggregate a single step", () => {
    const steps: ToolStepInfo[] = [
      {
        toolName: "search",
        bucket: "search",
        label: "已搜索“foo”",
        key: "search:foo",
        running: false,
      },
    ];
    const s = summarizeToolSteps(steps, t);
    expect(s.aggregate).toBe(false);
    expect(s.summary).toBe("已搜索“foo”");
  });

  it("aggregates repeated searches", () => {
    const mk = (query: string): ToolStepInfo => ({
      toolName: "search",
      bucket: "search",
      label: `已搜索“${query}”`,
      key: `search:${query}`,
      running: false,
    });
    const s = summarizeToolSteps(
      [mk("庞莱臣"), mk("庞增和"), mk("庞叔令"), mk("庞莱臣")],
      t,
    );
    expect(s.aggregate).toBe(true);
    expect(s.summary).toBe("已搜索 4 次");
    expect(s.details).toEqual([
      { label: "已搜索“庞莱臣”", count: 2 },
      { label: "已搜索“庞增和”", count: 1 },
      { label: "已搜索“庞叔令”", count: 1 },
    ]);
  });

  it("aggregates mixed tool types", () => {
    const s = summarizeToolSteps(
      [
        {
          toolName: "search",
          bucket: "search",
          label: "已搜索“a”",
          key: "search:a",
          running: false,
        },
        {
          toolName: "read",
          bucket: "read",
          label: "已读取第 3 页",
          key: "read:3",
          running: false,
        },
        {
          toolName: "list_documents",
          bucket: "other",
          label: "已调用工具",
          key: "other:list_documents",
          running: false,
        },
      ],
      t,
    );
    expect(s.summary).toBe("已搜索 1 次 · 已读取 1 次 · 已调用工具 1 次");
  });

  it("shows live progress while a tool is running", () => {
    const s = summarizeToolSteps(
      [
        {
          toolName: "search",
          bucket: "search",
          label: "已搜索“南京博物院”",
          key: "search:南京博物院",
          running: false,
        },
        {
          toolName: "read",
          bucket: "read",
          label: "正在阅读页面…",
          key: "read:tc2",
          running: true,
        },
      ],
      t,
    );
    expect(s.aggregate).toBe(true);
    expect(s.summary).toBe("已搜索 1 次 · 正在阅读页面…");
    expect(s.anyRunning).toBe(true);
  });
});

describe("segmentMessageParts", () => {
  it("groups consecutive tool parts", () => {
    const parts = [
      { type: "tool-search", toolCallId: "1", state: "output-available" },
      { type: "tool-read", toolCallId: "2", state: "output-available" },
      { type: "text", text: "answer" },
    ] as unknown as UIMessage["parts"];

    const segments = segmentMessageParts(parts);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.kind).toBe("tools");
    expect(segments[1]?.kind).toBe("part");
  });

  it("groups tools across step-start boundaries", () => {
    const parts = [
      { type: "step-start" },
      {
        type: "tool-search",
        toolCallId: "1",
        state: "output-available",
        input: { query: "南京博物院" },
      },
      { type: "step-start" },
      {
        type: "tool-search",
        toolCallId: "2",
        state: "output-available",
        input: { query: "南京博物院" },
      },
      { type: "text", text: "answer" },
    ] as unknown as UIMessage["parts"];

    const segments = segmentMessageParts(parts);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.kind).toBe("tools");
    if (segments[0]?.kind === "tools") {
      expect(segments[0].parts).toHaveLength(2);
    }
  });

  it("groups tools separated by reasoning parts", () => {
    const parts = [
      {
        type: "tool-search",
        toolCallId: "1",
        state: "output-available",
        input: { query: "江南春" },
      },
      { type: "reasoning", text: "planning next search" },
      {
        type: "tool-search",
        toolCallId: "2",
        state: "output-available",
        input: { query: "江南春" },
      },
      { type: "tool-list_documents", toolCallId: "3", state: "output-available" },
      {
        type: "tool-outline",
        toolCallId: "4",
        state: "output-available",
      },
      { type: "text", text: "answer" },
    ] as unknown as UIMessage["parts"];

    const segments = segmentMessageParts(parts);
    expect(segments).toHaveLength(3);
    expect(segments[0]?.kind).toBe("tools");
    if (segments[0]?.kind === "tools") {
      expect(segments[0].parts).toHaveLength(4);
    }
    expect(segments[1]?.kind).toBe("part");
    if (segments[1]?.kind === "part") {
      expect(segments[1].part.type).toBe("reasoning");
    }
    expect(segments[2]?.kind).toBe("part");
  });

  it("keeps intro text before the tool block", () => {
    const parts = [
      { type: "text", text: "让我搜索一下" },
      {
        type: "tool-search",
        toolCallId: "1",
        state: "output-available",
        input: { query: "江南春" },
      },
      { type: "text", text: "answer" },
    ] as unknown as UIMessage["parts"];

    const segments = segmentMessageParts(parts);
    expect(segments).toHaveLength(3);
    expect(segments[0]?.kind).toBe("part");
    if (segments[0]?.kind === "part") {
      expect(segments[0].part.type).toBe("text");
    }
    expect(segments[1]?.kind).toBe("tools");
    expect(segments[2]?.kind).toBe("part");
  });
});

describe("toolStepLabel", () => {
  it("builds stable keys for search queries", () => {
    const { key, bucket } = toolStepLabel(
      "search",
      { query: "测试" },
      t,
    );
    expect(key).toBe("search:测试");
    expect(bucket).toBe("search");
  });
});

describe("page anchors on tool steps", () => {
  it("carries the page a read went to, so the step list can lead back to it", () => {
    expect(toolStepLabel("read", { pages: 12 }, t).page).toBe(12);
    expect(toolStepLabel("read", { pages: "8-14" }, t).page).toBe(8);
    expect(toolStepLabel("read", { pages: "3, 9" }, t).page).toBe(3);
  });

  it("has no page for steps that did not go to one", () => {
    expect(toolStepLabel("search", { query: "revenue" }, t).page).toBeUndefined();
    expect(toolStepLabel("outline", {}, t).page).toBeUndefined();
  });

  it("keeps the anchor on the summarized detail rows", () => {
    const steps = [
      { toolName: "read", bucket: "read" as const, label: "p12", key: "read:12", running: false, page: 12 },
      { toolName: "read", bucket: "read" as const, label: "p12", key: "read:12", running: false, page: 12 },
      { toolName: "search", bucket: "search" as const, label: "s", key: "search:x", running: false },
    ];
    const { details } = summarizeToolSteps(steps, t);
    const read = details.find((d) => d.label === "p12");
    expect(read?.count).toBe(2);
    expect(read?.page).toBe(12);
    expect(details.find((d) => d.label === "s")?.page).toBeUndefined();
  });
});

describe("every document tool has its own step sentence (21.0)", () => {
  // `read_figure`, `read_section`, `note_finding` and `revise_finding` (now look, read and record) had
  // sentences in the catalogue — their progress lines used them — and fell to
  // "Working…" in the step list. A tool added without a case here fails this.
  const tKeys = (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key;
  const inputs: Record<string, unknown> = {
    read: { pages: "1-3" },
    search: { query: "fee" },
    outline: {},
    look: { page: 4 },
    show: { page: 4 },
    record: { claim: "x", pages: [1] },
  };

  it.each(DOCUMENT_TOOL_NAMES.map((name) => [name]))("%s", (name) => {
    const step = toolStepLabel(name, inputs[name], tKeys);
    expect(step.label).not.toMatch(/toolWorking|activityWorking/);
    expect(toolActivityLabel(name, tKeys, inputs[name])).not.toMatch(/activityWorking/);
  });

  it("names the page of a figure and the title of a section", () => {
    expect(toolStepLabel("look", { page: 4 }, tKeys).label).toBe('agent.activityFigure:{"page":4}');
    expect(toolStepLabel("look", { page: 4 }, tKeys).page).toBe(4);
    expect(toolStepLabel("read", { section: "Terms" }, tKeys).label).toBe('agent.activityReadSection:{"title":"Terms"}');
    expect(toolStepLabel("read", { section: "Terms" }, tKeys).bucket).toBe("read");
  });
});

describe("preliminary tool outputs", () => {
  // The outline tool streams `{ status: "building", done, total }` before its
  // result; those outputs arrive as `output-available` with `preliminary`.
  const building = {
    type: "tool-outline",
    toolCallId: "call-1",
    state: "output-available",
    preliminary: true,
    input: {},
    output: { status: "building", done: 3, total: 40 },
  };
  const finished = { ...building, preliminary: undefined, output: { status: "done" } };

  it("counts a step with only a preliminary output as still running", () => {
    expect(toolStepFromPart(building as never, t).running).toBe(true);
    expect(toolStepFromPart(finished as never, t).running).toBe(false);
  });

  it("reports the step as the run's live activity until its final output", () => {
    const message = (part: object) => ({ id: "m", role: "assistant", parts: [part] }) as unknown as UIMessage;
    expect(liveActivity(message(building), t)).not.toBeNull();
    expect(liveActivity(message(finished), t)).toBeNull();
  });
});

describe("section summaries are a step of their own (46.0)", () => {
  const tKeys = (key: string) => key;
  const base = { type: "tool-outline", toolCallId: "call-2", input: { sections: true } };

  it("counts the summaries while they are written", () => {
    const step = toolStepFromPart(
      { ...base, state: "output-available", preliminary: true, output: { status: "building", done: 3, total: 12 } } as never,
      tKeys,
    );
    expect(step.label).toBe("agent.activitySectionMapProgress");
    expect(step.running).toBe(true);
  });

  it("says how many model calls they took once done, and not the free survey's label", () => {
    const built = toolStepFromPart(
      { ...base, state: "output-available", output: { totalPages: 300, sectionMapCalls: 12 } } as never,
      tKeys,
    );
    expect(built.label).toBe("agent.toolSectionMapBuilt");
    const kept = toolStepFromPart({ ...base, state: "output-available", output: { totalPages: 300 } } as never, tKeys);
    expect(kept.label).toBe("agent.toolSectionMap");
    const survey = toolStepFromPart(
      { ...base, input: {}, state: "output-available", output: { totalPages: 300 } } as never,
      tKeys,
    );
    expect(survey.label).toBe("agent.toolIndex");
  });
});

describe("record listing and withdrawal steps (v44)", () => {
  it("names a record listing and a withdrawal for what they are", () => {
    expect(toolStepLabel("search", { in: ["record"] }, t).label).toBe("agent.toolListRecord");
    expect(toolStepLabel("search", { in: ["text"] }, t).label).toBe("正在搜索文档…");
    expect(toolStepLabel("record", { op: "withdraw", id: "abc123" }, t).label).toBe("agent.activityWithdrawFinding");
    expect(toolActivityLabel("record", t, { op: "withdraw", id: "abc123" })).toBe("agent.activityWithdrawFinding");
    expect(toolActivityLabel("record", t, { claim: "x" })).toBe("agent.activityNoteFinding");
  });
});

describe("marks in the steps (56.0)", () => {
  const show = (marks: object[], output: object) =>
    toolStepFromPart({ type: "tool-show", state: "output-available", input: { marks }, output } as never, (k, v) => `${k}${v ? JSON.stringify(v) : ""}`);
  const two = [{ page: 3, quote: "a" }, { page: 9, quote: "b" }];

  it("does not say it marked what it did not find", () => {
    expect(show(two, { marked: 0, notFound: two }).label).toBe('agent.activityMarkNone{"page":"3, 9"}');
    expect(show(two, { marked: 1, notFound: [two[1]!] }).label).toBe('agent.activityMark{"page":"3"}');
  });

  it("names the marks in the summary instead of counting a tool", () => {
    const { summary } = summarizeToolSteps([show(two, { marked: 2 }), show([two[0]!], { marked: 1 })], (k) => k);
    expect(summary).toContain("agent.activityMark");
    expect(summary).not.toContain("toolsSummaryOther");
  });
});
