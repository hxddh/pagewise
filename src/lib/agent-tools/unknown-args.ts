import { asSchema, jsonSchema, type ToolSet } from "ai";

/**
 * Arguments a tool does not take, said back to the model (56.0).
 *
 * Zod drops a key it does not know, so `read({ page: 2 })` reached the tool as `read({})` and came back
 * "Say what to read", and `search({ query, page: 4 })` searched the whole document with no word that the page
 * was ignored. The call still runs, and its result or its error ends with what was left out. In the result,
 * not in the definitions: those are at their byte limit.
 */

/** What a model means by a name the tool has under another. */
const ALIASES: Record<string, Record<string, string>> = { read: { page: "pages" } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every argument a JSON Schema names, across its alternatives. */
function namesIn(schema: unknown): string[] {
  if (!isObj(schema)) return [];
  const own = isObj(schema.properties) ? Object.keys(schema.properties) : [];
  return [...own, ...[schema.anyOf, schema.oneOf, schema.allOf].flatMap((list) => (Array.isArray(list) ? list.flatMap(namesIn) : []))];
}

/** The note a result carries, and the model reads. */
const NOTE = "ignoredArguments";

function withNote(output: unknown, note: string | undefined): unknown {
  return note && isObj(output) ? { ...output, [NOTE]: note } : output;
}

async function* notedStream(stream: AsyncIterable<unknown>, note: string) {
  for await (const output of stream) yield withNote(output, note);
}

const isStream = (v: unknown): v is AsyncIterable<unknown> => typeof v === "object" && v !== null && Symbol.asyncIterator in v;

type Execute = (input: unknown, options: unknown) => unknown;
type ToModelOutput = (o: { output: unknown }) => unknown;

export function tellUnknownArguments<T extends ToolSet>(tools: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(tools)) {
    const tool = entry as { inputSchema: unknown; execute?: Execute; toModelOutput?: ToModelOutput };
    const original = asSchema(tool.inputSchema as never);
    /** By the validated input, which is the object `execute` is given. */
    const notes = new WeakMap<object, string>();
    const { execute, toModelOutput } = tool;
    out[name] = {
      ...(entry as object),
      inputSchema: jsonSchema(async () => await original.jsonSchema, {
        validate: async (value) => {
          const known = new Set(namesIn(await original.jsonSchema));
          let given = value;
          if (isObj(value)) {
            for (const [from, to] of Object.entries(ALIASES[name] ?? {})) {
              if (value[from] === undefined || value[to] !== undefined || known.has(from)) continue;
              const { [from]: meant, ...rest } = value;
              given = { ...rest, [to]: meant };
            }
          }
          const result = (await original.validate?.(given)) ?? { success: true as const, value: given };
          const unknown = isObj(given) && known.size > 0 ? Object.keys(given).filter((k) => !known.has(k)) : [];
          if (result.success && isObj(result.value) && unknown.length > 0) {
            const said = unknown.slice(0, 5).map((k) => k.slice(0, 40)).join(", ");
            notes.set(result.value, `${said} (${name} takes ${[...known].join(", ")})`);
          }
          return result;
        },
      }),
      ...(execute
        ? {
            execute: (input: unknown, options: unknown) => {
              const note = isObj(input) ? notes.get(input) : undefined;
              const result = execute(input, options);
              if (!note) return result;
              if (isStream(result)) return notedStream(result, note);
              return Promise.resolve(result).then(
                (output) => withNote(output, note),
                (error: unknown) => {
                  throw error instanceof Error ? new Error(`${error.message} Ignored: ${note}.`, { cause: error }) : error;
                },
              );
            },
          }
        : {}),
      ...(toModelOutput
        ? {
            // `read` and `search` go as text written from the fields they know: the note is added to it.
            toModelOutput: (o: { output: unknown }) => {
              const said = toModelOutput(o);
              const note = isObj(o.output) ? o.output[NOTE] : undefined;
              return typeof note === "string" && isObj(said) && said.type === "text" ? { ...said, value: `${String(said.value)}\nIgnored: ${note}` } : said;
            },
          }
        : {}),
    };
  }
  return out as T;
}
