// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, ModelCapabilities, ModelConfig } from "../../model/types";

/**
 * Settings → Models (docs/MODEL-CONFIG.md, "What the reader sees"): roles
 * picked from a list that greys out what a role cannot use, the assistant's
 * thinking and length controls only as far as its model takes them, and
 * connections edited as drafts.
 */

const h = vi.hoisted(() => ({
  probed: [] as string[],
  /** Connections whose model list is refused (a wrong key). */
  listRefused: new Set<string>(),
  invoked: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  models: {} as Record<string, Array<{ id: string }>>,
  caps: {} as Record<string, Partial<ModelCapabilities>>,
  /** When set, ensureCapabilities waits for it (a slow capability fetch). */
  gate: null as Promise<void> | null,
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
    return cmd === "has_api_key" ? true : null;
  },
}));

function caps(model: string): ModelCapabilities {
  return {
    vision: false,
    tools: true,
    reasoningEfforts: [],
    reasoningDefaultOn: false,
    verbosity: false,
    contextTokens: 400_000,
    maxOutputTokens: null,
    sources: { vision: "catalog", tools: "catalog", reasoning: "catalog", context: "table" },
    ...h.caps[model],
  };
}

vi.mock("../../model/capabilities", () => ({
  DEFAULT_CONTEXT_TOKENS: 32_768,
  OLLAMA_MIN_CONTEXT: 16_384,
  // Ollama's capabilities are known only once a model is asked about.
  resolveCapabilities: (c: Connection, m: string) =>
    c.kind === "ollama"
      ? { ...caps(m), vision: false, sources: { ...caps(m).sources, vision: "default" } }
      : c.declared
        ? { ...caps(m), vision: c.declared.vision, sources: { ...caps(m).sources, vision: "declared" } }
        : caps(m),
  ensureCapabilities: async (c: Connection, m: string) => {
    if (h.gate) await h.gate;
    if (c.kind === "ollama") h.probed.push(m);
    return c.kind === "ollama" ? { ...caps(m), sources: { ...caps(m).sources, vision: "ollama" } } : caps(m);
  },
}));
vi.mock("../../model/discovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../model/discovery")>()),
  listModels: async (c: Connection) => {
    if (h.listRefused.has(c.id)) throw new Error("401 Unauthorized");
    return h.models[c.kind] ?? [];
  },
}));
vi.mock("../../model/connection-test", () => ({
  testConnection: async () => ({ tools: { ok: true, reply: "OK" } }),
  testImage: async () => "OK",
}));

const { __resetModelStoreForTests, getModelConfig, loadModelConfig, updateConnection } = await import("../../model/store");
const { saveKey } = await import("../../model/keys");
const { AssistantSettings } = await import("./AssistantSettings");

