import { beforeEach, describe, expect, it, vi } from "vitest";

/** `delete_api_key` and friends, as the store calls them. */
const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return null;
  },
  Channel: class {},
}));

const store = await import("./store");
const { EMPTY_CONFIG } = await import("./types");
const { __resetKeysForTests } = await import("./keys");

const openai = { id: "c_openai01", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const local = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" };
const assistant = { connection: "c_openai01", model: "gpt-5.6", reasoning: "auto", verbosity: "auto" };

function valid(): Record<string, unknown> {
  return {
    version: 1,
    connections: [openai, local],
    roles: { assistant, vision: { connection: "c_local001", model: "qwen2.5vl" }, quick: null },
  };
}

beforeEach(() => {
  calls.length = 0;
  __resetKeysForTests();
  store.__resetModelStoreForTests();
});

describe("parseModelConfig", () => {
  it("reads a valid config as it is", () => {
    const parsed = store.parseModelConfig(valid());
    expect(parsed.connections.map((c) => c.id)).toEqual(["c_openai01", "c_local001"]);
    expect(parsed.roles.assistant).toEqual(assistant);
    expect(parsed.roles.vision).toEqual({ connection: "c_local001", model: "qwen2.5vl" });
    expect(parsed.roles.quick).toBeNull();
  });

  it.each([
    ["not an object", "models"],
    ["another version", { ...valid(), version: 2 }],
    ["no connection list", { ...valid(), connections: {} }],
    ["a bad connection id", { ...valid(), connections: [{ ...openai, id: "openai" }] }],
    ["an unknown kind", { ...valid(), connections: [{ ...openai, kind: "anthropic" }] }],
    ["a connection id twice", { ...valid(), connections: [openai, { ...local, id: "c_openai01" }] }],
    ["an unknown reasoning choice", { ...valid(), roles: { assistant: { ...assistant, reasoning: "extreme" }, vision: null, quick: null } }],
    ["a role with no model", { ...valid(), roles: { assistant: { ...assistant, model: "  " }, vision: null, quick: null } }],
    [
      "a declaration missing a field",
      { ...valid(), connections: [{ ...openai, kind: "openai-compatible", declared: { vision: true, contextTokens: 8000, reasoningEfforts: [] } }] },
    ],
  ])("reads %s as no configuration", (_what, raw) => {
    expect(store.parseModelConfig(raw)).toBe(EMPTY_CONFIG);
  });

  it("clears a role that names a connection the file does not have", () => {
    const parsed = store.parseModelConfig({ ...valid(), roles: { assistant: { ...assistant, connection: "c_gone0001" }, vision: null, quick: null } });
    expect(parsed.connections).toHaveLength(2);
    expect(parsed.roles.assistant).toBeNull();
  });

  it("keeps headers and declarations for openai-compatible only, and never an Authorization header", () => {
    const parsed = store.parseModelConfig({
      ...valid(),
      connections: [
        { ...openai, headers: { "X-Org": "a" }, declared: { vision: true, tools: true, contextTokens: 9000, reasoningEfforts: [] } },
        {
          id: "c_compat01",
          kind: "openai-compatible",
          label: "Lab",
          baseURL: "https://llm.example.test/v1",
          headers: { Authorization: "Bearer leaked", "X-Org": "a" },
          declared: { vision: true, tools: false, contextTokens: 9000.7, reasoningEfforts: ["high", "low"] },
        },
      ],
      roles: { assistant: null, vision: null, quick: null },
    });
    expect(parsed.connections[0]).toEqual(openai);
    expect(parsed.connections[1]!.headers).toEqual({ "X-Org": "a" });
    expect(parsed.connections[1]!.declared).toEqual({ vision: true, tools: false, contextTokens: 9000, reasoningEfforts: ["low", "high"] });
  });
});

describe("the stored file", () => {
  it("loads what is in models.json, and an unreadable shape as empty", async () => {
    store.__resetModelStoreForTests(valid());
    expect((await store.loadModelConfig()).roles.assistant?.model).toBe("gpt-5.6");
    store.__resetModelStoreForTests({ llm: { provider: "openai" } });
    expect(await store.loadModelConfig()).toBe(EMPTY_CONFIG);
  });

  it("refuses a change that does not validate instead of writing an empty file", async () => {
    store.__resetModelStoreForTests(valid());
    await expect(
      store.updateModelConfig((c) => ({ ...c, connections: [...c.connections, { ...local } as never] })),
    ).rejects.toThrow(/Invalid model configuration/);
    expect((store.__peekModelStoreForTests() as { connections: unknown[] }).connections).toHaveLength(2);
  });

  it("broadcasts each change", async () => {
    await store.loadModelConfig();
    const seen: number[] = [];
    store.subscribeModelConfig((c) => seen.push(c.connections.length));
    await store.addConnection({ kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434" });
    expect(seen).toEqual([1]);
  });
});

describe("connections and roles", () => {
  it("adds a connection with a fresh id and a normalised base URL", async () => {
    const added = await store.addConnection({ kind: "ollama", label: " Ollama ", baseURL: "http://localhost:11434/" });
    expect(added.id).toMatch(/^c_[a-z0-9]{8}$/);
    expect(added).toMatchObject({ label: "Ollama", baseURL: "http://localhost:11434/v1" });
    expect(store.getModelConfig().connections).toEqual([added]);
  });

  it("drops headers and declarations from kinds that cannot carry them", async () => {
    const added = await store.addConnection({ ...openai, id: undefined, kind: "openai", headers: { "X-A": "b" } } as never);
    expect(added.headers).toBeUndefined();
  });

  it("removing a connection clears every role on it and deletes its key", async () => {
    store.__resetModelStoreForTests({ ...valid(), roles: { assistant, vision: { connection: "c_local001", model: "qwen2.5vl" }, quick: { connection: "c_openai01", model: "gpt-5.4-nano" } } });
    await store.removeConnection("c_openai01");
    const config = store.getModelConfig();
    expect(config.connections.map((c) => c.id)).toEqual(["c_local001"]);
    expect(config.roles).toEqual({ assistant: null, vision: { connection: "c_local001", model: "qwen2.5vl" }, quick: null });
    expect(calls).toContainEqual({ cmd: "delete_api_key", args: { connection: "c_openai01" } });
  });

  it("forgets the key when the base URL moves to another origin, not when only the path changes", async () => {
    store.__resetModelStoreForTests(valid());
    await store.updateConnection("c_openai01", { baseURL: "https://api.openai.com/v1/" });
    expect(calls.filter((c) => c.cmd === "delete_api_key")).toEqual([]);
    await store.updateConnection("c_openai01", { baseURL: "https://proxy.example.test/v1" });
    expect(calls).toContainEqual({ cmd: "delete_api_key", args: { connection: "c_openai01" } });
    expect(store.getModelConfig().connections[0]).toMatchObject({ kind: "openai", baseURL: "https://proxy.example.test/v1" });
  });

  it("a role bound to an unknown connection is cleared", async () => {
    store.__resetModelStoreForTests(valid());
    await store.setRoles({ quick: { connection: "c_nowhere1", model: "m" } });
    expect(store.getModelConfig().roles.quick).toBeNull();
  });

  it("sets the assistant's options, and does nothing without an assistant", async () => {
    store.__resetModelStoreForTests(valid());
    await store.setAssistantOptions({ reasoning: "high" });
    expect(store.getModelConfig().roles.assistant).toMatchObject({ reasoning: "high", verbosity: "auto" });
    await store.setRoles({ assistant: null });
    await store.setAssistantOptions({ verbosity: "low" });
    expect(store.getModelConfig().roles.assistant).toBeNull();
  });
});

describe("normalizeBaseURL", () => {
  it.each([
    ["openai-compatible", " https://llm.example.test/v1/chat/completions/ ", "https://llm.example.test/v1"],
    ["openai", "https://api.openai.com/v1//", "https://api.openai.com/v1"],
    ["ollama", "http://127.0.0.1:11434", "http://127.0.0.1:11434/v1"],
    ["ollama", "http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1"],
  ] as const)("%s %s → %s", (kind, raw, want) => {
    expect(store.normalizeBaseURL(kind, raw)).toBe(want);
  });
});
