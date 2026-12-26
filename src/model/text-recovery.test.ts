import { expect, it } from "vitest";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { textRecovery, writtenCalls } from "./text-recovery";

const tools = new Set(["read", "search"]);
type Part = LanguageModelV4StreamPart;

/** What `reply`, streamed `size` characters at a time, comes out as. */
async function pass(reply: string, size = 3, names = [...tools]) {
  const parts: Part[] = [{ type: "text-start", id: "t" }];
  for (let i = 0; i < reply.length; i += size) parts.push({ type: "text-delta", id: "t", delta: reply.slice(i, i + size) });
  parts.push({ type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} as never });
  const { stream } = await textRecovery.wrapStream!({
    doStream: async () => ({ stream: new ReadableStream<Part>({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) }),
    params: { prompt: [], tools: names.map((name) => ({ type: "function", name, inputSchema: {} })) },
  } as never);
  const out: Part[] = [];
  for await (const p of stream as unknown as AsyncIterable<Part>) out.push(p);
  const join = (type: string) => out.flatMap((p) => (p.type === type && "delta" in p ? [p.delta] : [])).join("");
  return {
    text: join("text-delta"),
    thought: join("reasoning-delta"),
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
