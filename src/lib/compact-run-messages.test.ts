import { describe, expect, it } from "vitest";
import {
  checkRunMessages,
  compactRunMessages,
  estimateMessagesTokens,
  KEEP_RECENT_TOKENS,
  measuredTokenScale,
} from "./compact-run-messages";
import { readToModelOutput } from "./agent-tools/model-output";

type Msg = { role: string; content: unknown };

function read(id: string, page: number, chars: number): Msg[] {
  return [
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: id, toolName: "read", input: { pages: page } },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "read",
          output: { type: "json", value: { pages: [{ page, text: "x".repeat(chars) }] } },
        },
      ],
    },
  ];
}

function sizeOf(messages: readonly Msg[]): number {
  return JSON.stringify(messages).length;
}

function outputs(messages: readonly Msg[]): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      out.push((part as { output?: { value?: unknown } }).output?.value);
    }
  }
  return out;
}

describe("compactRunMessages", () => {
  it("keeps the newest result whole however large it is", () => {
    const messages: Msg[] = [
      { role: "user", content: "q" },
      ...read("big", 1, 40_000),
      ...read("bigger", 2, 40_000),
    ];
    const values = outputs(compactRunMessages(messages) as Msg[]);
    // One result larger than the whole budget still goes through intact —
    // dropping what the model is reasoning over right now would be worse than
    // the tokens it costs.
    expect(typeof values[1]).toBe("object");
  });

  it("counts tokens, not characters: a Chinese page fills the window four times faster (v33)", () => {
    const cn = (id: string, page: number): Msg[] =>
      read(id, page, 0).map((m) =>
        m.role === "tool"
          ? { ...m, content: [{ ...(m.content as object[])[0], output: { type: "json", value: { pages: [{ page, text: "合同".repeat(1_800) }] } } }] }
          : m,
      );
    const english: Msg[] = [{ role: "user", content: "q" }];
    const chinese: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 4; i++) {
      english.push(...read(`e${i}`, i, 3_600));
      chinese.push(...cn(`c${i}`, i));
    }
    // Same 3,600 characters a page: 900 tokens of English, 3,600 of Chinese.
    expect(compactRunMessages(english, 12_000)).toBe(english);
    expect(compactRunMessages(chinese, 12_000)).not.toBe(chinese);
  });

  it("leaves a short run untouched — the model is still using those results", () => {
    const messages: Msg[] = [
      { role: "user", content: "what does it say" },
      ...read("a", 1, 6000),
      ...read("b", 2, 6000),
    ];
    expect(compactRunMessages(messages)).toBe(messages);
  });

  it("shortens the reads the model has moved past", () => {
    const messages: Msg[] = [{ role: "user", content: "summarize" }];
    for (let i = 1; i <= 10; i++) messages.push(...read(`c${i}`, i, 6000));

    const before = sizeOf(messages);
    const after = compactRunMessages(messages);
    const size = sizeOf(after as Msg[]);

    // What is left is the pages still in play, not ten copies of the document:
    // the payload is bounded by how many results are kept, not by how many
    // pages the run has read.
    expect(before).toBeGreaterThan(60_000);
    // Bounded by the keep budget, not by how many pages the run has read.
    expect(size).toBeLessThan(KEEP_RECENT_TOKENS * 4 + 6_000);
    // The newest results survive at full length.
    const values = outputs(after as Msg[]);
    expect(values).toHaveLength(10);
    // The newest survive whole; the oldest are summaries.
    expect(typeof values[values.length - 1]).toBe("object");
    expect(String(values[0])).toMatch(/^\[Read page \d+, 6000 chars/);
  });

  it("keeps every tool call paired with a result", () => {
    const messages: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 8; i++) messages.push(...read(`d${i}`, i, 3000));

    const after = compactRunMessages(messages) as Msg[];
    expect(after).toHaveLength(messages.length);
    const calls = after.filter((m) => m.role === "assistant").length;
    const results = after.filter((m) => m.role === "tool").length;
    expect(calls).toBe(8);
    expect(results).toBe(8);
  });

  it("is idempotent — a second pass changes nothing", () => {
    const messages: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 9; i++) messages.push(...read(`e${i}`, i, 4000));

    const once = compactRunMessages(messages);
    const twice = compactRunMessages(once);
    expect(twice).toBe(once);
  });

  it("does not touch a figure description — it cost a billed vision call", () => {
    const messages: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 8; i++) messages.push(...read(`f${i}`, i, 2000));
    messages.splice(1, 0, {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "fig",
          toolName: "look",
          output: { type: "json", value: { description: "a bar chart of revenue" } },
        },
      ],
    });

    const after = compactRunMessages(messages) as Msg[];
    const figure = after
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .find((p) => (p as { toolCallId?: string }).toolCallId === "fig");
    expect((figure as { output: { value: unknown } }).output.value).toEqual({
      description: "a bar chart of revenue",
    });
  });

  it("survives messages with no tool traffic at all", () => {
    const messages: Msg[] = [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ];
    expect(compactRunMessages(messages)).toBe(messages);
    expect(compactRunMessages(undefined)).toEqual([]);
  });
});

/**
 * A long run never leaves a page it read out of reach (24.0).
 *
 * The replay reads every page of a document in order, as a list-every-term
 * question does, with compaction between steps exactly as `prepareStep` runs
 * it. At the last step every page must either still be in the context at full
 * length, or come back with its text when asked for again. Before 24.0 the
 * first pages were in neither place: shortened away, and answered "already
 * returned in full".
 */
