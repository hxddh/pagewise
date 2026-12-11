// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, ModelCapabilities } from "../../model/types";

/**
 * The one-screen setup (docs/MODEL-CONFIG.md, "What the reader sees"): the
 * connection is saved before anything is asked of it, the key goes to the OS
 * store (or stays for the session when the store refuses it), one model is
 * picked per role by capability, the picks are tested, and only then saved.
 */

const h = vi.hoisted(() => ({
  /** set_api_key throws: the OS store refused the key. */
  refuseKey: false,
  invoked: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  models: {} as Record<string, Array<{ id: string }>>,
  caps: {} as Record<string, Partial<ModelCapabilities>>,
  /** Whether each listed connection was already saved when it was listed. */
  listedSaved: [] as boolean[],
  toolTests: [] as string[],
  imageTests: [] as string[],
  toolError: null as string | null,
  imageError: null as string | null,
}));

vi.mock("../../i18n", () => ({
  useI18n: () => ({
    t: (k: string, vars?: Record<string, unknown>) => (vars ? `${k}(${Object.values(vars).join(",")})` : k),
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    h.invoked.push({ cmd, args });
    if (cmd === "set_api_key" && h.refuseKey) throw new Error("keychain unavailable");
    if (cmd === "has_api_key") return false;
    return null;
  },
}));

function caps(model: string): ModelCapabilities {
  return {
    vision: false,
    tools: true,
    reasoningEfforts: [],
    reasoningDefaultOn: false,
    verbosity: false,
    contextTokens: 128_000,
    maxOutputTokens: null,
    sources: { vision: "catalog", tools: "catalog", reasoning: "catalog", context: "table" },
    ...h.caps[model],
  };
}

vi.mock("../../model/capabilities", () => ({
  DEFAULT_CONTEXT_TOKENS: 32_768,
  OLLAMA_MIN_CONTEXT: 16_384,
  resolveCapabilities: (_c: Connection, m: string) => caps(m),
  ensureCapabilities: async (_c: Connection, m: string) => caps(m),
  ollamaRunningContext: () => undefined,
}));
vi.mock("../../model/discovery", async (importOriginal) => {
  const { getModelConfig } = await import("../../model/store");
  return {
    ...(await importOriginal<typeof import("../../model/discovery")>()),
    listModels: async (c: Connection) => {
      h.listedSaved.push(getModelConfig().connections.some((x) => x.id === c.id && x.baseURL === c.baseURL));
      return h.models[c.kind] ?? [];
    },
  };
});
vi.mock("../../model/connection-test", () => ({
  testToolCall: async (_c: Connection, model: string) => {
    h.toolTests.push(model);
    if (h.toolError) throw new Error(h.toolError);
    return "OK";
  },
  testImage: async (c: Connection, model: string) => {
    h.imageTests.push(`${c.kind}:${model}`);
    if (h.imageError) throw new Error(h.imageError);
    return "OK";
  },
}));

const { __resetModelStoreForTests, getModelConfig } = await import("../../model/store");
const { __resetKeysForTests } = await import("../../model/keys");
const { SetupAssistant } = await import("./SetupAssistant");

beforeEach(() => {
  __resetModelStoreForTests();
  __resetKeysForTests();
  h.refuseKey = false;
  h.invoked = [];
  h.models = {};
  h.caps = {};
  h.listedSaved = [];
  h.toolTests = [];
  h.imageTests = [];
  h.toolError = null;
  h.imageError = null;
});
afterEach(cleanup);

function mount() {
  const onDone = vi.fn();
  const onSkip = vi.fn();
  render(<SetupAssistant onDone={onDone} onSkip={onSkip} />);
  return { onDone, onSkip };
}

function fillKeyAndContinue(service: string, key = "sk-test") {
  fireEvent.click(screen.getByRole("button", { name: service }));
  fireEvent.change(screen.getByLabelText("settings.apiKey"), { target: { value: key } });
  fireEvent.click(screen.getByRole("button", { name: "settings.setupContinue" }));
}

describe("setup", () => {
  it("saves the connection, stores the key, picks a model per role by capability, tests, then saves the roles", async () => {
    h.models.openai = [{ id: "gpt-4o" }, { id: "gpt-5.4-mini" }, { id: "gpt-5.4-nano" }, { id: "o-text" }];
    h.caps = {
      "gpt-4o": { vision: true },
      "gpt-5.4-mini": { vision: true, reasoningEfforts: ["low", "medium", "high"] },
      "o-text": { tools: false },
    };
    const { onDone } = mount();
    fillKeyAndContinue("OpenAI");

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const config = getModelConfig();
    expect(config.connections).toHaveLength(1);
    const [connection] = config.connections;
    expect(connection).toMatchObject({ kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" });
    // The key is bound to the connection's origin by Rust; the webview hands it over once.
    expect(h.invoked).toContainEqual({
      cmd: "set_api_key",
      args: { connection: connection!.id, key: "sk-test", baseUrl: "https://api.openai.com/v1" },
    });
    // Listed only once saved: every request has a configured origin.
    expect(h.listedSaved).toEqual([true]);
    expect(config.roles.assistant).toEqual({ connection: connection!.id, model: "gpt-5.4-mini", reasoning: "auto", verbosity: "auto" });
    expect(config.roles.vision).toEqual({ connection: connection!.id, model: "gpt-5.4-mini" });
    expect(config.roles.quick).toEqual({ connection: connection!.id, model: "gpt-5.4-nano" });
    expect(h.toolTests).toEqual(["gpt-5.4-mini"]);
    expect(h.imageTests).toEqual(["openai:gpt-5.4-mini"]);
  });

  it("says the key is kept for this session only when the OS store refuses it", async () => {
    h.refuseKey = true;
    h.models.openai = [{ id: "gpt-5.4-mini" }];
    h.caps = { "gpt-5.4-mini": { vision: true } };
    const { onDone } = mount();
    fillKeyAndContinue("OpenAI");

    expect(await screen.findByText("settings.sessionKeyNotice")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    // The roles are saved all the same: the key works for this session.
    expect(getModelConfig().roles.assistant?.model).toBe("gpt-5.4-mini");
    fireEvent.click(screen.getByRole("button", { name: "settings.setupStart" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("says scans are read on this computer when no model can see, and adds OpenRouter for them in one step", async () => {
    h.models.deepseek = [{ id: "deepseek-v4-flash" }, { id: "deepseek-v4-pro" }];
    h.models.openrouter = [{ id: "google/gemini-2.5-flash-lite" }, { id: "openai/gpt-4o-mini" }];
    h.caps = { "google/gemini-2.5-flash-lite": { vision: true } };
    const { onDone } = mount();
    fillKeyAndContinue("DeepSeek");

    expect(await screen.findByText("settings.setupNoVision(DeepSeek)")).toBeTruthy();
    const deepseek = getModelConfig().connections[0]!;
    expect(getModelConfig().roles).toMatchObject({
      assistant: { connection: deepseek.id, model: "deepseek-v4-flash" },
      vision: null,
    });
    expect(h.imageTests).toEqual([]);

    const add = screen.getByRole("button", { name: "settings.setupAddScans" });
    expect(add.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText("settings.apiKeyFor(OpenRouter)"), { target: { value: "sk-or" } });
    fireEvent.click(screen.getByRole("button", { name: "settings.setupAddScansConfirm" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const config = getModelConfig();
    const openrouter = config.connections.find((c) => c.kind === "openrouter")!;
    expect(config.connections).toHaveLength(2);
    expect(config.roles.vision).toEqual({ connection: openrouter.id, model: "google/gemini-2.5-flash-lite" });
    expect(config.roles.assistant?.connection).toBe(deepseek.id);
    expect(h.imageTests).toEqual(["openrouter:google/gemini-2.5-flash-lite"]);
  });

  it("switches scans off when the assistant that claims to see fails the image test, so it is not used for scans anyway", async () => {
    h.models.openai = [{ id: "gpt-5.4-mini" }];
    h.caps = { "gpt-5.4-mini": { vision: true } };
    h.imageError = "no image";
    mount();
    fillKeyAndContinue("OpenAI");

    expect(await screen.findByText("settings.setupNoVision(OpenAI)")).toBeTruthy();
    const config = getModelConfig();
    expect(config.roles.assistant?.model).toBe("gpt-5.4-mini");
    // Unset would fall back to this same assistant (roles.ts); off does not.
    expect(config.roles.vision).toBe("off");
    expect(h.imageTests).toEqual(["openai:gpt-5.4-mini"]);
  });

  it("shows a failed test inline and saves no roles; Continue again reuses the saved connection", async () => {
    h.models.openai = [{ id: "gpt-5.4-mini" }];
    h.caps = { "gpt-5.4-mini": { vision: true } };
    h.toolError = "Invalid API key";
    const { onDone } = mount();
    fillKeyAndContinue("OpenAI");

    expect(await screen.findByText("Invalid API key")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(getModelConfig().roles.assistant).toBeNull();

    h.toolError = null;
    fireEvent.click(screen.getByRole("button", { name: "settings.setupContinue" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(getModelConfig().connections).toHaveLength(1);
  });

  it("needs no key for Ollama, and asks for a base URL for another OpenAI-compatible address", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Ollama" }));
    expect(screen.queryByLabelText("settings.apiKey")).toBeNull();
    // The address is editable for every kind, under Advanced.
    fireEvent.click(screen.getByRole("button", { name: "settings.setupAdvanced" }));
    expect((screen.getByLabelText("settings.baseUrl") as HTMLInputElement).value).toBe("http://localhost:11434/v1");

    fireEvent.click(screen.getByRole("button", { name: "settings.setupOtherAddress" }));
    expect((screen.getByLabelText("settings.baseUrl") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "settings.setupContinue" }));
    expect(await screen.findByText("llm.baseUrlRequired")).toBeTruthy();
    expect(getModelConfig().connections).toHaveLength(0);
  });
});
