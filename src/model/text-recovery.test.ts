import { describe, expect, it } from "vitest";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { thinkingApart } from "../lib/stray-thinking";
import { textRecovery, writtenCalls } from "./text-recovery";

const tools = new Set(["read", "search"]);
type Part = LanguageModelV4StreamPart;
/** A model of its own for each reply: what one server does is remembered for the next. */
let asked = 0;

/** What `reply`, streamed `size` characters at a time, comes out as. */
async function pass(reply: string, size = 3, names = [...tools], modelId = `m${(asked += 1)}`) {
  const parts: Part[] = [{ type: "text-start", id: "t" }];
  for (let i = 0; i < reply.length; i += size) parts.push({ type: "text-delta", id: "t", delta: reply.slice(i, i + size) });
  parts.push({ type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} as never });
  const { stream } = await textRecovery.wrapStream!({
    doStream: async () => ({ stream: new ReadableStream<Part>({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) }),
    params: { prompt: [], tools: names.map((name) => ({ type: "function", name, inputSchema: {} })) },
    model: { provider: "local", modelId },
  } as never);
  const out: Part[] = [];
  for await (const p of stream as unknown as AsyncIterable<Part>) out.push(p);
  const join = (type: string) => out.flatMap((p) => (p.type === type && "delta" in p ? [p.delta] : [])).join("");
  return {
    text: join("text-delta"),
    thought: join("reasoning-delta"),
    out,
    calls: out.flatMap((p) => (p.type === "tool-call" ? [[p.toolName, JSON.parse(p.input)]] : [])),
    finish: out.flatMap((p) => (p.type === "finish" ? [p.finishReason.unified] : []))[0],
  };
}

it.each([1, 3, 500])("takes thinking out of its tags, %i characters at a time", async (size) => {
  expect(await pass("<think>\nPage 3?\n</think>\n\nIt is 36 months.", size)).toMatchObject({ text: "It is 36 months.", thought: "\nPage 3?\n", calls: [] });
});

it.each([
  ['{"name": "read", "arguments": {"pages": "3"}}', 1],
  ['```json\n{"name": "read", "arguments": {"pages": "3"}}\n```', 1],
  ['{"type":"function","function":{"name":"read","parameters":{"pages":"3"}}}', 1],
  ['<tool_call>\n{"name": "read", "arguments": {"pages": "3"}}\n</tool_call>\n<tool_call>\n{"name": "read", "arguments": {"pages": "3"}}\n</tool_call>', 2],
  ['[{"name": "read", "arguments": "{\\"pages\\": \\"3\\"}"}]', 1],
])("makes the call that was written out: %s", async (reply, count) => {
  const r = await pass(reply);
  expect(r.calls).toEqual(Array.from({ length: count }, () => ["read", { pages: "3" }]));
  expect(r).toMatchObject({ text: "", finish: "tool-calls" });
});

it.each([
  // Answers about JSON, about tools and about the tags are answers.
  '{"name": "Acme Ltd", "address": {"city": "Leeds"}}',
  '```json\n{"name": "read_file", "arguments": {"path": "a"}}\n```',
  'The request body is:\n\n{"name": "read", "arguments": {"pages": "3"}}',
  '{"name": "read", "arguments": {"pages": "3"}}\n\nThis is the call the manual describes on page 4.',
  '{"name": "read", "arguments": {}, "result": "ok"}',
  "[p3] says the term is 36 months.",
  "The model writes `<think>` before it answers and `</think>` after.",
  "`<think>` opens the model's thinking.",
  "```python\nprint('x')\n```",
  "{",
])("leaves an answer alone: %s", async (reply) => {
  for (const size of [1, 7, 500]) expect(await pass(reply, size)).toMatchObject({ text: reply, thought: "", calls: [], finish: "stop" });
});

it("offers no call of a tool the step was not given", () => {
  expect(writtenCalls('{"name":"read","arguments":{}}', new Set())).toBeNull();
});

