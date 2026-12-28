import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { FIXED_PROMPT_TOKENS, outputRoom, runKeepRecentTokens, runTokenBudget } from "../model/context";
import { keepTokensFor } from "./agent";
import { readToModelOutput } from "./agent-tools/model-output";
import { compactRunMessages, estimateMessagesTokens, estimateOtherTokens, hasMeasuredScale, measuredTokenScale } from "./compact-run-messages";
import { prepareHistoryForModel } from "./history-window";

type Msg = { role: string; content: unknown };

const WINDOWS = [8_192, 16_384, 32_768, 128_000, 200_000, 1_000_000];

const page = (n: number) => `# Section ${n}\n${`The party of part ${n} shall keep its word. `.repeat(75)}`;

/** A long conversation as it is sent, in the model's messages. */
function history(context: number, turns: number): Msg[] {
  const ui = Array.from({ length: turns }, (_, i) => [
    { id: `q${i}`, role: "user", parts: [{ type: "text", text: `Question ${i}?` }] },
    { id: `a${i}`, role: "assistant", parts: [{ type: "text", text: `Answer ${i}. ${"It says so on that page. ".repeat(60)}` }] },
  ]).flat() as UIMessage[];
  return prepareHistoryForModel([...ui, { id: "now", role: "user", parts: [{ type: "text", text: "Review the whole document." }] } as UIMessage], context).map((m) => ({
    role: m.role,
    content: m.parts.map((p) => ({ type: "text", text: (p as { text: string }).text })),
  }));
}

/** A run that reads to the end of its budget as `agent.ts` runs it; `real` tokens to an estimated one. */
function review(context: number, turns: number, real: number, reports: boolean, reserve = Math.min(8_000, outputRoom(context))) {
  const fixed = 3_000;
  const samples: Array<{ estimated: number; actual: number }> = [];
  let messages = history(context, turns);
  let used = 0;
  let last: number | undefined;
  let most = 0;
  let cuts = 0;
  let whole = 0;
  let read = 0;
  let next = 1;
  for (let step = 0; step < 30; step += 1) {
    const measured = measuredTokenScale(samples);
    const scale = Math.max(1, measured);
    const at = samples.at(-1);
    const keep = keepTokensFor(
      runKeepRecentTokens(context, estimateOtherTokens(messages) * scale, {
        fixedTokens: Math.max(FIXED_PROMPT_TOKENS, at ? at.actual - at.estimated * scale : 0),
        measured: hasMeasuredScale(samples),
        reserve,
      }),
      last,
      context,
      reserve,
    );
    const sent = compactRunMessages(messages, keep, { tokenScale: scale }) as Msg[];
    if (sent !== messages) cuts += 1;
    messages = sent;
    const estimated = estimateMessagesTokens(messages);
    const actual = Math.round(fixed + estimated * real);
    most = Math.max(most, actual);
    if (reports) {
      samples.push({ estimated, actual });
      last = actual;
    }
    whole = JSON.stringify(messages).match(/# Section/g)?.length ?? 0;
    read = next - 1;
    const stop = Math.min(runTokenBudget(context), used + keep * 0.9);
    if (used >= runTokenBudget(context)) break;
    const pages = [];
    for (let k = 0; k < 8 && used < stop; k += 1) {
      const text = page(next++).slice(0, Math.max(400, Math.floor(((stop - used) / measured) * 4)));
      used += (text.length / 4) * measured;
      pages.push({ page: next - 1, text });
    }
    const id = `r${step}`;
    messages = [
      ...messages,
      { role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "read", input: { pages: `${next}` } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: "read", output: readToModelOutput({ output: { pages, budget: { usedTokens: used, maxTokens: 1, scansLeft: 0 } } } as never) }] },
    ];
  }
  return { most, cuts, whole, read, messages };
}

describe("a whole document in the model's window (55.0)", () => {
  it("never asks for more than the window holds, however long the conversation or dense the pages", () => {
    for (const context of WINDOWS)
      for (const turns of [0, 200])
        for (const [real, reports] of [[1, true], [1.35, true], [0.8, true], [1, false], [1.25, false]] as const) {
          // What is asked for, and a thinking model's share (`outputReserve`).
          for (const reserve of [Math.min(8_000, outputRoom(context)), Math.min(32_000, outputRoom(context))]) {
            const { most } = review(context, turns, real, reports, reserve);
            expect(most + reserve, JSON.stringify({ context, turns, real, reports, reserve })).toBeLessThanOrEqual(context);
          }
        }
  });

  it("keeps the pages read while there is room, and lets them go in few large steps", () => {
    // 120,000 tokens of pages: nine tenths of a window of 128,000 is not all of them, and more than two fifths.
    const at128 = review(128_000, 0, 1, true);
    expect(at128.cuts).toBeLessThanOrEqual(2);
    expect(runKeepRecentTokens(128_000, 2_000, { measured: true })).toBeGreaterThan(85_000);
    // With what an answer asks for set aside, not a quarter of the window (56.0).
    expect(runKeepRecentTokens(128_000, 2_000, { measured: true, reserve: 8_000 })).toBeGreaterThan(107_000);
    expect(keepTokensFor(100_000, 110_000, 128_000, 8_000)).toBe(100_000);
    expect(keepTokensFor(100_000, 121_000, 128_000, 8_000)).toBe(50_000);
    for (const context of [200_000, 1_000_000]) {
      const all = review(context, 0, 1, true);
      expect(all.cuts).toBe(0);
      expect(all.whole).toBe(all.read);
    }
  });

  it("the model is told which pages it no longer has", () => {
    const { messages, whole, read } = review(128_000, 200, 1, true);
    expect(whole).toBeLessThan(read);
    expect(JSON.stringify(messages)).toContain("[Read pages 1–8, ");
  });
});
