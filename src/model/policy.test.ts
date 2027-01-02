// @isolate — reads the session's reasoning-summary refusal (registry.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { resolveCapabilities } from "./capabilities";
import {
  outputReserve,
  ASSISTANT_MAX_OUTPUT_TOKENS, ASSISTANT_MAX_OUTPUT_TOKENS_THINKING,
  assistantCallOptions,
  assistantReasoning,
  clampEffort,
  promptCacheKeyFor,
  quickCallOptions,
  systemCacheOptions,
  visionCallOptions,
} from "./policy";
import { __resetReasoningSummaryForTests } from "./registry";
import type { Connection, ModelCapabilities, ReasoningEffort, ResolvedRole, RoleId } from "./types";

const openai: Connection = { id: "c_openai01", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const openaiProxy: Connection = { ...openai, id: "c_proxy001", baseURL: "https://proxy.example.test/v1" };
const deepseek: Connection = { id: "c_deeps001", kind: "deepseek", label: "DeepSeek", baseURL: "https://api.deepseek.com" };
const compat: Connection = { id: "c_compat01", kind: "openai-compatible", label: "Lab", baseURL: "https://llm.example.test/v1" };

function role(r: RoleId, connection: Connection, model: string, caps?: Partial<ModelCapabilities>): ResolvedRole {
  return { role: r, connection, model, capabilities: { ...resolveCapabilities(connection, model), ...caps } };
}

const blind = { finalStep: false, hasEvidence: false };
const evidence = { finalStep: false, hasEvidence: true };
const last = { finalStep: true, hasEvidence: false };

beforeEach(() => __resetReasoningSummaryForTests());

describe("clampEffort", () => {
  const efforts: ReasoningEffort[] = ["none", "low", "medium", "high"];
  it.each([
    ["high", efforts, "high"],
    ["max", efforts, "high"],
    ["minimal", efforts, "low"],
    ["none", ["low", "high"], "low"],
    ["minimal", ["low", "high"], "low"],
    ["xhigh", ["low", "medium", "high", "xhigh", "max"], "xhigh"],
  ] as const)("%s within %j → %s", (want, list, got) => {
    expect(clampEffort(want, list)).toBe(got);
  });

  it("nothing for a model that takes no reasoning setting", () => {
    expect(clampEffort("high", [])).toBeUndefined();
  });
});

describe("the assistant", () => {
  const gpt = role("assistant", openai, "gpt-5.6");

  it("auto: low on blind steps, high once there is evidence or on the last step", () => {
    expect(assistantReasoning(gpt, "auto", blind)).toBe("low");
    expect(assistantReasoning(gpt, "auto", evidence)).toBe("high");
    expect(assistantReasoning(gpt, "auto", last)).toBe("high");
  });

  it("auto: never above the model's strongest level, never below its weakest", () => {
    const capped = role("assistant", compat, "m", { reasoningEfforts: ["low", "medium"] });
    expect(assistantReasoning(capped, "auto", evidence)).toBe("medium");
    const astra = role("assistant", openai, "gpt-6.2-astra");
    expect(astra.capabilities.reasoningEfforts[0]).toBe("low");
    expect(assistantReasoning(astra, "auto", blind)).toBe("low");
  });

  it("a chosen level is sent on every step, clamped", () => {
    expect(assistantReasoning(gpt, "medium", blind)).toBe("medium");
    expect(assistantReasoning(role("assistant", openai, "gpt-5"), "none", blind)).toBe("minimal");
  });

  it("no reasoning for a model that takes none", () => {
    expect(assistantReasoning(role("assistant", openai, "gpt-4o"), "high", last)).toBeUndefined();
  });

  it("output: the model's limit, at most 8000, or 32,000 with room to think (54.0)", () => {
    expect(assistantCallOptions(gpt, "auto", "auto", last).maxOutputTokens).toBe(ASSISTANT_MAX_OUTPUT_TOKENS_THINKING);
    expect(assistantCallOptions(role("assistant", openai, "gpt-4o"), "auto", "auto", last).maxOutputTokens).toBe(ASSISTANT_MAX_OUTPUT_TOKENS);
    expect(assistantCallOptions(role("assistant", compat, "m", { maxOutputTokens: 2048 }), "auto", "auto", last).maxOutputTokens).toBe(2048);
    expect(assistantCallOptions(role("assistant", compat, "m", { maxOutputTokens: null }), "auto", "auto", last).maxOutputTokens).toBe(8000);
  });

  it("OpenAI Responses: store off, a summary, the document's cache key with 24h retention, verbosity", () => {
    const call = assistantCallOptions(gpt, "auto", "low", last, { promptCacheKey: "pw-abc" });
    expect(call.reasoning).toBe("high");
    expect(call.providerOptions).toEqual({
      openai: { store: false, reasoningSummary: "auto", promptCacheKey: "pw-abc", promptCacheRetention: "24h", textVerbosity: "low" },
    });
  });

  it("OpenAI Responses without reasoning: store off, no summary asked", () => {
    const call = assistantCallOptions(role("assistant", openai, "gpt-5.6"), "none", "auto", last);
    expect(call.reasoning).toBe("none");
    expect(call.providerOptions).toEqual({ openai: { store: false } });
  });

  it("OpenAI Responses: a stored length is dropped for a model that takes none (it stays stored)", () => {
    const call = assistantCallOptions(role("assistant", openai, "gpt-5.6", { verbosity: false }), "none", "low", last);
    expect(call.providerOptions).toEqual({ openai: { store: false } });
  });

  it("OpenAI Chat Completions elsewhere: no Responses options", () => {
    expect(assistantCallOptions(role("assistant", openaiProxy, "gpt-5.6"), "auto", "low", last).providerOptions).toBeUndefined();
  });

  it("DeepSeek: thinking disabled only for 'none'", () => {
    const ds = role("assistant", deepseek, "deepseek-v4-flash");
    expect(assistantCallOptions(ds, "none", "auto", last).providerOptions).toEqual({ deepseek: { thinking: { type: "disabled" } } });
    expect(assistantCallOptions(ds, "auto", "auto", last)).toMatchObject({ reasoning: "high", providerOptions: undefined });
  });

  it("OpenAI-compatible: verbosity under the connection's own options key, where the model takes it", () => {
    const yes = role("assistant", compat, "m", { verbosity: true });
    expect(assistantCallOptions(yes, "auto", "high", last).providerOptions).toEqual({ c_compat01: { textVerbosity: "high" } });
    expect(assistantCallOptions(role("assistant", compat, "m"), "auto", "high", last).providerOptions).toBeUndefined();
  });

  it("never sends sampling settings", () => {
    const call = assistantCallOptions(gpt, "auto", "auto", last) as unknown as Record<string, unknown>;
    expect(Object.keys(call).sort()).toEqual(["maxOutputTokens", "providerOptions", "reasoning"]);
  });
});

describe("what is set aside of the window for the answer (56.0)", () => {
  const reserve = (caps: Partial<ModelCapabilities>, choice: "auto" | "none" = "auto") => {
    const r = role("assistant", compat, "m", caps);
    return outputReserve(r, assistantCallOptions(r, choice, "auto", last));
  };

  it("is what is asked for, and a quarter of a small window at most", () => {
    expect(reserve({ contextTokens: 128_000 })).toBe(8_000);
    expect(reserve({ contextTokens: 16_384 })).toBe(4_096);
    expect(reserve({ contextTokens: 128_000, maxOutputTokens: 4_000 })).toBe(4_000);
  });

  it("stays larger for a model that thinks, whose thinking a server may not count", () => {
    expect(reserve({ contextTokens: 128_000, reasoningDefaultOn: true })).toBe(32_000);
    expect(reserve({ contextTokens: 200_000, reasoningEfforts: ["low", "high"] })).toBe(32_000);
    expect(reserve({ contextTokens: 32_768, reasoningDefaultOn: true })).toBe(8_192);
    expect(reserve({ contextTokens: 128_000, reasoningEfforts: ["none", "high"] }, "none")).toBe(8_000);
  });
});

describe("vision and quick calls", () => {
  it("vision: the weakest level that thinks, room for a whole page, no summary", () => {
    const call = visionCallOptions(role("vision", openai, "gpt-5.6"));
    expect(call).toEqual({ reasoning: "low", maxOutputTokens: 8000, providerOptions: { openai: { store: false, reasoningSummary: null } } });
    expect(visionCallOptions(role("vision", openai, "gpt-4o"))).toEqual({ maxOutputTokens: 8000, providerOptions: { openai: { store: false } } });
    // A model that can write less is asked for no more than it can.
    expect(visionCallOptions(role("vision", openai, "gpt-4o", { maxOutputTokens: 4096 })).maxOutputTokens).toBe(4096);
  });

  it("quick on Ollama: no thinking, and room for a model that thinks anyway (51.0)", () => {
    const local: Connection = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434" };
    const efforts: ReasoningEffort[] = ["none", "low", "medium", "high"];
    expect(quickCallOptions(role("quick", local, "qwen3", { reasoningEfforts: efforts }))).toMatchObject({ reasoning: "none", maxOutputTokens: 1200 });
    expect(quickCallOptions(role("quick", local, "qwen2.5", { reasoningEfforts: [] })).maxOutputTokens).toBe(300);
    expect(assistantReasoning(role("assistant", local, "qwen3", { reasoningEfforts: efforts }), "auto", blind)).toBe("low");
  });

  it("quick: the weakest level, 'none' where offered, 300 tokens when it does not think", () => {
    expect(quickCallOptions(role("quick", openai, "gpt-5.6"))).toMatchObject({ reasoning: "none", maxOutputTokens: 300 });
    expect(quickCallOptions(role("quick", openai, "gpt-6.2-astra"))).toMatchObject({ reasoning: "low", maxOutputTokens: 1200 });
    expect(quickCallOptions(role("quick", compat, "m"))).toEqual({ maxOutputTokens: 300, providerOptions: undefined });
  });

  it("quick on DeepSeek: thinking turned off", () => {
    expect(quickCallOptions(role("quick", deepseek, "deepseek-v4-flash"))).toEqual({
      reasoning: "none",
      maxOutputTokens: 300,
      providerOptions: { deepseek: { thinking: { type: "disabled" } } },
    });
  });

  it("a longer quick call asks for no more than the model can write, or its window holds (62.0)", () => {
    const room = { plain: 2_000, thinking: 6_000 };
    const asked = (caps: Partial<ModelCapabilities>) => quickCallOptions(role("assistant", compat, "m", { contextTokens: 128_000, ...caps }), room).maxOutputTokens;
    expect(asked({})).toBe(2_000);
    expect(asked({ reasoningDefaultOn: true })).toBe(6_000);
    expect(asked({ maxOutputTokens: 1_024 })).toBe(1_024);
    expect(asked({ maxOutputTokens: 4_096, reasoningDefaultOn: true })).toBe(4_096);
    expect(asked({ contextTokens: 4_096 })).toBe(1_024);
  });

  it("quick on a model that thinks by default and takes no setting: room to think", () => {
    expect(quickCallOptions(role("quick", compat, "m", { reasoningDefaultOn: true })).maxOutputTokens).toBe(1200);
  });
});

describe("prompt caching", () => {
  it("an explicit system breakpoint only on Chat Completions for models that take one", () => {
    expect(systemCacheOptions(role("assistant", openaiProxy, "gpt-5.6"))).toEqual({ openai: { promptCacheBreakpoint: { mode: "explicit" } } });
    expect(systemCacheOptions(role("assistant", openai, "gpt-5.6"))).toBeUndefined();
    expect(systemCacheOptions(role("assistant", openaiProxy, "gpt-4o"))).toBeUndefined();
    expect(systemCacheOptions(role("assistant", deepseek, "deepseek-v4-flash"))).toBeUndefined();
  });

  it("the cache key is a stable hash of the fingerprint, never the fingerprint", () => {
    const key = promptCacheKeyFor("sha256:abcdef");
    expect(key).toMatch(/^pw-[0-9a-f]{16}$/);
    expect(promptCacheKeyFor("sha256:abcdef")).toBe(key);
    expect(promptCacheKeyFor("sha256:abcdeg")).not.toBe(key);
    expect(promptCacheKeyFor(null)).toBeUndefined();
  });
});
