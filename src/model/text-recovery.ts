import type { LanguageModelV4Middleware, LanguageModelV4Prompt, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { THOUGHT_ALOUD } from "../lib/stray-thinking";
import { callOpensAt, mayBeCall, offeredTools, writtenArguments, type WrittenCall } from "./written-args";

/**
 * What some local servers leave in the text of a reply (54.0): the model's thinking between `<think>` tags,
 * and a tool call written out as JSON. Both were shown as the answer. Only a reply that opens with the tag, or
 * ends its thinking with one that was never opened (57.0), or that is a call of an offered tool and nothing else, is one: an answer about either stays an answer.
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

/**
 * Where a `</think>` with no opening tag ends the thinking before it (57.0), at or after `from`: `at`, -1 when there
 * is none, or `undefined` when what follows has to be seen first. It stands at a line's edge, as the servers write
 * it; one in code or in a quotation is what the answer talks about.
 */
export function strayClose(text: string, from: number, ended: boolean): number | undefined {
  for (let at = text.indexOf(CLOSE, from); at >= 0; at = text.indexOf(CLOSE, at + 1)) {
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    const [line, next] = [text.slice(lineStart, at), text[at + CLOSE.length]];
    const quoted =
      (text.slice(0, at).match(/^\s*(?:```|~~~)/gm)?.length ?? 0) % 2 === 1 ||
      (line.match(/`/g)?.length ?? 0) % 2 === 1 ||
      (line.match(/"/g)?.length ?? 0) % 2 === 1 ||
      /^\s*>/.test(line) ||
      /[“「『〔][^”」』〕]*$/.test(line);
    if (quoted) continue;
    if (!line.trim() || next === "\n" || next === "\r") return at;
    if (next === undefined) return ended ? at : undefined;
  }
  return -1;
}

/** Models whose last reply had such a tag: the next one is read as thinking until it comes, instead of shown. */
const thinksAloud = new Set<string>();

let ids = 0;

function lastAsked(prompt: LanguageModelV4Prompt): string {
  const last = [...prompt].reverse().find((m) => m.role === "user");
  // The question alone: what the app says after it names files and pages.
  const first = last?.role === "user" ? last.content.find((p) => p.type === "text") : undefined;
  return first?.type === "text" ? first.text : "";
}

export const textRecovery: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  wrapStream: async ({ doStream, params, model }) => {
    const who = `${model?.provider}/${model?.modelId}`;
    const result = await doStream();
    const tools = new Set((params.tools ?? []).flatMap((t) => (t.type === "function" ? [t.name] : [])));
    // A reader who asks for JSON gets it.
    const offered = /json/i.test(lastAsked(params.prompt)) ? [] : offeredTools(params.tools);
    /** Calls written after an answer, made once its text has ended (58.0). */
    let after: WrittenCall[] = [];
    /** Where the reply is: not yet told, thinking between tags, or an answer. */
    let mode: "opening" | "thinking" | "answer" = "opening";
    let text = "";
    let textId = "";
    /** The answer as far as it was sent, and what is held of it because it may be the start of a stray tag. */
    let said = "";
    let held = "";
    let presumed = thinksAloud.has(who);
    let thought = false;
    let recovered = 0;
    let aloud = "";
    const thoughtId = `think-${(ids += 1)}`;

    const stream = result.stream.pipeThrough(
      new TransformStream<Part, Part>({
        transform(part, controller) {
          const answer = () => {
            mode = "answer";
            if (thought) text = text.trimStart();
            controller.enqueue({ type: "text-start", id: textId });
            [said, held] = ["", ""];
            const all = text;
            text = "";
            say(all, false);
          };
          /** Sends more of the answer; at a stray tag, what was sent is marked as thinking and the reply opens again. */
          const say = (more: string, end: boolean) => {
            const all = said + held + more;
            // A tag that quotes ruled out stays ruled out: only what is new is looked at.
            const at = thought ? -1 : strayClose(all, said.length, end);
            const partial = /<(?:\/(?:t(?:h(?:i(?:nk?)?)?)?)?)?$/.exec(all)?.index ?? all.length;
            let upTo = at === undefined ? all.indexOf(CLOSE, said.length) : at >= 0 ? at : end || thought ? all.length : Math.max(said.length, partial);
            if (at === undefined || at < 0) {
              const opens = callOpensAt(all, said.length, offered);
              const calls = opens >= 0 && end ? writtenArguments(all.slice(opens), offered, false) : null;
              if (opens >= 0 && (calls || !end)) upTo = Math.min(upTo, opens);
              if (calls) after = calls;
              // A server that took the call out of its fence leaves the fence: an empty box under the answer.
              if (end && !calls) upTo = Math.min(upTo, Math.max(said.length, /```json\s*$/.exec(all)?.index ?? all.length));
            }
            if (upTo > said.length) controller.enqueue({ type: "text-delta", id: textId, delta: all.slice(said.length, upTo) });
            [said, held] = [all.slice(0, upTo), all.slice(upTo)];
            if (at === undefined || at < 0) return;
            controller.enqueue({ type: "text-end", id: textId, providerMetadata: THOUGHT_ALOUD });
            thinksAloud.add(who);
            textId = `${textId}-answer`;
            text = held.slice(CLOSE.length);
            [said, held, thought, mode] = ["", "", true, "opening"];
            if (end) finish();
            else settle();
          };
          const think = (end: boolean) => {
            const at = text.indexOf(CLOSE);
            if (at < 0 && end && presumed) {
              // This one was an answer from its first word: nothing of it may be lost.
              controller.enqueue({ type: "reasoning-end", id: thoughtId });
              thinksAloud.delete(who);
              text = aloud + text;
              [mode, presumed] = ["opening", false];
              return;
            }
            // The end of what is here may be the start of the closing tag.
            const upTo = at >= 0 ? at : end ? text.length : Math.max(0, text.length - CLOSE.length);
            if (presumed) aloud += text.slice(0, upTo);
            if (upTo > 0) controller.enqueue({ type: "reasoning-delta", id: thoughtId, delta: text.slice(0, upTo) });
            text = text.slice(at >= 0 ? at + CLOSE.length : upTo);
            if (at < 0 && !end) return;
            controller.enqueue({ type: "reasoning-end", id: thoughtId });
            mode = "opening";
            [thought, presumed] = [true, false];
          };
          const settle = () => {
            if (mode === "thinking") think(false);
            if (mode !== "opening") return;
            const opens = text.trimStart();
            // The thinking was empty, or the server kept all but its end.
            if (!thought && opens.startsWith(CLOSE)) {
              text = opens.slice(CLOSE.length);
              [thought, presumed] = [true, false];
              return settle();
            }
            if (opens.startsWith(OPEN)) {
              mode = "thinking";
              presumed = false;
              text = opens.slice(OPEN.length);
              controller.enqueue({ type: "reasoning-start", id: thoughtId });
              return settle();
            }
            if (OPEN.startsWith(opens) || CLOSE.startsWith(opens)) return;
            if (presumed && !thought) {
              mode = "thinking";
              controller.enqueue({ type: "reasoning-start", id: thoughtId });
              return settle();
            }
            if (tools.size > 0 && /^[`<[{]/.test(opens) && (CALL_OPENS.test(opens) || opens.length < DECIDED_BY)) return;
            if (mayBeCall(opens, offered)) return;
            answer();
          };
          const finish = () => {
            if (mode === "thinking") think(true);
            if (mode !== "opening") return;
            const calls = tools.size > 0 ? writtenCalls(text, tools) ?? writtenArguments(text, offered, true) : null;
            if (!calls) {
              if (text.trim()) answer();
              return;
            }
            text = "";
            make(calls);
          };
          const make = (calls: readonly Call[]) => {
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
            if (mode === "answer") return say(part.delta, false);
            textId ||= part.id;
            text += part.delta;
            return settle();
          }
          if (part.type === "text-end") {
            if (mode !== "answer") finish();
            if (mode === "answer") say("", true);
            if (mode === "answer") controller.enqueue({ ...part, id: textId });
            make(after);
            after = [];
            mode = "opening";
            [text, said, held] = ["", "", ""];
            return;
          }
          // The server keeps its thinking apart after all.
          if (part.type === "reasoning-start") presumed = false;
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
