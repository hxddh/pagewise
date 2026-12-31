import { describe, expect, it } from "vitest";
import type { ModelCapabilities } from "../../model/types";
import { capabilityLine, formatTokens, pickRoles, typedCapabilities, unusableFor } from "./model-choice";

const caps = (patch: Partial<ModelCapabilities> = {}): ModelCapabilities => ({
  vision: false,
  tools: true,
  reasoningEfforts: [],
  reasoningDefaultOn: false,
  verbosity: false,
  contextTokens: 32_768,
  maxOutputTokens: null,
  sources: { vision: "catalog", tools: "catalog", reasoning: "catalog", context: "default" },
  ...patch,
});

const list = (...ids: string[]) => ids.map((id) => ({ id }));

describe("picking a model per role by capability", () => {
  it("takes the recommended assistant when it has tools, and the recommended cheaper model for quick tasks", () => {
    const picks = pickRoles(
      "openai",
      list("gpt-4o", "gpt-5.4-mini", "gpt-5.4-nano"),
      new Map([
        ["gpt-4o", caps({ vision: true })],
        ["gpt-5.4-mini", caps({ vision: true })],
        ["gpt-5.4-nano", caps()],
      ]),
    );
    expect(picks).toEqual({ assistant: "gpt-5.4-mini", vision: "gpt-5.4-mini", quick: "gpt-5.4-nano" });
  });

  it("passes over a model without tools, and prefers tools a source confirms over assumed ones", () => {
    const picks = pickRoles(
      "openai-compatible",
      list("a-assumed", "b-no-tools", "c-known"),
      new Map([
        ["a-assumed", caps({ sources: { vision: "default", tools: "default", reasoning: "default", context: "default" } })],
        ["b-no-tools", caps({ tools: false })],
        ["c-known", caps({ sources: { vision: "declared", tools: "declared", reasoning: "declared", context: "declared" } })],
      ]),
    );
    expect(picks.assistant).toBe("c-known");
    expect(picks.quick).toBeNull();
  });

  it("takes the recommended scan model, else any that sees, else none", () => {
    const or = new Map([
      ["openai/gpt-4o-mini", caps({ vision: true })],
      ["google/gemini-2.5-flash-lite", caps({ vision: true })],
    ]);
    expect(pickRoles("openrouter", list("google/gemini-2.5-flash-lite", "openai/gpt-4o-mini"), or).vision).toBe(
      "google/gemini-2.5-flash-lite",
    );
    const ds = new Map([["deepseek-v4-flash", caps()]]);
    expect(pickRoles("deepseek", list("deepseek-v4-flash"), ds)).toEqual({ assistant: "deepseek-v4-flash", vision: null, quick: null });
  });

  it("has no assistant when nothing listed takes tools", () => {
    expect(pickRoles("ollama", list("llava"), new Map([["llava", caps({ tools: false, vision: true })]]))).toEqual({
      assistant: null,
      vision: "llava",
      quick: null,
    });
  });
});

describe("what a role needs", () => {
  it("the assistant needs tools; scans need sight; quick tasks need neither", () => {
    expect(unusableFor("assistant", caps({ tools: false }))).toBe("noTools");
    expect(unusableFor("vision", caps())).toBe("noVision");
    expect(unusableFor("quick", caps({ tools: false }))).toBeNull();
  });

  it("writes token counts short", () => {
    expect(formatTokens(400_000)).toBe("400K");
    expect(formatTokens(1_050_000)).toBe("1.05M");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(512)).toBe("512");
  });
});

describe("what a model can do, in the reader's words (59.0)", () => {
  const t = (k: string, v?: Record<string, unknown>) => k.replace("settings.", "") + (v ? ` ${v.count}` : "");
  const line = (context: "catalog" | "default", vision = true) =>
    capabilityLine(caps({ vision, contextTokens: 131_072, reasoningEfforts: ["low"], sources: { vision: "catalog", tools: "catalog", reasoning: "catalog", context } }), t as never);
  it("is what it sees and how many pages it takes, and says when that is assumed", () => {
    expect(line("catalog")).toBe("capVision · capPages 131");
    expect(line("catalog", false)).toBe("capPages 131");
    expect(line("default")).toBe("capVision · capPages 131 · source.default");
  });
});

describe("a typed id for scans (47.0)", () => {
  const unknown: ModelCapabilities = { vision: false, tools: true, reasoningEfforts: [], reasoningDefaultOn: false, verbosity: false, contextTokens: 8192, maxOutputTokens: null, sources: { vision: "default", tools: "default", reasoning: "default", context: "default" } };
  it("can be chosen when nothing says it is blind", () => {
    expect(unusableFor("vision", typedCapabilities("vision", { ...unknown, sources: { ...unknown.sources } }))).toBeNull();
  });
  it("stays disabled when something does", () => {
    const blind = { ...unknown, sources: { ...unknown.sources, vision: "declared" as const } };
    expect(unusableFor("vision", typedCapabilities("vision", blind))).toBe("noVision");
    expect(typedCapabilities("assistant", { ...unknown, sources: { ...unknown.sources } }).vision).toBe(false);
  });
});
