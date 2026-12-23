import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatLlmError } from "../lib/llm-errors";

/** The reader's word on a local address comes before a request with a time limit (v47.1 review §2.3). */
const order: string[] = [];
let refuse = false;
vi.mock("../lib/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../lib/invoke-cmd", () => ({
  invokeCmd: async (cmd: string, args: unknown) => {
    order.push(`${cmd} ${JSON.stringify(args)}`);
    if (refuse) throw "PageWise was not allowed to contact this address on your computer or local network";
  },
}));
vi.mock("./fetch", () => ({
  modelFetch: () => async (url: string) => {
    order.push(url);
    return new Response(JSON.stringify({ models: [] }), { status: 200 });
  },
}));
const timeout = vi.spyOn(AbortSignal, "timeout");
const { clearDiscovery, fetchOllamaPs, fetchOllamaShow, listModels } = await import("./discovery");
const ollama = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" } as const;

beforeEach(() => {
  order.length = 0;
  refuse = false;
  clearDiscovery();
  timeout.mockReset().mockImplementation((ms) => {
    order.push(`timer ${ms}`);
    return new AbortController().signal;
  });
});
afterEach(() => vi.clearAllMocks());

describe("approval before the clock starts", () => {
  it("for the list, show and ps", async () => {
    const ask = 'model_endpoint_approve {"connection":"c_local001"}';
    await listModels(ollama);
    await fetchOllamaShow(ollama, "qwen3");
    await fetchOllamaPs(ollama);
    expect(order).toEqual([
      ask, "timer 8000", "http://localhost:11434/api/tags",
      ask, "timer 1500", "http://localhost:11434/api/show",
      ask, "timer 1500", "http://localhost:11434/api/ps",
    ]);
  });

  it("a no sends nothing and reads as the reader's no, not a network fault", async () => {
    refuse = true;
    const err = await listModels(ollama).catch((e: unknown) => e);
    expect(order).toHaveLength(1);
    expect(formatLlmError(err)).toMatch(/did not allow PageWise/);
  });
});
