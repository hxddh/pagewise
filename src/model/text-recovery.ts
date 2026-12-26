import type { LanguageModelV4Middleware, LanguageModelV4StreamPart } from "@ai-sdk/provider";

/**
 * What some local servers leave in the text of a reply (54.0): the model's thinking between `<think>` tags,
 * and a tool call written out as JSON. Both were shown as the answer. Only a reply that opens with the tag,
 * or that is a call of an offered tool and nothing else, is one: an answer about either stays an answer.
 */

type Call = { name: string; input: string };
type Part = LanguageModelV4StreamPart;

const OPEN = "<think>";
const CLOSE = "</think>";
const CALL_KEYS = new Set(["name", "arguments", "parameters", "id", "type", "function"]);
const TAGGED_CALL = /^(?:<tool_call>\s*[\s\S]*?\s*<\/tool_call>\s*)+$/;
/** How a written-out call opens, inside a fence, a tag or an array or bare. */
const CALL_OPENS = /^(?:```(?:json)?\s*)?(?:<tool_call>\s*)?\[?\s*\{\s*"(?:name|type|function|arguments|parameters|id)"/;
/** Room for all that comes before the first key. */
const DECIDED_BY = 48;

function callOf(value: unknown, tools: ReadonlySet<string>): Call | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).some((k) => !CALL_KEYS.has(k))) return null;
  const { name, arguments: args, parameters, function: fn } = value as Record<string, unknown>;
  if (fn && typeof fn === "object") return callOf(fn, tools);
  const given = args ?? parameters;
  const input = typeof given === "string" ? given : JSON.stringify(given);
  if (typeof name !== "string" || !tools.has(name) || !input?.trim().startsWith("{")) return null;
  return { name, input };
}

/** The calls of offered tools `text` is made of, or null when it is anything else. */
export function writtenCalls(text: string, tools: ReadonlySet<string>): Call[] | null {
  const whole = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(whole)?.[1] ?? whole;
  const pieces = TAGGED_CALL.test(fenced)
    ? [...fenced.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)].map((m) => m[1]!)
    : [fenced.replace(/^<tool_call>\s*/, "")];
  const calls: Call[] = [];
  for (const piece of pieces) {
    let value: unknown;
    try {
      value = JSON.parse(piece);
    } catch {
      return null;
    }
    for (const one of Array.isArray(value) ? value : [value]) {
      const call = callOf(one, tools);
      if (!call) return null;
      calls.push(call);
    }
  }
  return calls.length > 0 ? calls : null;
}

let ids = 0;

export const textRecovery: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  wrapStream: async ({ doStream, params }) => {
    const result = await doStream();
    const tools = new Set((params.tools ?? []).flatMap((t) => (t.type === "function" ? [t.name] : [])));
    /** Where the reply is: not yet told, thinking between tags, or an answer. */
    let mode: "opening" | "thinking" | "answer" = "opening";
    let text = "";
    let textId = "";
    let thought = false;
    let recovered = 0;
    const thoughtId = `think-${(ids += 1)}`;

    const stream = result.stream.pipeThrough(
      new TransformStream<Part, Part>({
        transform(part, controller) {
          const answer = () => {
            mode = "answer";
            if (thought) text = text.trimStart();
            controller.enqueue({ type: "text-start", id: textId });
            if (text) controller.enqueue({ type: "text-delta", id: textId, delta: text });
            text = "";
          };
          const think = (end: boolean) => {
            const at = text.indexOf(CLOSE);
            // The end of what is here may be the start of the closing tag.
            const upTo = at >= 0 ? at : end ? text.length : Math.max(0, text.length - CLOSE.length);
            if (upTo > 0) controller.enqueue({ type: "reasoning-delta", id: thoughtId, delta: text.slice(0, upTo) });
            text = text.slice(at >= 0 ? at + CLOSE.length : upTo);
            if (at < 0 && !end) return;
            controller.enqueue({ type: "reasoning-end", id: thoughtId });
            mode = "opening";
            thought = true;
          };
          const settle = () => {
            if (mode === "thinking") think(false);
            if (mode !== "opening") return;
            const opens = text.trimStart();
            if (opens.startsWith(OPEN)) {
              mode = "thinking";
              text = opens.slice(OPEN.length);
              controller.enqueue({ type: "reasoning-start", id: thoughtId });
              return settle();
            }
            if (OPEN.startsWith(opens)) return;
            if (tools.size > 0 && /^[`<[{]/.test(opens) && (CALL_OPENS.test(opens) || opens.length < DECIDED_BY)) return;
            answer();
          };
          const finish = () => {
            if (mode === "thinking") think(true);
            if (mode !== "opening") return;
            const calls = tools.size > 0 ? writtenCalls(text, tools) : null;
            if (!calls) {
              if (text.trim()) answer();
              return;
            }
            text = "";
            for (const { name, input } of calls) {
              recovered += 1;
              controller.enqueue({ type: "tool-call", toolCallId: `written-${ids}-${recovered}`, toolName: name, input });
            }
          };

          if (part.type === "text-start") {
            if (mode === "answer") return controller.enqueue(part);
            textId = part.id;
            return;
          }
          if (part.type === "text-delta") {
            if (mode === "answer") return controller.enqueue(part);
            textId ||= part.id;
            text += part.delta;
            return settle();
          }
          if (part.type === "text-end") {
            if (mode !== "answer") finish();
            if (mode === "answer") controller.enqueue(part);
            mode = "opening";
            text = "";
            return;
          }
          if (part.type === "finish" && recovered > 0) {
            return controller.enqueue({ ...part, finishReason: { ...part.finishReason, unified: "tool-calls" } });
          }
          controller.enqueue(part);
        },
      }),
    );
    return { ...result, stream };
  },
};
