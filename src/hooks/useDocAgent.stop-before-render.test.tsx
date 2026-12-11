// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

/**
 * Stop pressed right after Send, before React re-rendered: the button's onClick still
 * holds the render where status was "ready", so it only aborted the pending send and
 * the stream the SDK had already opened ran on.
 */

const h = vi.hoisted(() => ({
  /** The last options object `useChat` was constructed with, so its callbacks
   *  can be fired the way the SDK would fire them. */
  chatOptions: null as Record<string, unknown> | null,
  messages: [] as UIMessage[],
  status: "ready" as string,
  sendMessage: vi.fn(async (_payload?: unknown) => {}),
  stop: vi.fn(),
  error: undefined as Error | undefined,
  steerQueued: null as string | null,
  sendCalls: [] as unknown[],
  /** Every per-message context handed to the agent, newest last. */
  contexts: [] as unknown[],
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: Record<string, unknown>) => {
    h.chatOptions = options;
    return {
      messages: h.messages,
      status: h.status,
      error: h.error,
      sendMessage: async (payload: unknown) => {
        h.sendCalls.push(payload);
        return h.sendMessage(payload as never);
      },
      stop: h.stop,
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
  PagewiseChatTransport: class {},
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
vi.mock("../lib/llm-errors", () => ({
  formatAgentError: (e: unknown) => String(e),
}));
vi.mock("../lib/pdf", () => ({ capturePageFilePart: async () => null }));
vi.mock("../lib/agent-abort", () => ({ clearAgentRunAbortSignal: vi.fn(), consumeRunTimedOut: () => false }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../lib/agent-steer", () => ({
  steerCurrentRun: (_text: string) => h.steerQueued,
  reclaimUndeliveredNotes: () => [],
  emitReclaimedSteer: vi.fn(),
}));
vi.mock("../lib/agent-view-context", () => ({
  beginAgentMessage: (ctx: unknown) => h.contexts.push(ctx),
  rollbackAgentMessage: vi.fn(),
}));
// agent-send is the real module: it rethrows chat.error.

const { useDocAgent } = await import("./useDocAgent");

type Agent = ReturnType<typeof useDocAgent>;

function mount(chatId = "doc-a") {
  const captured: { current: Agent | null } = { current: null };
  function Probe({ id }: { id: string }) {
    captured.current = useDocAgent(id);
    return null;
  }
  const view = render(<Probe id={chatId} />);
  return {
    agent: () => captured.current!,
    switchTo: (id: string) => view.rerender(<Probe id={id} />),
  };
}


const OPTS = {
  text: "what about risk?",
  path: "/docs/a.pdf",
  docName: "a.pdf",
  docKind: "pdf" as const,
  viewingPage: 3,
  totalPages: 40,
};

beforeEach(() => {
  h.chatOptions = null;
  h.messages = [];
  h.status = "ready";
  h.error = undefined;
  h.stop = vi.fn();
});
afterEach(cleanup);

describe("Stop pressed right after send", () => {
  it("stops the chat stream once the question has been handed to useChat, even before re-render", async () => {
    let release!: () => void;
    h.sendMessage = vi.fn(async () => {
      h.status = "submitted"; // the SDK flips status synchronously; React has not re-rendered yet
      await new Promise<void>((r) => (release = r));
    });
    const { agent } = mount();
    const stale = agent();
    let sendDone!: Promise<boolean>;
    await act(async () => {
      sendDone = stale.run.send(OPTS);
      for (let i = 0; i < 20 && h.sendMessage.mock.calls.length === 0; i++) await Promise.resolve();
    });
    expect(h.sendMessage).toHaveBeenCalled();
    h.stop.mockClear(); // mount and send already called stop() as housekeeping
    // the Stop button's onClick still holds the render where status was "ready"
    stale.run.stop();
    expect(h.stop).toHaveBeenCalled();
    release();
    await act(async () => { await sendDone; });
  });
});