const OPENAI: Connection = { id: "c_openai1", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const COMPAT: Connection = { id: "c_compat1", kind: "openai-compatible", label: "Local", baseURL: "https://llm.example.com/v1" };

function seed(model = "gpt-5.4-mini"): ModelConfig {
  return {
    version: 1,
    connections: [OPENAI, COMPAT],
    roles: {
      assistant: { connection: OPENAI.id, model, reasoning: "auto", verbosity: "auto" },
      vision: null,
      quick: null,
    },
  };
}

async function mount(model?: string) {
  __resetModelStoreForTests(seed(model));
  await loadModelConfig();
  const onReindexDoc = vi.fn();
  const view = render(<AssistantSettings onReindexDoc={onReindexDoc} />);
  // Key states arrive from the OS store after the first render.
  await screen.findAllByText(/settings\.keyState\.stored/);
  return { ...view, onReindexDoc };
}

beforeEach(() => {
  h.invoked = [];
  h.probed = [];
  h.listRefused.clear();
  h.gate = null;
  h.models = {
    openai: [{ id: "gpt-5.4-mini" }, { id: "gpt-4o" }, { id: "text-only" }],
  };
  h.caps = {
    "gpt-5.4-mini": { reasoningEfforts: ["low", "medium", "high"] },
    "gpt-4o": { vision: true },
    "text-only": { tools: false },
  };
});
afterEach(cleanup);

/** The Assistant row's Change also shows the Scans and Quick tasks rows (47.0). */
function openRoles() {
  fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
}

describe("roles", () => {
  it("shows each role as connection · model, and the scan role falls back in words", async () => {
    await mount();
    expect(screen.getByText("OpenAI · gpt-5.4-mini")).toBeTruthy();
    // 47.0: folded into one line under the assistant until the roles are changed.
    expect(screen.getByText("settings.otherRolesLine(settings.visionLocalOnly,settings.quickSameAsAssistant)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "settings.changeRole(settings.roleVision)" })).toBeNull();
    openRoles();
    expect(screen.queryByText(/^settings\.otherRolesLine/)).toBeNull();
    expect(screen.getByText("settings.visionLocalOnly")).toBeTruthy();
    expect(screen.getByText("settings.quickSameAsAssistant")).toBeTruthy();
    // What it can do in the reader's words; where that was learnt, for who asks (59.0).
    expect(screen.getByText(/^settings\.capPages\(\d+\)|settings\.capPages/).title).toMatch(/settings\.source\.catalog/);
  });

  it("disables models the scan role cannot use, with the reason, and saves a usable pick", async () => {
    const { onReindexDoc } = await mount();
    openRoles();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleVision)" }));
    const list = await screen.findByRole("list", { name: "settings.modelsOf(OpenAI)" });

    const blind = within(list).getByRole("button", { name: /gpt-5\.4-mini/ }) as HTMLButtonElement;
    expect(blind.disabled).toBe(true);
    expect(document.getElementById(blind.getAttribute("aria-describedby")!)?.textContent).toBe("settings.unusable.noVision");

    const seeing = within(list).getByRole("button", { name: /gpt-4o/ }) as HTMLButtonElement;
    expect(seeing.disabled).toBe(false);
    fireEvent.click(seeing);
    await waitFor(() => expect(getModelConfig().roles.vision).toEqual({ connection: OPENAI.id, model: "gpt-4o" }));
    expect(onReindexDoc).toHaveBeenCalled();
  });

  it("disables models without tools for the assistant", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
    const list = await screen.findByRole("list", { name: "settings.modelsOf(OpenAI)" });
    const noTools = within(list).getByRole("button", { name: /text-only/ }) as HTMLButtonElement;
    expect(noTools.disabled).toBe(true);
    expect(noTools.textContent).toContain("settings.unusable.noTools");
    // The assistant has no "not set" choice; scans and quick tasks do.
    expect(screen.queryByRole("button", { name: "settings.visionNone" })).toBeNull();
  });

  it("asks Ollama about models past the first 40 as a search shows them, instead of disabling them on defaults", async () => {
    const OLLAMA: Connection = { id: "c_ollama1", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" };
    h.models.ollama = Array.from({ length: 45 }, (_, i) => ({ id: i === 44 ? "late-vl" : `text-${i}` }));
    h.caps = { ...h.caps, "late-vl": { vision: true } };
    __resetModelStoreForTests({ ...seed(), connections: [OPENAI, COMPAT, OLLAMA] });
    await loadModelConfig();
    render(<AssistantSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleVision)" }));
    fireEvent.change(screen.getByLabelText("settings.connectionLabel"), { target: { value: OLLAMA.id } });
    const list = await screen.findByRole("list", { name: "settings.modelsOf(Ollama)" });
    // The first pass asks about 40; the rest are asked about once shown.
    await waitFor(() => expect(h.probed).toContain("late-vl"));
    await waitFor(() => expect((within(list).getByRole("button", { name: /late-vl/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(new Set(h.probed).size).toBe(45);
  });

  it("re-reads what the models can do when the connection's declared capabilities are saved while the picker is open", async () => {
    h.models["openai-compatible"] = [{ id: "lab-vl" }];
    await mount();
    openRoles();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleVision)" }));
    fireEvent.change(screen.getByLabelText("settings.connectionLabel"), { target: { value: COMPAT.id } });
    const list = await screen.findByRole("list", { name: "settings.modelsOf(Local)" });
    const row = () => within(list).getByRole("button", { name: /lab-vl/ }) as HTMLButtonElement;
    await waitFor(() => expect(row().disabled).toBe(true));
    await updateConnection(COMPAT.id, { declared: { vision: true, tools: true, contextTokens: 32_768, reasoningEfforts: [] } });
    await waitFor(() => expect(row().disabled).toBe(false));
  });

  it("lists the models again once a key is saved for a connection whose list was refused", async () => {
    h.models["openai-compatible"] = [{ id: "lab-chat" }];
    h.listRefused.add(COMPAT.id);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
    fireEvent.change(screen.getByLabelText("settings.connectionLabel"), { target: { value: COMPAT.id } });
    await waitFor(() => expect(screen.queryByRole("button", { name: /lab-chat/ })).toBeNull());
    h.listRefused.delete(COMPAT.id);
    await saveKey(COMPAT, "sk-right");
    const list = await screen.findByRole("list", { name: "settings.modelsOf(Local)" });
    expect(within(list).getByRole("button", { name: /lab-chat/ })).toBeTruthy();
  });

  it("offers 'same as assistant' for quick tasks, which clears the role", async () => {
    __resetModelStoreForTests({ ...seed(), roles: { ...seed().roles, quick: { connection: OPENAI.id, model: "gpt-4o" } } });
    await loadModelConfig();
    render(<AssistantSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleQuick)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.quickNone" }));
    await waitFor(() => expect(getModelConfig().roles.quick).toBeNull());
  });

  it("can switch scans off, which the row then says, and back to 'same as the assistant'", async () => {
    const { onReindexDoc } = await mount();
    openRoles();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleVision)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.visionOff" }));
    await waitFor(() => expect(getModelConfig().roles.vision).toBe("off"));
    expect(onReindexDoc).toHaveBeenCalled();
    expect(screen.getByText("settings.otherRolesLine(settings.visionOff,settings.quickSameAsAssistant)")).toBeTruthy();

    openRoles();
    fireEvent.click(screen.getByRole("button", { name: "settings.changeRole(settings.roleVision)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.visionNone" }));
    await waitFor(() => expect(getModelConfig().roles.vision).toBeNull());
  });
});

describe("assistant options", () => {
  it("offers Automatic plus exactly the model's thinking levels, and saves the choice", async () => {
    await mount();
    const group = await screen.findByRole("group", { name: "settings.thinking" });
    const labels = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["settings.automatic", "settings.effort.low", "settings.effort.medium", "settings.effort.high"]);
    fireEvent.click(within(group).getByRole("button", { name: "settings.effort.high" }));
    await waitFor(() => expect(getModelConfig().roles.assistant?.reasoning).toBe("high"));
  });

  it("hides the thinking control for a model with no levels", async () => {
    await mount("gpt-4o");
    expect(screen.queryByRole("group", { name: "settings.thinking" })).toBeNull();
  });

  it("has no answer length control, and a new assistant model that takes one keeps the stored length (47.0)", async () => {
    h.caps["gpt-5.4-mini"] = { ...h.caps["gpt-5.4-mini"], verbosity: true };
    h.caps["gpt-4o"] = { ...h.caps["gpt-4o"], verbosity: true };
    __resetModelStoreForTests({
      ...seed(),
      roles: { ...seed().roles, assistant: { ...seed().roles.assistant!, verbosity: "low" } },
    });
    await loadModelConfig();
    render(<AssistantSettings />);
    expect(screen.queryByRole("group", { name: "settings.answerLength" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
    const list = await screen.findByRole("list", { name: "settings.modelsOf(OpenAI)" });
    fireEvent.click(within(list).getByRole("button", { name: /gpt-4o/ }));
    await waitFor(() => expect(getModelConfig().roles.assistant?.model).toBe("gpt-4o"));
    expect(getModelConfig().roles.assistant?.verbosity).toBe("low");
  });

  it("keeps the stored length through a model that does not take one: gpt-5.4-mini → gpt-4o → gpt-5.4-mini stays low", async () => {
    h.caps["gpt-5.4-mini"] = { ...h.caps["gpt-5.4-mini"], verbosity: true };
    // gpt-4o takes no answer length (verbosity: false by default).
    __resetModelStoreForTests({
      ...seed(),
      roles: { ...seed().roles, assistant: { ...seed().roles.assistant!, verbosity: "low" } },
    });
    await loadModelConfig();
    render(<AssistantSettings />);
    for (const model of ["gpt-4o", "gpt-5.4-mini"]) {
      fireEvent.click(await screen.findByRole("button", { name: "settings.changeRole(settings.roleAssistant)" }));
      const list = await screen.findByRole("list", { name: "settings.modelsOf(OpenAI)" });
      fireEvent.click(within(list).getByRole("button", { name: new RegExp(`^${model}`) }));
      await waitFor(() => expect(getModelConfig().roles.assistant?.model).toBe(model));
      expect(getModelConfig().roles.assistant?.verbosity).toBe("low");
    }
  });

  it("keeps a thinking level chosen while the new model's capabilities were being fetched", async () => {
    h.caps["gpt-5.4-nano"] = { reasoningEfforts: ["low", "medium", "high"] };
    h.models.openai!.push({ id: "gpt-5.4-nano" });
    await mount();
    let release!: () => void;
    h.gate = new Promise<void>((r) => (release = r));
    openRoles();
    const list = await screen.findByRole("list", { name: "settings.modelsOf(OpenAI)" });
    fireEvent.click(within(list).getByRole("button", { name: /^gpt-5\.4-nano/ }));
    // The pick waits on the capability fetch; the reader picks a level meanwhile.
    const { setAssistantOptions } = await import("../../model/store");
    await act(async () => {
      await setAssistantOptions({ reasoning: "high" });
    });
    expect(getModelConfig().roles.assistant?.reasoning).toBe("high");
    await act(async () => {
      release();
    });
    await waitFor(() => expect(getModelConfig().roles.assistant?.model).toBe("gpt-5.4-nano"));
    expect(getModelConfig().roles.assistant?.reasoning).toBe("high");
  });
});

describe("connections", () => {
  it("lists each connection with its address and key state", async () => {
    await mount();
    expect(screen.getByText("https://api.openai.com/v1 · settings.keyState.stored")).toBeTruthy();
    expect(screen.getByText("https://llm.example.com/v1 · settings.keyState.stored")).toBeTruthy();
  });

  it("changes nothing until Save, warns that another origin needs the key again, and forgets it on save", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.editConnection(OpenAI)" }));
    // Opening changes nothing.
    expect(getModelConfig()).toEqual(seed());

    fireEvent.change(screen.getByLabelText("settings.baseUrl"), { target: { value: "https://proxy.example.com/v1" } });
    expect(screen.getByText("settings.originChangeWarning(https://api.openai.com)")).toBeTruthy();
    expect(getModelConfig().connections[0]!.baseURL).toBe(OPENAI.baseURL);
    expect(h.invoked.some((c) => c.cmd === "delete_api_key")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "settings.save" }));
    await waitFor(() => expect(getModelConfig().connections[0]!.baseURL).toBe("https://proxy.example.com/v1"));
    await waitFor(() => expect(h.invoked).toContainEqual({ cmd: "delete_api_key", args: { connection: OPENAI.id } }));
  });

  it("does not warn when the address stays on the same origin", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.editConnection(OpenAI)" }));
    fireEvent.change(screen.getByLabelText("settings.baseUrl"), { target: { value: "https://api.openai.com/v2" } });
    expect(screen.queryByText(/settings\.originChangeWarning/)).toBeNull();
  });

  it("removes a connection after confirming, and clears the roles on it", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.editConnection(OpenAI)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.remove" }));
    expect(screen.getByText("settings.removeConfirmRoles(OpenAI,settings.roleAssistant)")).toBeTruthy();
    expect(getModelConfig().connections).toHaveLength(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "settings.remove" }));
    });
    await waitFor(() => expect(getModelConfig().connections.map((c) => c.id)).toEqual([COMPAT.id]));
    expect(getModelConfig().roles.assistant).toBeNull();
  });

  it("refuses an Authorization header and saves declared capabilities for an OpenAI-compatible address", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "settings.editConnection(Local)" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.headerAdd" }));
    fireEvent.change(screen.getByLabelText("settings.headerName"), { target: { value: "Authorization" } });
    expect(screen.getByText("settings.headerNoAuth")).toBeTruthy();
    const save = screen.getByRole("button", { name: "settings.save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("settings.headerName"), { target: { value: "X-Team" } });
    fireEvent.change(screen.getByLabelText("settings.headerValue"), { target: { value: "reading" } });
    fireEvent.click(screen.getByLabelText("settings.capVision"));
    fireEvent.click(within(screen.getByRole("group", { name: "settings.reasoningLevels" })).getByRole("button", { name: "settings.effort.high" }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(getModelConfig().connections[1]).toEqual({
        ...COMPAT,
        headers: { "X-Team": "reading" },
        declared: { vision: true, tools: true, contextTokens: 32_768, reasoningEfforts: ["high"] },
      }),
    );
  });

  it("shows the session-only key notice when a key lives in memory only", async () => {
    __resetModelStoreForTests(seed());
    await loadModelConfig();
    render(<AssistantSettings sessionOnlyKeys />);
    expect(screen.getByText("settings.sessionKeyNotice")).toBeTruthy();
  });
});
