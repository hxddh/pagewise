/**
 * A tool call a small model wrote as text without the wrapper of one (58.0): `record {"claim": …}`, in a fence or at
 * the end of an answer, or the arguments alone. "Record this" then did nothing: the reader saw JSON, or nothing.
 * Only what fits a tool that was offered is a call. An answer that shows JSON stays an answer.
 */

type Json = Record<string, unknown>;
export interface OfferedTool {
  name: string;
  properties: Record<string, Json>;
  required: readonly string[];
}
export interface WrittenCall {
  name: string;
  input: string;
}

const FENCE = /^```(?:json)?[ \t]*\n?/;
const FENCE_LINE = "```json\n";
/** Arguments without a name are taken for a call only with what no other JSON would have. */
const PLAINLY: Partial<Record<string, (args: Json) => boolean>> = {
  record: (a) => typeof a.claim === "string" && (Array.isArray(a.pages) || typeof a.evidence === "string"),
  show: (a) => Array.isArray(a.marks) && a.marks.length > 0 && a.marks.every((m) => m && typeof m === "object" && "quote" in m && "page" in m),
};

export function offeredTools(tools: ReadonlyArray<{ type: string; name?: string; inputSchema?: unknown }> | undefined): OfferedTool[] {
  return (tools ?? []).flatMap((t) => {
    if (t.type !== "function" || !t.name) return [];
    const schema = (t.inputSchema ?? {}) as { properties?: Record<string, Json>; required?: string[] };
    return [{ name: t.name, properties: schema.properties ?? {}, required: schema.required ?? [] }];
  });
}

function hasType(value: unknown, type: unknown): boolean {
  if (type === "array") return Array.isArray(value);
  if (type === "object") return !!value && typeof value === "object" && !Array.isArray(value);
  if (type === "integer" || type === "number") return typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value));
  return typeof type !== "string" || typeof value === type;
}

/** The arguments as `tool` takes them, or null. A choice left out is its first, plain one (`record`'s op: add). */
function argumentsFor(args: Json, tool: OfferedTool): Json | null {
  const keys = Object.keys(args);
  if (keys.length === 0 || keys.some((k) => !tool.properties[k] || !hasType(args[k], tool.properties[k]!.type))) return null;
  const given = { ...args };
  for (const key of tool.required) {
    if (key in given) continue;
    const choices = tool.properties[key]?.enum;
    if (!Array.isArray(choices)) return null;
    given[key] = choices[0];
  }
  return given;
}

/** Where the JSON object that opens at `from` closes, or -1 while it is open. */
function objectEnd(text: string, from: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth += 1;
    else if (c === "}" && (depth -= 1) === 0) return i + 1;
  }
  return -1;
}

/** The tool named at the start of `text`, with where its arguments begin; `name` is empty for bare arguments. */
function opening(text: string, tools: readonly OfferedTool[]): { name: string; at: number } | null {
  if (text.startsWith("{")) return { name: "", at: 0 };
  for (const { name } of tools) {
    const at = text.startsWith(name) ? /^[ \t]*:?\s*(?=\{)/.exec(text.slice(name.length)) : null;
    if (at) return { name, at: name.length + at[0].length };
  }
  return null;
}

/** A citation copied into an argument brings its quotes along unescaped (`"evidence": "〔p3 "…"〕"`): they are made the page's own kind. */
const unquoted = (json: string) => json.replace(/〔([^〕"\\]*)"([^〕"\\]*)"\s*〕/g, "〔$1“$2”〕");

/** The calls `text` is made of and nothing else, or null. `alone`: it is the whole reply, not the end of an answer. */
export function writtenArguments(text: string, tools: readonly OfferedTool[], alone: boolean): WrittenCall[] | null {
  let rest = text.trim();
  const fence = FENCE.exec(rest);
  if (fence) {
    if (!rest.endsWith("```") || rest.length < fence[0].length + 3) return null;
    rest = rest.slice(fence[0].length, -3).trim();
  }
  const calls: WrittenCall[] = [];
  while (rest) {
    const open = opening(rest, tools);
    const end = open ? objectEnd(rest, open.at) : -1;
    if (!open || end < 0) return null;
    let args: Json;
    let { name } = open;
    try {
      args = JSON.parse(unquoted(rest.slice(open.at, end))) as Json;
    } catch {
      return null;
    }
    // `{"show": {…}}`: the tool's name as the one key.
    const [only, ...more] = Object.keys(args);
    if (!name && only && more.length === 0 && hasType(args[only], "object") && tools.some((t) => t.name === only)) {
      [name, args] = [only, args[only] as Json];
    }
    const fits = tools.flatMap((tool) => {
      if (name && name !== tool.name) return [];
      const input = argumentsFor(args, tool);
      return input ? [{ name: tool.name, input: JSON.stringify(input) }] : [];
    });
    if (fits.length !== 1) return null;
    const plainly = PLAINLY[fits[0]!.name];
    if (!name && !(plainly ? plainly(args) : alone)) return null;
    calls.push(fits[0]!);
    rest = rest.slice(end).trim();
  }
  return calls.length > 0 ? calls : null;
}

/** Whether `text` may still turn out to be such a call once more of it has come. */
export function mayBeCall(text: string, tools: readonly OfferedTool[]): boolean {
  if (!text) return false;
  const known = tools.filter((t) => Object.keys(t.properties).length > 0);
  if (known.length === 0) return false;
  if (FENCE_LINE.startsWith(text)) return true;
  const fence = FENCE.exec(text);
  const body = (fence ? text.slice(fence[0].length) : text).trimStart();
  if (!body) return true;
  const open = opening(body, known);
  if (!open) return known.some(({ name }) => name.startsWith(body) || (body.startsWith(name) && /^[ \t]*:?\s{0,3}$/.test(body.slice(name.length))));
  const key = /^\{\s*(?:"([^"]*)("?))?/.exec(body.slice(open.at))!;
  if (key[2] && !(!open.name && known.some((t) => t.name === key[1])) && !known.some((t) => (!open.name || t.name === open.name) && t.properties[key[1]!])) return false;
  const end = objectEnd(body, open.at);
  if (end < 0) return true;
  // Another call may follow; anything else makes it part of an answer.
  const after = body.slice(end).trimStart();
  return !after || "```".startsWith(after) || mayBeCall(after, tools);
}

/** Where, at or after `from`, a line opens what may be a call; -1 when none does. */
export function callOpensAt(text: string, from: number, tools: readonly OfferedTool[]): number {
  for (let at = from; at >= 0 && at < text.length; at = text.indexOf("\n", at) + 1 || -1) {
    const starts = at === 0 || text[at - 1] === "\n";
    if (starts && /\S/.test(text[at]!) && mayBeCall(text.slice(at), tools)) return at;
  }
  return -1;
}