/** The transcript's parts, as the SDK builds them from the stream and the app reads them. */
function transcript(out: Part[]) {
  const parts = new Map<string, { type: string; text: string; providerMetadata?: unknown }>();
  for (const p of out) {
    if (p.type === "text-start" || p.type === "reasoning-start") parts.set(p.id, { type: p.type.slice(0, -6), text: "" });
    else if (p.type === "text-delta" || p.type === "reasoning-delta") parts.get(p.id)!.text += p.delta;
    else if (p.type === "text-end") parts.get(p.id)!.providerMetadata = p.providerMetadata;
  }
  const read = thinkingApart([...parts.values()]);
  const of = (type: string) => read.flatMap((p) => (p.type === type ? [p.text] : [])).join("");
  return { text: of("text"), thought: of("reasoning") };
}

describe("a closing tag that was never opened (57.0)", () => {
  const LEAK = "The reader asks for the term.\nPage 3 says so.\n</think>\n\nIt is 36 months.";

  it.each([1, 3, 500])("is the end of the thinking before it, %i characters at a time", async (size) => {
    const r = await pass(LEAK, size);
    expect(transcript(r.out)).toEqual({ text: "It is 36 months.", thought: "The reader asks for the term.\nPage 3 says so.\n" });
    expect(r.finish).toBe("stop");
  });

  it("is known from then on: the next reply's thinking is never shown as the answer", async () => {
    await pass(LEAK, 3, [...tools], "leaky");
    const next = await pass(LEAK, 3, [...tools], "leaky");
    expect(next).toMatchObject({ text: "It is 36 months.", thought: "The reader asks for the term.\nPage 3 says so.\n" });
    // A reply of the same model that does not think is not lost, and ends the assumption.
    expect(transcript((await pass("It is 24 months.", 3, [...tools], "leaky")).out).text).toBe("It is 24 months.");
    expect(await pass("It is 12 months.", 3, [...tools], "leaky")).toMatchObject({ text: "It is 12 months.", thought: "" });
  });

  it("still makes the call written after it, and drops a tag with nothing before it", async () => {
    const call = await pass('Look at page 3.\n</think>\n{"name": "read", "arguments": {"pages": "3"}}');
    expect(call.calls).toEqual([["read", { pages: "3" }]]);
    expect(transcript(call.out).text).toBe("");
    expect(await pass("</think>\n\nIt is 36 months.")).toMatchObject({ text: "It is 36 months.", thought: "" });
    expect(transcript((await pass("Nothing to add.</think>")).out)).toEqual({ text: "", thought: "Nothing to add." });
  });

  it.each([
    "The model closes with `</think>`\nand then answers.",
    "It ends so:\n\n```\n<think>\nhm\n</think>\n```\n\nThat is all.",
    'The manual says "the tag\u00a0</think>"\non page 4.',
    'The rule is 〔p4 "ends with </think>\nand then"〕.',
    "手册写道：“以 </think>\n结束”。",
    "> </think>\n\nis what page 4 quotes.",
    "A </think> in a sentence is a word.",
    "a < b, and </thin> is no tag <",
  ])("leaves one the answer talks about alone: %s", async (reply) => {
    for (const size of [1, 7, 500]) {
      const r = await pass(reply, size);
      expect(r).toMatchObject({ text: reply, thought: "" });
      expect(transcript(r.out).text).toBe(reply);
    }
  });
});

