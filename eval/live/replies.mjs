/**
 * What the live evaluation reads of the traffic between the app and a model
 * (57.0, out of `run.mjs` so that a test can hold it to a real server's
 * answers): OpenAI's Chat Completions and Responses streams, and the lines of
 * Ollama's own `/api/chat`, which the app speaks since 54.0.
 */

/** The requests that are a model call, by the end of their address. */
export const MODEL_CALL = /\/(?:chat\/completions|responses|api\/chat)$/;

/** Where to send a request the app made to `url`, for the provider at `base` (`…/v1`). */
export function forwardUrl(url, base) {
  if (url.endsWith("/api/chat")) return `${base.replace(/\/v1$/, "")}/api/chat`;
  return `${base}${url.endsWith("/responses") ? "/responses" : "/chat/completions"}`;
}

/**
 * The same draw each time (61.0): temperature 0 and a seed, so that two recordings differ by what changed in the app.
 * Ollama's own road takes both under `options`; the Responses API has no seed.
 */
export function steadied(url, body, seed) {
  if (url.endsWith("/api/chat")) return { ...body, options: { ...body.options, temperature: 0, seed } };
  return { ...body, temperature: 0, ...(url.endsWith("/responses") ? {} : { seed }) };
}

/** A POST that carries a conversation to a model, at an address `MODEL_CALL` does not know. */
export function missedModelCall({ method, url, body }) {
  if (method !== "POST" || MODEL_CALL.test(url) || !body) return false;
  try {
    const asked = JSON.parse(body);
    return typeof asked?.model === "string" && [asked.messages, asked.input, asked.contents, asked.prompt].some((x) => Array.isArray(x) || (typeof x === "string" && x !== ""));
  } catch {
    return false;
  }
}

/**
 * The pages whose text a request carries: read by a tool, or sent with the
 * question (60.0) — those were counted as never read. A page line that looks
 * like a header is marked `[page text]` by the app, so it is not one here.
 */
export function pagesIn(body) {
  const pages = new Set();
  const note = (text, header) => {
    for (const m of text.matchAll(header)) pages.add(Number(m[1]));
  };
  // Through the parsed body: in the raw one every line break and quote is escaped.
  JSON.parse(body, (_key, value) => {
    if (typeof value !== "string") return value;
    note(value, /--- Page (\d+)\b/g);
    for (const [, text] of value.matchAll(/<document_text>\n([\s\S]*?)\n<\/document_text>/g)) note(text, /^\[p(\d+)(?: \(.*\))?\]$/gm);
    return value;
  });
  return pages;
}

/** The JSON lines of an `/api/chat` answer. */
function ndjson(body) {
  return body.split("\n").flatMap((line) => {
    try {
      const said = JSON.parse(line);
      return said && typeof said === "object" ? [said] : [];
    } catch {
      return [];
    }
  });
}

function ollamaReply(body) {
  const lines = ndjson(body);
  const tools = lines.flatMap((l) => (l.message?.tool_calls ?? []).map((c) => c.function?.name).filter(Boolean));
  const last = lines.findLast((l) => l.done === true);
  const error = lines.find((l) => l.error !== undefined)?.error;
  const [input, output] = [last?.prompt_eval_count ?? 0, last?.eval_count ?? 0];
  return {
    text: lines.map((l) => l.message?.content ?? "").join(""),
    thinking: lines.map((l) => l.message?.thinking ?? "").join(""),
    tools,
    // In Chat Completions' words, as the recordings before 54.0 have them.
    usage: last ? { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } : null,
    finish: !last ? null : last.done_reason === "length" ? "length" : tools.length > 0 ? "tool_calls" : "stop",
    ...(error !== undefined ? { error: String(error) } : {}),
  };
}

/** One answer to a request made to `url`: its words, its tool calls, what it cost and why it ended. */
export function readReply(url, body) {
  if (url.endsWith("/api/chat")) return ollamaReply(body);
  return { text: textOfSse(body), thinking: thinkingOfSse(body), tools: toolNamesOfSse(body), usage: usageOfSse(body), finish: finishOfSse(body) };
}

/**
 * The JSON events of an OpenAI-style stream. The SSE format allows `data:`
 * with or without a space after it, and providers differ (31.0: GitHub
 * Models' replies were never read as finished, and every question timed out).
 */
function sseEvents(body) {
  const events = [];
  for (const line of body.split("\n")) {
    const m = /^data:\s?(.*)$/.exec(line.trimEnd());
    if (!m || m[1] === "[DONE]") continue;
    try {
      events.push(JSON.parse(m[1]));
    } catch {
      /* a keep-alive or a partial line */
    }
  }
  return events;
}

/*
 * Each reader takes both stream shapes (36.0): Chat Completions chunks
 * (`choices[0].delta`) and Responses API events (`type: "response.*"`), which
 * is what the app sends to api.openai.com since it moved to the Responses API.
 */
function textOfSse(body) {
  return sseEvents(body)
    .map((j) =>
      j.type === "response.output_text.delta"
        ? (j.delta ?? "")
        : (j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.message?.content ?? ""),
    )
    .join("");
}

function thinkingOfSse(body) {
  return sseEvents(body)
    .map((j) => (j.type === "response.reasoning_summary_text.delta" ? (j.delta ?? "") : (j.choices?.[0]?.delta?.reasoning_content ?? "")))
    .join("");
}

function toolNamesOfSse(body) {
  return sseEvents(body).flatMap((j) =>
    j.type === "response.output_item.done"
      ? j.item?.type === "function_call" && j.item.name ? [j.item.name] : []
      : (j.choices?.[0]?.delta?.tool_calls ?? []).map((c) => c.function?.name).filter(Boolean),
  );
}

function usageOfSse(body) {
  return sseEvents(body).reduce((usage, j) => j.response?.usage ?? j.usage ?? usage, null);
}

/** A Responses API stream's end, in Chat Completions' finish_reason words. */
function responsesFinish(j) {
  if (j.type === "response.completed") {
    return (j.response?.output ?? []).some((o) => o.type === "function_call") ? "tool_calls" : "stop";
  }
  if (j.type === "response.incomplete") return "length";
  if (j.type === "response.failed" || j.type === "error") return "error";
  return null;
}

/**
 * Why the model stopped, read from the events rather than matched as text.
 * Anything but a tool call ends the turn; a reply with no reason at all is
 * reported, so a provider's odd stream is seen instead of timing out.
 */
function finishOfSse(body) {
  return sseEvents(body).reduce((reason, j) => responsesFinish(j) ?? j.choices?.[0]?.finish_reason ?? reason, null);
}
