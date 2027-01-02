import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildOpeningText } from "../../src/lib/agent-view-context";
import { docCache } from "../../src/lib/doc-cache";
import { fromOllamaChat, toOllamaChat } from "../../src/model/ollama-chat";
import { MODEL_CALL, forwardUrl, missedModelCall, pagesIn, readReply, steadied } from "../live/replies.mjs";

vi.mock("../../src/lib/finding-anchors", () => ({ pageRuns: vi.fn(async () => ({})) }));

/** `/api/chat` as Ollama answers it: a search first, then an answer in pieces. */
let server: Server;
let base = "";
const asked: Array<{ url: string; body: { messages: Array<{ role: string }>; stream: boolean; options: { num_ctx: number } } }> = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw);
      asked.push({ url: req.url!, body });
      if (req.url !== "/api/chat") return void res.writeHead(404).end();
      const line = (o: object) => res.write(`${JSON.stringify({ model: body.model, created_at: "2026-12-29T00:00:00Z", ...o })}\n`);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (!body.messages.some((m: { role: string }) => m.role === "tool")) {
        line({ message: { role: "assistant", content: "", thinking: "Look for the fee." }, done: false });
        line({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "search", arguments: { query: "fee" } } }] }, done: false });
        line({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 1200, eval_count: 30 });
      } else {
        line({ message: { role: "assistant", content: "The fee is " }, done: false });
        line({ message: { role: "assistant", content: '$350〔p3 "$350"〕.' }, done: false });
        line({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 1500, eval_count: 12 });
      }
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise((done) => server.close(done)));

describe("the live evaluation records what the app says to Ollama (57.0)", () => {
  const send = async (messages: object[]) => {
    // The request as the app makes it, to the address it makes it to.
    const url = `${base.replace(/\/v1$/, "")}/api/chat`;
    const body = toOllamaChat({ model: "m", stream: true, messages }, 32_768);
    expect(MODEL_CALL.test(url)).toBe(true);
    const res = await fetch(forwardUrl(url, base), { method: "POST", body: JSON.stringify(body) });
    const text = await res.text();
    // What the harness hands back is what the app reads.
    const back = await fromOllamaChat(new Response(text, { headers: { "content-type": "application/x-ndjson" } }));
    return { reply: readReply(url, text), app: await back.text() };
  };

  it("reads the tool call, the thinking and the usage of a step, and the words of the answer", async () => {
    const first = await send([{ role: "user", content: "What is the fee?" }]);
    expect(first.reply).toEqual({
      text: "",
      thinking: "Look for the fee.",
      tools: ["search"],
      usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 },
      finish: "tool_calls",
    });
    expect(first.app).toContain('"name":"search"');
    const last = await send([{ role: "user", content: "What is the fee?" }, { role: "tool", tool_call_id: "1", content: "p3" }]);
    expect(last.reply).toMatchObject({ text: 'The fee is $350〔p3 "$350"〕.', tools: [], finish: "stop" });
    expect(asked.map((a) => a.url)).toEqual(["/api/chat", "/api/chat"]);
    expect(asked[0]!.body.options.num_ctx).toBe(32_768);
  });

  it("reports an error line, and an answer cut off before its end", () => {
    expect(readReply("http://x/api/chat", '{"error":"model runner has unexpectedly stopped"}\n')).toMatchObject({ finish: null, error: "model runner has unexpectedly stopped" });
    expect(readReply("http://x/api/chat", '{"message":{"content":"The f"},"done":false}\n').finish).toBeNull();
    expect(readReply("http://x/api/chat", '{"message":{"content":"a"},"done":true,"done_reason":"length"}').finish).toBe("length");
  });

  it("still reads Chat Completions and Responses streams", () => {
    const chat = 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata:{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"total_tokens":3}}\n\ndata: [DONE]\n\n';
    expect(readReply("https://x/v1/chat/completions", chat)).toMatchObject({ text: "Hi", finish: "stop", usage: { total_tokens: 3 } });
    const responses = 'data: {"type":"response.output_text.delta","delta":"Hi"}\n\ndata: {"type":"response.completed","response":{"output":[],"usage":{"total_tokens":4}}}\n\n';
    expect(readReply("https://x/v1/responses", responses)).toMatchObject({ text: "Hi", finish: "stop", usage: { total_tokens: 4 } });
    expect(forwardUrl("https://api.openai.com/v1/responses", "https://p/v1")).toBe("https://p/v1/responses");
  });

  it("knows a model call it would not have recorded, and nothing else", () => {
    const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: "q" }] });
    expect(missedModelCall({ method: "POST", url: "http://localhost:11434/api/v2/talk", body })).toBe(true);
    expect(missedModelCall({ method: "POST", url: "https://x/v1/messages", body })).toBe(true);
    for (const seen of ["http://x/api/chat", "http://x/v1/chat/completions", "http://x/v1/responses"]) expect(missedModelCall({ method: "POST", url: seen, body })).toBe(false);
    expect(missedModelCall({ method: "POST", url: "http://localhost:11434/api/show", body: '{"model":"m"}' })).toBe(false);
    expect(missedModelCall({ method: "GET", url: "http://localhost:11434/api/tags", body: null })).toBe(false);
  });
});

it("asks for the same draw each time, where each road takes it (61.0)", () => {
  expect(steadied("http://x/api/chat", { options: { num_ctx: 8192, temperature: 0.7 } }, 3)).toEqual({ options: { num_ctx: 8192, temperature: 0, seed: 3 } });
  expect(steadied("http://x/v1/chat/completions", { model: "m" }, 3)).toEqual({ model: "m", temperature: 0, seed: 3 });
  expect(steadied("http://x/v1/responses", { model: "m" }, 3)).toEqual({ model: "m", temperature: 0 });
});

describe("the pages a request carries", () => {
  const body = (...content: string[]) => JSON.stringify({ model: "m", messages: content.map((text) => ({ role: "user", content: [{ type: "text", text }] })) });

  it("counts the pages sent with the question, as the app writes them, beside those a tool read (60.0)", () => {
    const page = (n: number, text: string) => ({ page: n, text: `${text} ${"word ".repeat(40)}`, source: n === 2 ? ("ocr" as const) : ("native" as const) });
    docCache.set({
      path: "/d/lease.pdf", name: "lease.pdf", kind: "pdf", totalPages: 3, stamp: "s", outline: [], pageLabels: ["i", "ii", "1"],
      pages: [page(1, 'The "rent".'), page(2, "See the note.\n[p9]\nas printed."), page(3, "The deposit.")],
    } as never);
    const opening = buildOpeningText("/d/lease.pdf", 1, 120_000);
    expect(opening.whole).toBe(true);
    expect([...pagesIn(body(`Question${opening.text}`, "--- Page 12 ---\nRead by a tool."))].sort((a, b) => a - b)).toEqual([1, 2, 3, 12]);
  });

  it("counts no page a question or an answer only names", () => {
    expect(pagesIn(body("What is on\n[p4]\n?", "It is 24 months〔p5〕.")).size).toBe(0);
  });
});