describe("a call written without its wrapper (58.0)", () => {
  const string = { type: "string" };
  const numbers = { type: "array", items: { type: "integer" } };
  const offered = [
    { type: "function", name: "read", inputSchema: { properties: { pages: string, section: string }, required: [] } },
    { type: "function", name: "search", inputSchema: { properties: { query: string }, required: ["query"] } },
    { type: "function", name: "show", inputSchema: { properties: { page: { type: "integer" }, quote: string, marks: { type: "array" } } } },
    {
      type: "function",
      name: "record",
      inputSchema: {
        properties: { op: { type: "string", enum: ["add", "replace"] }, claim: string, evidence: string, pages: numbers, key: string, value: string },
        required: ["op"],
      },
    },
  ];
  async function reply(text: string, size: number, question = "Record this.") {
    const parts: Part[] = [{ type: "text-start", id: "t" }];
    for (let i = 0; i < text.length; i += size) parts.push({ type: "text-delta", id: "t", delta: text.slice(i, i + size) });
    parts.push({ type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} as never });
    const { stream } = await textRecovery.wrapStream!({
      doStream: async () => ({ stream: new ReadableStream<Part>({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) }),
      params: { prompt: [{ role: "user", content: [{ type: "text", text: question }] }], tools: offered },
      model: { provider: "local", modelId: `w${(asked += 1)}` },
    } as never);
    const out: Part[] = [];
    for await (const p of stream as unknown as AsyncIterable<Part>) out.push(p);
    return {
      text: out.flatMap((p) => (p.type === "text-delta" ? [p.delta] : [])).join(""),
      calls: out.flatMap((p) => (p.type === "tool-call" ? [[p.toolName, JSON.parse(p.input)]] : [])),
    };
  }
  const claim = { claim: "The warranty is 36 months", evidence: "thirty-six months", pages: [3] };
  const made = [["record", { op: "add", ...claim }]];
  const json = JSON.stringify(claim, null, 2);

  it.each([1, 6, 900])("is made, %i characters at a time", async (size) => {
    expect(await reply(`record ${json}`, size)).toEqual({ text: "", calls: made });
    expect(await reply(`\`\`\`\nrecord ${json}\n\`\`\``, size)).toEqual({ text: "", calls: made });
    expect(await reply(json, size)).toEqual({ text: "", calls: made });
    expect(await reply(`It is 36 months.\n\nrecord ${json}`, size)).toEqual({ text: "It is 36 months.\n\n", calls: made });
    expect(await reply(`It is 36 months.\n\n\`\`\`json\n${json}\n\`\`\``, size)).toEqual({ text: "It is 36 months.\n\n", calls: made });
    const marks = { marks: [{ page: 2, quote: "within thirty days" }] };
    expect(await reply(`\`\`\`json\n${JSON.stringify(marks)}\n\`\`\``, size)).toEqual({ text: "", calls: [["show", marks]] });
    expect(await reply(`\`\`\`json\n${JSON.stringify({ show: marks }, null, 2)}\n\`\`\``, size)).toEqual({ text: "", calls: [["show", marks]] });
    expect(await reply("Marked below:\n\n```json\n", size)).toEqual({ text: "Marked below:\n\n", calls: [] });
    const cited = `record {"claim": "It is 36 months", "evidence": "〔p3 "thirty-six months"〕", "pages": [3]}`;
    expect((await reply(cited, size)).calls).toEqual([["record", { op: "add", claim: "It is 36 months", evidence: "〔p3 “thirty-six months”〕", pages: [3] }]]);
    expect((await reply(`record ${json}\nrecord ${json}`, size)).calls).toEqual([...made, ...made]);
  });

  it.each([
    'The setting is:\n\n{"key": "timeout", "value": "30"}',
    '{"key": "timeout", "value": "30"}',
    'The request is:\n\n{"query": "payment"}',
    'search {"query": {"match": "payment"}}',
    `The manual's example:\n\n\`\`\`json\n${json}\n\`\`\`\n\nIt names the pages.`,
    `record ${json} is what page 4 shows.`,
    'record {"claim": "cut',
    "read the clause again: it is 36 months.\nshow and record are verbs.",
    '{"show": "the setting", "record": {"claim": "x"}}',
    '{"record": {"title": "Abbey Road", "year": 1969}}',
    "```json\n{\"name\": \"Acme\"}\n```",
  ])("an answer with JSON stays one: %s", async (text) => {
    for (const size of [1, 7, 900]) expect(await reply(text, size)).toEqual({ text, calls: [] });
  });

  it("is not made for a reader who asked for JSON", async () => {
    expect(await reply(json, 7, "Give me the claim as JSON")).toEqual({ text: json, calls: [] });
  });
});
