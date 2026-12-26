/**
 * Ollama's own chat API behind the OpenAI-shaped one the SDK speaks (54.0).
 *
 * Ollama's `/v1` takes no window: it ignored `options.num_ctx` and ran a model at its default 4,096
 * tokens, where the instructions alone nearly fill it. `/api/chat` runs the window it is asked for. The
 * request and its answer are translated here, below the SDK, so nothing above knows.
 */

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

function parsed(text: unknown): unknown {
  if (typeof text !== "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Text and base64 images of an OpenAI message's content. */
function contentOf(content: unknown): { content: string; images?: string[] } {
  if (typeof content === "string") return { content };
  const texts: string[] = [];
  const images: string[] = [];
  for (const part of Array.isArray(content) ? (content as Json[]) : []) {
    if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
    else if (part?.type === "image_url") {
      const url = String(asObject(part.image_url).url ?? "");
      images.push(url.replace(/^data:[^,]*,/, ""));
    }
  }
  return { content: texts.join("\n"), ...(images.length > 0 ? { images } : {}) };
}

/** The `/api/chat` body for a Chat Completions body, run in a window of `numCtx` tokens. */
export function toOllamaChat(body: Json, numCtx: number): Json {
  const toolNames = new Map<string, string>();
  const messages = (Array.isArray(body.messages) ? (body.messages as Json[]) : []).map((m) => {
    const said = contentOf(m.content);
    if (m.role === "tool") {
      const name = toolNames.get(String(m.tool_call_id));
      return { role: "tool", ...said, ...(name ? { tool_name: name } : {}) };
    }
    if (m.role !== "assistant") return { role: m.role, ...said };
    const calls = (Array.isArray(m.tool_calls) ? (m.tool_calls as Json[]) : []).map((call) => {
      const fn = asObject(call.function);
      toolNames.set(String(call.id), String(fn.name));
      return { function: { name: fn.name, arguments: asObject(parsed(fn.arguments)) } };
    });
    return {
      role: "assistant",
      ...said,
      ...(typeof m.reasoning_content === "string" && m.reasoning_content ? { thinking: m.reasoning_content } : {}),
      ...(calls.length > 0 ? { tool_calls: calls } : {}),
    };
  });
  const options: Json = { ...asObject(body.options), num_ctx: numCtx };
  if (typeof body.max_tokens === "number") options.num_predict = body.max_tokens;
  for (const key of ["temperature", "top_p", "seed", "stop"]) if (body[key] !== undefined) options[key] = body[key];
  const effort = body.reasoning_effort;
  const format = asObject(body.response_format);
  return {
    model: body.model,
    messages,
    stream: body.stream === true,
    ...(Array.isArray(body.tools) && body.tools.length > 0 ? { tools: body.tools } : {}),
    // The levels `/v1` takes, as it hands them on: "none" is no thinking.
    ...(typeof effort === "string" ? { think: effort === "none" ? false : effort } : {}),
    ...(format.type === "json_schema"
      ? { format: asObject(format.json_schema).schema }
      : format.type === "json_object"
        ? { format: "json" }
        : {}),
    options,
  };
}

let ids = 0;

/** One reply line as the message or delta, finish reason and usage of a Chat Completions reply. */
function translateReply(line: Json, seen: { calls: number }): { said: Json; finish: string | null; usage?: Json } {
  const message = asObject(line.message);
  const calls = (Array.isArray(message.tool_calls) ? (message.tool_calls as Json[]) : []).map((call) => {
    const fn = asObject(call.function);
    return {
      index: seen.calls++,
      id: `call_${Date.now().toString(36)}_${(ids += 1).toString(36)}`,
      type: "function",
      function: { name: fn.name, arguments: JSON.stringify(fn.arguments ?? {}) },
    };
  });
  const said: Json = {
    role: "assistant",
    content: typeof message.content === "string" ? message.content : "",
    ...(message.thinking ? { reasoning_content: message.thinking } : {}),
    ...(calls.length > 0 ? { tool_calls: calls } : {}),
  };
  if (line.done !== true) return { said, finish: null };
  const [input, output] = [Number(line.prompt_eval_count ?? 0), Number(line.eval_count ?? 0)];
  return {
    said,
    finish: line.done_reason === "length" ? "length" : seen.calls > 0 ? "tool_calls" : "stop",
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
  };
}

const head = (line: Json, object: string) => ({
  id: `ollama-${line.created_at ?? ""}`,
  object,
  created: Math.floor(Date.now() / 1000),
  model: line.model,
});

/** The `data:` frame for one line of `/api/chat`'s stream; null for a line that says nothing. */
export function ollamaLineToFrame(line: string, seen: { calls: number }): string | null {
  const reply = parsed(line.trim());
  if (!reply || typeof reply !== "object") return null;
  const said = reply as Json;
  if (said.error !== undefined) return `data: ${JSON.stringify({ error: { message: String(said.error) } })}\n\n`;
  const { said: delta, finish, usage } = translateReply(said, seen);
  return `data: ${JSON.stringify({
    ...head(said, "chat.completion.chunk"),
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

function streamAsFrames(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const seen = { calls: 0 };
  let rest = "";
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          const frame = ollamaLineToFrame(line, seen);
          if (frame) controller.enqueue(encoder.encode(frame));
        }
      },
      flush(controller) {
        const frame = ollamaLineToFrame(rest + decoder.decode(), seen);
        if (frame) controller.enqueue(encoder.encode(frame));
      },
    }),
  );
}

/** `/api/chat`'s answer as Chat Completions gives one: a stream of frames, a whole reply, or an error. */
export async function fromOllamaChat(res: Response): Promise<Response> {
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: res.status, statusText: res.statusText, headers: { "content-type": "application/json" } });
  if (!res.ok) {
    const text = await res.text();
    const error = asObject(parsed(text)).error;
    return json({ error: { message: typeof error === "string" ? error : text || res.statusText } });
  }
  if ((res.headers.get("content-type") ?? "").includes("ndjson") && res.body) {
    return new Response(streamAsFrames(res.body), { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  const reply = asObject(parsed(await res.text()));
  const { said, finish, usage } = translateReply({ ...reply, done: true }, { calls: 0 });
  return json({ ...head(reply, "chat.completion"), choices: [{ index: 0, message: said, finish_reason: finish }], usage });
}
