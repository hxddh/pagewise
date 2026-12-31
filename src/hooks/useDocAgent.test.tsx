// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

/**
 * The invariants `useDocAgent` holds, which until now only its comments claimed.
 *
 * This is the hook every message goes through — send, edit, regenerate, steer,
 * the optimistic user row and its rollback, persistence, and three generation
 * counters that keep a late chunk from one document out of the next one. 657
 * lines, and `src/hooks` had one test file for all 1,954 of its lines.
 *
 * That matters because of where the bugs have actually been found. Of the last
 * six I dug out, five were in `src/lib` — not because that is where bugs live,
 * but because that is where a test can show one. All three the reader reported
 * were in layers with no tests at all.
 *
 * So these are not coverage. Each one turns a promise written in a comment into
 * an assertion that fails when the promise is broken.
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
  runOpen: true,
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
vi.mock("../lib/agent-abort", () => ({ clearAgentRunAbortSignal: vi.fn() }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../lib/agent-steering", () => ({
  steerRun: (text: string) => (h.steerQueued = text, h.runOpen),
}));
vi.mock("../lib/agent-view-context", () => ({
  beginAgentMessage: (ctx: unknown) => h.contexts.push(ctx),
  rollbackAgentMessage: vi.fn(),
}));
vi.mock("../lib/agent-send", () => ({
  // The real one retries without the image on an image error. These tests are
  // about the hook's own bookkeeping, so it just forwards once.
  sendWithImageFallback: async (
    payload: unknown,
    send: (p: unknown) => Promise<void>,
  ) => {
    await send(payload);
  },
}));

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

const user = (id: string, text: string): UIMessage =>
  ({ id, role: "user", parts: [{ type: "text", text }] }) as UIMessage;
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

describe("steerRun (v33: the SDK's steering)", () => {
  it("hands the words to the open run and leaves the transcript to the SDK", () => {
    // The SDK records the note as a steering-message part where the run took it;
    // the app no longer writes it into the question that started the run.
    h.messages = [user("u1", "what about risk?"), assistant("a1", "reading…")];
    h.runOpen = true;
    const { agent } = mount();
    act(() => {
      expect(agent().run.steer("page 40, not 4")).toBe(true);
    });
    expect(h.steerQueued).toBe("page 40, not 4");
    expect(h.messages.find((m) => m.id === "u1")!.parts).toHaveLength(1);
  });

  it("says no when no run is open to take it", () => {
    h.messages = [user("u1", "what about risk?")];
    h.runOpen = false;
    const { agent } = mount();
    act(() => {
      expect(agent().run.steer("one too many")).toBe(false);
    });
    expect(h.messages[0]!.parts).toHaveLength(1);
  });
});

describe("switching documents", () => {
  it("stops whatever the previous document was doing", () => {
    const { switchTo } = mount("doc-a");
    h.stop.mockClear();
    switchTo("doc-b");
    expect(h.stop).toHaveBeenCalled();
  });

  it("shows the step in flight, read from the answer being written (v33)", () => {
    // One record of a run's work: the progress line is the running tool part's, not a separate event bus.
    h.status = "streaming";
    h.messages = [
      user("u1", "q"),
      { id: "a1", role: "assistant", parts: [
        { type: "tool-read", toolCallId: "r1", state: "output-available", input: { pages: 2 }, output: { pages: [] } },
        { type: "tool-search", toolCallId: "s1", state: "input-available", input: { query: "fee" } },
      ] } as never,
    ];
    const { agent } = mount();
    expect(agent().run.progress).toBe("agent.activitySearch");
    // Tools of one step run together: the later one finishing first leaves the earlier one shown (Codex on #213).
    h.messages = [
      user("u1", "q"),
      { id: "a1", role: "assistant", parts: [
        { type: "tool-read", toolCallId: "r1", state: "input-available", input: { pages: 2 } },
        { type: "tool-search", toolCallId: "s1", state: "output-available", input: { query: "fee" }, output: { hits: [] } },
      ] } as never,
    ];
    const parallel = mount();
    expect(parallel.agent().run.progress).toBe("agent.activityReadRange");
    h.status = "ready";
    const ready = mount();
    expect(ready.agent().run.progress).toBeNull();
  });
});

describe("refusing to start a second run", () => {
  it("will not send while one is streaming", async () => {
    h.status = "streaming";
    const { agent } = mount();
    let result: boolean | undefined;
    await act(async () => {
      result = await agent().run.send(OPTS);
    });
    expect(result).toBe(false);
    expect(h.sendCalls).toHaveLength(0);
  });

  it("will not edit a message while one is streaming", async () => {
    h.status = "streaming";
    h.messages = [user("u1", "q")];
    const { agent } = mount();
    let result: boolean | undefined;
    await act(async () => {
      result = await agent().run.edit("u1", OPTS);
    });
    expect(result).toBe(false);
    expect(h.sendCalls).toHaveLength(0);
  });
});

describe("regenerate", () => {
  it("re-asks the last question rather than an empty one", async () => {
    h.messages = [user("u1", "what about risk?"), assistant("a1", "an answer")];
    const { agent } = mount();
    await act(async () => {
      await agent().run.regenerate(OPTS);
    });
    expect(h.sendCalls).toHaveLength(1);
    expect(h.sendCalls[0]).toMatchObject({ messageId: "u1" });
  });

  it("asks again with what the reader said while the answer was written (Codex on #210)", async () => {
    h.messages = [
      user("u1", "what does page 4 say?"),
      { id: "a1", role: "assistant", parts: [
        { type: "steering-message", id: "s1", parts: [{ type: "text", text: "page 40, not 4" }] },
        { type: "text", text: "Page 40 says…" },
      ] } as never,
    ];
    const { agent } = mount();
    await act(async () => {
      await agent().run.regenerate(OPTS);
    });
    expect(h.sendCalls[0]).toMatchObject({ messageId: "u1", text: "what does page 4 say?\n\npage 40, not 4" });
  });

  it("sends a checklist's name and items with its instructions, and again when it is asked again (59.0)", async () => {
    const task = { title: "Fees", items: [{ key: "Late fee", label: "How much" }] };
    const { agent } = mount();
    await act(async () => {
      await agent().run.send({ ...OPTS, text: "instructions", task });
    });
    expect(h.sendCalls[0]).toMatchObject({ text: "instructions", metadata: { task } });
    cleanup();
    const said = { type: "steering-message", id: "s1", parts: [{ type: "text", text: "page 40, not 4" }] };
    h.messages = [{ ...user("u1", "instructions"), metadata: { task } } as never, { id: "a1", role: "assistant", parts: [said] } as never];
    const again = mount();
    await act(async () => {
      await again.agent().run.regenerate(OPTS);
    });
    expect(h.sendCalls.at(-1)).toMatchObject({ text: "instructions\n\npage 40, not 4", metadata: { task: { ...task, said: "page 40, not 4" } } });
  });

  it("asks again about the page and the words it was first asked about (52.0)", async () => {
    const selection = { kind: "text", page: 38, text: "the client must wait" };
    h.messages = [{ ...user("u1", "explain this"), metadata: { asked: { page: 38, selection } } } as never, assistant("a1", "an answer")];
    const { agent } = mount();
    await act(async () => {
      await agent().run.regenerate({ ...OPTS, viewingPage: 120 });
    });
    expect(h.contexts.at(-1)).toMatchObject({ viewingPage: 38, selection });
    expect(h.sendCalls[0]).toMatchObject({ metadata: { asked: { page: 38, selection } } });
  });

  it("a passage taken off the question as it is edited is not told again (55.0)", async () => {
    const selection = { kind: "text", page: 38, text: "the client must wait" };
    h.messages = [{ ...user("u1", "> the client must wait\n\nexplain this"), metadata: { asked: { page: 38, selection } } } as never, assistant("a1", "an answer")];
    const { agent } = mount();
    await act(async () => {
      await agent().run.regenerate(OPTS);
    });
    expect(h.contexts.at(-1)).toMatchObject({ selection });
    await act(async () => {
      await agent().run.edit("u1", { ...OPTS, text: "what is this document?" });
    });
    expect(h.contexts.at(-1)).not.toHaveProperty("selection.text");
  });

  it("refuses when there is no question to re-ask", async () => {
    h.messages = [];
    const { agent } = mount();
    let result: boolean | undefined;
    await act(async () => {
      result = await agent().run.regenerate(OPTS);
    });
    expect(result).toBe(false);
    expect(h.sendCalls).toHaveLength(0);
  });

  it("refuses when the last question is only whitespace", async () => {
    h.messages = [user("u1", "   ")];
    const { agent } = mount();
    let result: boolean | undefined;
    await act(async () => {
      result = await agent().run.regenerate(OPTS);
    });
    expect(result).toBe(false);
  });

  it("cuts the stale answer off before re-asking", async () => {
    // The old assistant turn has to go, or the regenerated one lands beneath a
    // reply to the same question.
    h.messages = [
      user("u1", "what about risk?"),
      assistant("a1", "the answer being replaced"),
    ];
    const { agent } = mount();
    let asking: string[] = [];
    h.sendMessage.mockImplementationOnce(async () => {
      asking = h.messages.map((m) => m.id);
      h.messages = [...h.messages, assistant("a2", "the new answer")];
    });
    await act(async () => {
      await agent().run.regenerate(OPTS);
    });
    expect(asking).toEqual(["u1"]);
    expect(h.messages.map((m) => m.id)).toEqual(["u1", "a2"]);
  });
});
