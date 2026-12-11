// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

/**
 * Two things the reader saw (v31.2): the notice's × left a provider error on screen, and a
 * question torn down by a reload came back into the composer as if never sent.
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
vi.mock("../lib/agent-abort", () => ({ clearAgentRunAbortSignal: vi.fn(), consumeRunTimedOut: () => true }));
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

const assistant = (id: string, text: string): UIMessage =>
  ({ id, role: "assistant", parts: [{ type: "text", text }] }) as UIMessage;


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
  h.sendMessage = vi.fn(async (_payload?: unknown) => {});
  h.stop = vi.fn();
  h.steerQueued = "page 40, not 4";
  h.sendCalls.length = 0;
  h.contexts.length = 0;
});
afterEach(cleanup);

describe("dismissing an error (v31.2)", () => {
  it("clears an ordinary provider error (useChat sets chat.error, sendMessage resolves) when the reader presses x", async () => {
    // What the AI SDK does on a 401/429/network error: status=error, error set, no throw.
    h.sendMessage = vi.fn(async () => {
      const err = new Error("401 invalid api key");
      h.error = err;
      (h.chatOptions!.onError as (e: Error) => void)(err); // the SDK calls onError, then resolves
    });
    const { agent, switchTo } = mount();
    await act(async () => { await agent().run.send(OPTS); });
    expect(agent().run.errorMessage).toBeTruthy();
    act(() => agent().run.clearError());   // ChatNotices x / MarginAsk x
    switchTo("doc-a");                     // force a re-render so chat.error (now undefined) is re-read
    expect(h.error).toBeUndefined();       // chat.error really was cleared...
    expect(agent().run.errorMessage).toBeUndefined(); // ...but the notice is still there
  });
  it("clears a send error (thrown by the provider/transport) when the reader presses x", async () => {
    h.sendMessage = vi.fn(async () => { throw new Error("network down"); });
    const { agent } = mount();
    await act(async () => { await agent().run.send(OPTS); });
    expect(agent().run.errorMessage).toBeTruthy();
    act(() => agent().run.clearError());
    expect(agent().run.errorMessage).toBeUndefined();
  });
  it("clears the timed-out notice when the reader presses x", async () => {
    const { agent } = mount();
    await act(async () => { await agent().run.send(OPTS); });
    const onFinish = h.chatOptions!.onFinish as (e: unknown) => void;
    act(() => onFinish({ message: assistant("a1", "partial"), isAbort: true, isError: false }));
    expect(agent().run.error?.message).toBe("agent.timedOut");
    act(() => agent().run.clearError());
    expect(agent().run.error).toBeUndefined();
  });
});

const { useChatSend } = await import("./useChatSend");

describe("a sent question does not come back into the composer (v31.2)", () => {
  it("after the run is torn down by waitForIdle (doc switch / reload / failed open)", async () => {
    let finishStream!: () => void;
    h.sendMessage = vi.fn(() => new Promise<void>((r) => { finishStream = r; }));
    let draft = "what about risk?";
    const cap: { agent: Agent | null; send: ReturnType<typeof useChatSend>["send"] | null } = { agent: null, send: null };
    function Probe() {
      const agent = useDocAgent("doc-a");
      cap.agent = agent;
      cap.send = useChatSend({
        doc: { path: "/docs/a.pdf", name: "a.pdf", kind: "pdf", totalPages: 40 } as never,
        page: 3, agent, busy: false, chatLoading: false, interactionBusy: false,
        hasApiKey: true, onConfigureApi: () => {}, onComposerDraftChange: (v) => { draft = v; },
        readDraft: () => draft, stickToBottomRef: { current: true },
      }).send;
      return null;
    }
    render(<Probe />);
    let pending!: Promise<boolean>;
    await act(async () => { pending = cap.send!("what about risk?"); await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
    expect(h.sendCalls).toHaveLength(1); // the question went out
    expect(draft).toBe("");             // and left the composer
    // useWorkbench.switchDocument: `await agent.run.waitForIdle()` while it streams
    const idle = cap.agent!.run.waitForIdle();
    finishStream();
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await idle;
    expect(await pending).toBe(true);
    expect(draft).toBe("");
  });
});