describe("the step being worked on (24.0)", () => {
  it("never compacts parallel tool results in the latest step", async () => {
    const parallelStep: Msg[] = [
      { role: "user", content: "compare" },
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "p1", toolName: "read", input: { pages: 1 } },
          { type: "tool-call", toolCallId: "p2", toolName: "read", input: { pages: 2 } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "p1",
            toolName: "read",
            output: { type: "json", value: { pages: [{ page: 1, text: "x".repeat(12_000) }] } },
          },
          {
            type: "tool-result",
            toolCallId: "p2",
            toolName: "read",
            output: { type: "json", value: { pages: [{ page: 2, text: "y".repeat(12_000) }] } },
          },
        ],
      },
    ];
    const compacted = compactRunMessages(parallelStep, 16_000) as Msg[];
    expect(compacted).toBe(parallelStep);
  });
});


/** A read whose model output is the plain-text rendering (42.x), as the SDK sends it. */
function textRead(id: string, page: number, chars: number): Msg[] {
  const rendered = readToModelOutput({ output: { pages: [{ page, text: "y".repeat(chars) }], budget: { usedTokens: 0, maxTokens: 1, scansLeft: 0 } } });
  return [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "read", input: { pages: page } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: "read", output: rendered }] },
  ];
}

describe("plain-text tool outputs (42.x)", () => {
  it("compacts a rendered read the way it compacted the JSON one", () => {
    const messages: Msg[] = [{ role: "user", content: "summarize" }];
    for (let i = 1; i <= 10; i++) messages.push(...textRead(`t${i}`, i, 6000));
    const values = outputs(compactRunMessages(messages) as Msg[]);
    expect(String(values[0])).toBe("[Read page 1, 6000 chars — read again to quote verbatim]");
    expect(String(values[values.length - 1])).toMatch(/^--- Page 10 ---/);
  });

  it("keeps the latest exchange (mapToolResults' exchangesFromEnd 0) whole, after a look image turn too", () => {
    const messages: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 6; i++) messages.push(...textRead(`l${i}`, i, 12_000));
    messages.push({ role: "user", content: [{ type: "text", text: "Page 2, as `look` sees it." }, { type: "image", image: new Uint8Array([1]), mediaType: "image/png" }] });
    const values = outputs(compactRunMessages(messages, 8_000) as Msg[]);
    expect(String(values[5])).toMatch(/^--- Page 6 ---/);
    expect(String(values[4])).toMatch(/^\[Read page 5/);
  });
});

describe("real token counts drive compaction (42.x)", () => {
  it("a measured scale above 1 compacts what the estimate thought fit", () => {
    const english: Msg[] = [{ role: "user", content: "q" }];
    for (let i = 1; i <= 4; i++) english.push(...read(`s${i}`, i, 3_600));
    expect(compactRunMessages(english, 12_000)).toBe(english);
    expect(compactRunMessages(english, 12_000, { tokenScale: 4 })).not.toBe(english);
  });

  it("measures the scale on growth, so the fixed prompt cancels out, and clamps it", () => {
    expect(measuredTokenScale([])).toBe(1);
    expect(measuredTokenScale([{ estimated: 1_000, actual: 5_000 }])).toBe(1);
    // 4,000 more estimated, 8,000 more counted: two real tokens per estimated one.
    expect(measuredTokenScale([{ estimated: 1_000, actual: 5_000 }, { estimated: 5_000, actual: 13_000 }])).toBe(2);
    // Too little growth to measure.
    expect(measuredTokenScale([{ estimated: 1_000, actual: 5_000 }, { estimated: 1_500, actual: 9_000 }])).toBe(1);
    expect(measuredTokenScale([{ estimated: 0, actual: 0 }, { estimated: 2_000, actual: 100_000 }])).toBe(4);
  });

  it("estimates a step's messages, images at a fixed price", () => {
    expect(estimateMessagesTokens([{ role: "user", content: "abcd".repeat(10) }])).toBe(10);
    expect(estimateMessagesTokens([{ role: "user", content: [{ type: "image", image: new Uint8Array(1) }] }])).toBe(1_600);
  });
});

describe("look images riding in tool results (Responses API, 42.x)", () => {
  const lookResult = (id: string, page: number): Msg[] => [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "look", input: { page } }] },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "look",
          output: {
            type: "content",
            value: [
              { type: "text", text: `{"page":${page},"attached":true}` },
              { type: "text", text: `Page ${page}, as \`look\` sees it.` },
              { type: "file", data: { type: "data", data: new Uint8Array([page]) }, mediaType: "image/png" },
            ],
          },
        },
      ],
    },
  ];

  it("keeps the newest two images and says the older ones were seen", () => {
    const messages: Msg[] = [{ role: "user", content: "q" }];
    for (let p = 1; p <= 4; p++) messages.push(...lookResult(`k${p}`, p));
    const after = compactRunMessages(messages) as Msg[];
    const outs = after.flatMap((m) => (m.role === "tool" ? (m.content as Array<{ output: { type: string; value: unknown } }>) : [])).map((p) => p.output);
    expect(outs.map((o) => o.type)).toEqual(["text", "text", "content", "content"]);
    expect(outs[0]!.value).toBe('{"page":1,"attached":true}\n[Page 1 image previously viewed — call look again if needed.]');
  });
});

describe("checkRunMessages: every tool call keeps its result (42.x)", () => {
  const good: Msg[] = [{ role: "user", content: "q" }, ...read("v1", 1, 100)];

  it("passes a sound history through", () => {
    const candidate = [...good];
    expect(checkRunMessages(candidate, good)).toBe(candidate);
  });

  it("throws in development and tests when compaction broke the pairing", () => {
    const broken = good.slice(0, 2).concat([{ role: "user", content: "next" }]);
    expect(() => checkRunMessages(broken, good)).toThrow(/missing-tool-result/);
  });
});
