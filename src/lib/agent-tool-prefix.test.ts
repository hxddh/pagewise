import { asSchema, fingerprintTools } from "ai";
import { describe, expect, it } from "vitest";
import { SYSTEM_INSTRUCTIONS } from "./agent";
import { createDocumentTools } from "./agent-tools";
import { newReadBudget } from "./agent-tools/reading";

/**
 * The tool block is the expensive half of the cached prefix, and it is silent.
 *
 * Every request puts the tool definitions ahead of the messages, so their bytes
 * are the first thing a provider caches and the first thing that invalidates
 * when they change. The prefix was measured at ~1,269 tokens, 736 of them these
 * six descriptions and schemas. Editing one word of a description is a normal,
 * harmless-looking change that costs a full re-read of the prefix on the next
 * question from every reader with a warm cache — and nothing anywhere says so.
 *
 * 7.1 already learned the same lesson from the other direction: dropping
 * `document_outline` from activeTools mid-run saved ~150 tokens a step and lost
 * the entire prefix for the rest of the run. That was caught by measurement
 * after the fact. This catches it before the commit.
 *
 * `fingerprintTools` digests exactly the server-controlled fields that go into
 * the request — description, resolved input schema, title — so a digest change
 * means the cached prefix changed, and an unchanged digest means it did not.
 * Refactoring a tool's implementation does not move these; editing its prose
 * does, which is the point.
 *
 * When one of these fails: if the change was deliberate, update the digest in
 * the same commit and say in the message what moved and why it was worth a
 * cache miss. If it was not, you have found an accidental cost.
 */

/**
 * The digest of each tool's prompt-visible definition.
 *
 * Written out here rather than kept in a snapshot file on purpose. The last two
 * releases were broken on Windows by a check that read a file — one on CRLF,
 * one on a path separator — and a literal in the test source has no encoding,
 * no line endings and no path to get wrong.
 */
const PROMPT_PREFIX_DIGESTS: Record<string, string> = {
  // 52.0: `show` takes `marks`, a list with notes; paid for by leaving "not empty" out of every schema.
  // 54.0: `show` takes `unmark`; paid for in its own description.
  // v33: six orthogonal tools in place of eight. One reader for every span
  // (pages, a printed label or a section, with a `next` cursor), search with
  // per-hit sources, the outline unchanged, `look` (the image itself to a model
  // that sees), `show` (turns the reader's view) and one writer, `record`.
  // System prompt 1,965 B + tools 4,369 B = 6,334 B, inside the 9,000 B gate.
  read: "ETlxSX6mU1wUaEHmL96Ypok99nJ8NlifVyQmfZ8T7x4",
  // v44: `in: ["record"]` with no query lists the whole record (`offset` pages
  // it); `record` takes op `withdraw` to strike out the assistant's own entry.
  // Paid for by shorter param prose in both.
  // 58.0: `in: ["conversation"]`, paid for by a shorter "Default: everywhere".
  search: "JnZcWSagRZtZj10oTsSQR6n6b3LXhkYjy6IuhyIadus",
  // 46.0: the seventh tool, `export`, paid for inside the 9,000 B gate by
  // shorter prose: outline's param descriptions (the tool description no
  // longer repeats them), look's crop box said once, and a shorter scan-limit
  // line in the system prompt. A one-time cache miss for every reader, as any
  // change to the tool set is.
  outline: "TY9lqLEkRQrVbpnwetfRWbrg6QfQKeeoYON15BdpSc8",
  look: "yJaGBhjzI16QKWKadFVya8B1KJ7Dw-p1CDPQgEDsEu8",
  show: "mJR2sIs-9HbjCfN-xWb9VK2gfm5vj2bD4L9n3PZ71pA",
  record: "vMn710BHzNhrT9cD5QKpq7_5Oo71ktcMpAyh_-dUeEw",
  export: "ut0aHi90GP6KxB4ybATpzEmVCDUx-iX7TYY0XLsz3Hc",
};

/**
 * The fixed prefix as the provider reads it, in UTF-8 bytes: the system
 * message text plus each tool's `{type: "function", function: {name,
 * description, parameters}}` entry, exactly as the OpenAI chat model converts
 * them (`@ai-sdk/openai`'s `prepareChatTools`).
 *
 * Built here rather than by calling the provider: the point is to measure what
 * leaves the app, and a helper that shares the conversion code would not notice
 * the conversion changing. `asSchema(...).jsonSchema` is the same conversion the
 * SDK's `prepareTools` uses, so the schema bytes match the wire.
 */
async function promptPrefixBytes(): Promise<{ total: number; system: number; tools: number }> {
  const tools = createDocumentTools(newReadBudget());
  const wire = await Promise.all(
    Object.entries(tools).map(async ([name, entry]) => {
      const tool = entry as { description?: string; inputSchema?: unknown };
      return {
        type: "function",
        function: {
          name,
          description: tool.description,
          parameters: await asSchema(tool.inputSchema as never).jsonSchema,
        },
      };
    }),
  );
  const encoder = new TextEncoder();
  const system = encoder.encode(SYSTEM_INSTRUCTIONS).length;
  const toolBytes = encoder.encode(JSON.stringify(wire)).length;
  return { total: system + toolBytes, system, tools: toolBytes };
}

describe("prompt cache prefix", () => {
  it("has not changed the tool definitions the provider caches", async () => {
    const tools = createDocumentTools(newReadBudget());
    const digests = await fingerprintTools(tools as never);

    expect(
      digests,
      "A tool's description, title or input schema changed. That is the cached " +
        "prefix, so every reader with a warm cache pays for it again on their " +
        "next question. If it was deliberate, update the digests here in the " +
        "same commit. (An `ai` upgrade can also move these — check the diff is " +
        "the whole tool set before assuming that is what happened.)",
    ).toEqual(PROMPT_PREFIX_DIGESTS);
  });

  // There was a second test here asserting the tool names matched the map's
  // keys, on the theory that a seventh tool could otherwise arrive unnoticed.
  // Removing a key to simulate that failed both tests, not one: `toEqual` on
  // the whole record already compares key sets, so the extra test guarded
  // nothing and only looked like coverage.

  /**
   * The prefix is paid on every step of every run — a twenty-step run re-sends
   * it twenty times — and it was 11,132 bytes (about 2,650–3,180 tokens) when
   * this budget was set. 18.0 trimmed it to fit 9,000; this is the line that
   * keeps it there. When this fails, trim the prose (a rule reworded is worth
   * more than a rule dropped) rather than raising the number.
   */
  it("keeps the fixed prefix inside its byte budget", async () => {
    const { total, system, tools } = await promptPrefixBytes();
    expect(
      total,
      `The fixed prefix is ${total} bytes: system prompt ${system}B + six ` +
        `tool definitions ${tools}B. The budget is 9,000B — it is re-sent on ` +
        `every step of every run. Trim the prose (keep every rule's meaning) ` +
        `rather than raising this number.`,
    ).toBeLessThanOrEqual(9_000);
  });
});
