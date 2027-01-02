/** How long a part's reply is waited for, by the real SDK: as an answer is (62.0). */
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ model: null as unknown }));
vi.mock("../model/registry", () => ({ languageModel: () => store.model }));
vi.mock("../model/roles", () => ({ ensureRole: async () => ({ connection: { kind: "openai-compatible", baseURL: "https://x.test" }, model: "m", capabilities: { contextTokens: 128_000 } }) }));
vi.mock("../model/policy", () => ({ quickCallOptions: () => ({ maxOutputTokens: 2_000 }) }));
vi.mock("./agent-timeouts", () => ({ agentTimeout: () => ({ firstChunkMs: 200, chunkMs: 200 }) }));
vi.mock("./doc-cache", () => ({ docCache: { getPages: () => [], get: () => ({ identity: "id1" }) } }));
vi.mock("./agent-tools/reading", () => ({ newReadBudget: () => ({ scans: 0 }), readPageText: async (_path: string, page: number) => ({ page, text: "The Buyer may not sub-let the Goods." }) }));

import { noteStoppedAt } from "./read-on";
import { sweepDocument } from "./read-sweep";

const NOTHING = { pages: [], found: [], said: "" };
const USAGE = { inputTokens: { total: 9, noCache: 9, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 9, text: 9, reasoning: 0 } };
/** A reply that comes a piece every `gap` ms; `ends` false stops in the middle and says nothing more. */
const speaking = (pieces: string[], gap: number, ends = true) =>
  new MockLanguageModelV4({
    doStream: async ({ abortSignal }: { abortSignal?: AbortSignal }) => ({
      stream: new ReadableStream({
        async start(c) {
          abortSignal?.addEventListener("abort", () => { try { c.error(abortSignal.reason); } catch { /* ended */ } });
          try {
            c.enqueue({ type: "stream-start", warnings: [] });
            c.enqueue({ type: "text-start", id: "1" });
            for (const delta of pieces) {
              await new Promise((r) => setTimeout(r, gap));
              c.enqueue({ type: "text-delta", id: "1", delta });
            }
            if (!ends) return;
            c.enqueue({ type: "text-end", id: "1" });
            c.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE });
            c.close();
          } catch { /* stopped */ }
        },
      }),
    }),
  } as never);
const sweep = (signal?: AbortSignal) => sweepDocument("/a.pdf", 1, "May it be sublet?", NOTHING, signal);

beforeEach(() => noteStoppedAt(null));

describe("a part's reply", () => {
  it("may take longer than the wait for its first word, as long as it goes on", async () => {
    store.model = speaking(["p1: ", "The Buyer ", "may not ", "sub-let ", "the Goods."], 80);
    const got = await sweep();
    expect(got.hint).toContain("p1: The Buyer may not sub-let the Goods");
    expect(got.kept.coverage).toMatchObject({ read: 1, of: 1 });
  });

  it("that stops in the middle, or never begins, ends the reading", async () => {
    store.model = speaking(["p1: The Buyer"], 10, false);
    await expect(sweep()).rejects.toThrow(/timed? ?out|timeout/i);
    store.model = speaking([], 0, false);
    await expect(sweep()).rejects.toThrow(/timed? ?out|timeout/i);
  });

  it("refused says why, in the provider's words", async () => {
    store.model = new MockLanguageModelV4({ doStream: async () => { throw new Error("No such model"); } } as never);
    await expect(sweep()).rejects.toThrow("No such model");
  });

  it("is not waited for once the reader stops it", async () => {
    const stop = new AbortController();
    store.model = speaking(["p1: ", "The ", "Buyer ", "may"], 100);
    setTimeout(() => stop.abort(), 50);
    const begun = Date.now();
    await expect(sweep(stop.signal)).rejects.toThrow(/abort/i);
    expect(Date.now() - begun).toBeLessThan(180);
  });
});
