// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import en from "../i18n/locales/en.json";
import zh from "../i18n/locales/zh-CN.json";

/**
 * An error on screen follows a language switch. The transport words a stream
 * error once (the SDK keeps only that text as chat.error) and a timeout notice
 * was worded when it happened; both stayed in the old language.
 */

type Catalog = Record<string, unknown>;
function tOf(catalog: Catalog) {
  return (key: string) => {
    const v = key.split(".").reduce<unknown>((o, k) => (o as Catalog | undefined)?.[k], catalog);
    return typeof v === "string" ? v : key;
  };
}

const h = vi.hoisted(() => ({
  t: (k: string) => k,
  transportOptions: null as { onError: (e: unknown) => string } | null,
  chatOptions: null as Record<string, unknown> | null,
  messages: [] as UIMessage[],
  error: undefined as Error | undefined,
  timedOut: false,
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: Record<string, unknown>) => {
    h.chatOptions = options;
    return {
      messages: h.messages,
      status: "ready",
      error: h.error,
      sendMessage: async () => {},
      stop: () => {},
      setMessages: (updater: unknown) => {
        h.messages =
          typeof updater === "function"
            ? (updater as (p: UIMessage[]) => UIMessage[])(h.messages)
            : (updater as UIMessage[]);
      },
      clearError: () => {
        h.error = undefined;
      },
    };
  },
}));
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    constructor(options: { onError: (e: unknown) => string }) {
      h.transportOptions = options;
    }
  },
}));
vi.mock("../model/roles", () => ({
  ensureRole: async () => ({
    role: "assistant",
    connection: { id: "c_test0001", kind: "ollama", label: "Test", baseURL: "http://localhost:11434/v1" },
    model: "test-model",
    capabilities: { vision: true, tools: true, contextTokens: 32768, efforts: [], verbosity: false, sources: {} },
  }),
  assistantBlock: () => null,
}));
vi.mock("../lib/agent-view-context", () => ({
  beginAgentMessage: () => {},
  rollbackAgentMessage: () => {},
}));
vi.mock("../lib/agent-abort", () => ({
  clearAgentRunAbortSignal: () => {},
  consumeRunTimedOut: () => h.timedOut,
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: h.t }) }));
vi.mock("../lib/agent-steer", () => ({
  steerCurrentRun: () => null,
  reclaimUndeliveredNotes: () => [],
  emitReclaimedSteer: () => {},
}));
// formatAgentError (llm-errors) is the real module.

const { useDocAgent } = await import("./useDocAgent");

function mount() {
  const captured: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
  function Probe({ lang }: { lang: string }) {
    captured.current = useDocAgent("doc-a");
    return <span data-lang={lang} />;
  }
  const view = render(<Probe lang="en" />);
  return {
    agent: () => captured.current!,
    switchTo: (lang: "en" | "zh") => {
      h.t = tOf(lang === "en" ? en : zh);
      view.rerender(<Probe lang={lang} />);
    },
  };
}

beforeEach(() => {
  h.t = tOf(en);
  h.transportOptions = null;
  h.messages = [];
  h.error = undefined;
  h.timedOut = false;
});
afterEach(cleanup);

describe("errors follow a language switch", () => {
  it("a stream error worded by the transport is worded again in the new language", () => {
    const { agent, switchTo } = mount();
    const raw = Object.assign(new Error("Unauthorized"), { name: "AI_APICallError", statusCode: 401 });
    // What the SDK does: the transport's onError words it, chat.error keeps only that text.
    const worded = h.transportOptions!.onError(raw);
    expect(worded).toBe(en.llm.invalidApiKey);
    h.error = new Error(worded);
    switchTo("en");
    expect(agent().run.errorMessage).toBe(en.llm.invalidApiKey);
    switchTo("zh");
    expect(agent().run.errorMessage).toBe(zh.llm.invalidApiKey);
  });

  it("the timeout notice is worded again in the new language", async () => {
    const { agent, switchTo } = mount();
    await act(async () => {
      await agent().run.send({
        text: "q",
        path: "/docs/a.pdf",
        docName: "a.pdf",
        docKind: "pdf",
        viewingPage: 1,
        totalPages: 2,
      });
    });
    h.timedOut = true;
    const message = { id: "a1", role: "assistant", parts: [] } as unknown as UIMessage;
    act(() => {
      (h.chatOptions!.onFinish as (e: unknown) => void)({ message, isAbort: false, isError: false });
    });
    expect(agent().run.errorMessage).toBe(en.agent.timedOut);
    switchTo("zh");
    expect(agent().run.errorMessage).toBe(zh.agent.timedOut);
  });
});
