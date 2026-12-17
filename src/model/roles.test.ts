import { beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ has: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => (cmd === "has_api_key" ? os.has : null),
  Channel: class {},
}));

const { parseModelConfig, __resetModelStoreForTests } = await import("./store");
const keys = await import("./keys");
const { assistantBlock, ensureRole, resolveRole, roleLabel } = await import("./roles");

const openai = { id: "c_openai01", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const compat = {
  id: "c_compat01",
  kind: "openai-compatible",
  label: "Lab",
  baseURL: "https://llm.example.test/v1",
  declared: { vision: false, tools: false, contextTokens: 8192, reasoningEfforts: [] },
};

const config = (roles: Record<string, unknown>) =>
  parseModelConfig({ version: 1, connections: [openai, compat], roles: { assistant: null, vision: null, quick: null, ...roles } });

beforeEach(() => {
  os.has = false;
  keys.__resetKeysForTests();
});

describe("ensureRole", () => {
  it("asks the OS store about the key before answering, so a stored key never reads as missing at launch", async () => {
    os.has = true;
    const seeing = { ...compat, declared: { ...compat.declared, vision: true } };
    __resetModelStoreForTests({
      version: 1,
      connections: [seeing],
      roles: { assistant: null, vision: { connection: seeing.id, model: "lab-vl" }, quick: null },
    });
    expect(keys.keyStateKnown(seeing as never)).toBe(false);
    const role = await ensureRole("vision");
    expect(role?.model).toBe("lab-vl");
    expect(keys.keyState(role!.connection)).toBe("stored");
  });
});

describe("resolveRole", () => {
  it("vision unset falls back to an assistant that sees; vision off never does", () => {
    const a = { connection: "c_openai01", model: "gpt-4o", reasoning: "auto", verbosity: "auto" };
    expect(resolveRole("vision", config({ assistant: a }))?.model).toBe("gpt-4o");
    const off = config({ assistant: a, vision: "off" });
    expect(off.roles.vision).toBe("off");
    expect(resolveRole("vision", off)).toBeNull();
    expect(resolveRole("assistant", off)?.model).toBe("gpt-4o");
  });

  it("a vision model the reader named, that nothing lists, is taken to see; one known blind is not (47.0)", () => {
    const named = resolveRole("vision", config({ vision: { connection: "c_openai01", model: "my-finetune-vl" } }));
    expect(named?.capabilities.vision).toBe(true);
    expect(named?.capabilities.sources.vision).toBe("declared");
    // The lab connection declares its models blind: the reader's word does not override that.
    const blind = resolveRole("vision", config({ vision: { connection: "c_compat01", model: "lab-x" } }));
    expect(blind?.capabilities.vision).toBe(false);
  });

  it("quick falls back to the assistant; a set quick role is its own", () => {
    const a = { connection: "c_openai01", model: "gpt-5.6", reasoning: "auto", verbosity: "auto" };
    expect(resolveRole("quick", config({ assistant: a }))?.model).toBe("gpt-5.6");
    expect(resolveRole("quick", config({ assistant: a, quick: { connection: "c_openai01", model: "gpt-5.4-nano" } }))?.model).toBe("gpt-5.4-nano");
    expect(resolveRole("quick", config({}))).toBeNull();
  });

  it("carries the connection and the model's capabilities", () => {
    const r = resolveRole("assistant", config({ assistant: { connection: "c_compat01", model: " lab " , reasoning: "auto", verbosity: "auto" } }));
    expect(r).toMatchObject({ role: "assistant", model: "lab", connection: { id: "c_compat01" }, capabilities: { tools: false, contextTokens: 8192 } });
    expect(roleLabel(r!)).toBe("lab · Lab");
  });
});

describe("assistantBlock", () => {
  it("no model, then no key, then no tools, then nothing in the way", async () => {
    expect(assistantBlock(config({}))).toBe("no-model");
    const withOpenai = config({ assistant: { connection: "c_openai01", model: "gpt-5.6", reasoning: "auto", verbosity: "auto" } });
    expect(assistantBlock(withOpenai)).toBe("no-key");
    os.has = true;
    await keys.refreshKeyState(openai as never);
    expect(assistantBlock(withOpenai)).toBeNull();
    await keys.refreshKeyState(compat as never);
    expect(assistantBlock(config({ assistant: { connection: "c_compat01", model: "lab", reasoning: "auto", verbosity: "auto" } }))).toBe("no-tools");
  });
});
