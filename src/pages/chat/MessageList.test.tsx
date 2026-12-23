// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

vi.mock("../../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));
vi.mock("../../components/MessageContent", () => ({
  MessageContent: ({ message }: { message: UIMessage }) => (
    <div data-testid="content">{message.id}</div>
  ),
}));
vi.mock("../../components/MessageAssistantFooter", () => ({
  MessageAssistantFooter: () => <div data-testid="footer" />,
}));

const { FIRST_TURNS, MessageList } = await import("./MessageList");

const user = (id: string): UIMessage =>
  ({ id, role: "user", parts: [{ type: "text", text: id }] }) as UIMessage;
const assistant = (id: string): UIMessage =>
  ({ id, role: "assistant", parts: [{ type: "text", text: id }] }) as UIMessage;

function setup(overrides: Record<string, unknown> = {}) {
  const listRef = { current: null as HTMLDivElement | null };
  const stickToBottomRef = { current: true };
  const props = {
    messages: [user("u1"), assistant("a1")],
    chatLoading: false,
    busy: false,
    agentBusy: false,
    settling: false,
    activity: null,
    interactionBusy: false,
    listRef,
    stickToBottomRef,
    reveal: null,
    canRegenerate: true,
    onRegenerate: () => {},
    readEditError: () => undefined,
    empty: <div data-testid="empty">nothing here</div>,
    ...overrides,
  };
  const view = render(<MessageList {...(props as Parameters<typeof MessageList>[0])} />);
  return { view, listRef };
}

beforeEach(() => {
  // jsdom does not implement scrollIntoView; the reveal path calls it.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("MessageList", () => {
  it("draws one row per turn, in order", () => {
    const { view } = setup();
    const rows = view.container.querySelectorAll(".message");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("data-message-id")).toBe("u1");
    expect(rows[1]!.getAttribute("data-message-id")).toBe("a1");
  });

  it("shows the empty state only when there is nothing to show and nothing loading", () => {
    const { view } = setup({ messages: [] });
    expect(view.getByTestId("empty")).toBeTruthy();
  });

  it("shows the history spinner while the transcript is being read", () => {
    const { view } = setup({ messages: [], chatLoading: true });
    expect(view.getByText("agent.loadingHistory")).toBeTruthy();
    expect(view.queryByTestId("empty")).toBeNull();
  });

  it("shows the in-progress line while a run has not written a turn yet", () => {
    const { view } = setup({ messages: [user("u1")], agentBusy: true, activity: "reading page 3" });
    expect(view.getByText("reading page 3")).toBeTruthy();
  });

  it("scrolls to and focuses the turn a record entry points back at", async () => {
    const { view } = setup({ reveal: { id: "u1", nonce: 1 } });
    const row = view.container.querySelector<HTMLElement>('[data-message-id="u1"]')!;
    await vi.waitFor(() => expect(document.activeElement).toBe(row));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});

describe("MessageList, a long conversation (46.0)", () => {
  const long = (turns: number) =>
    Array.from({ length: turns }, (_, i) => [user(`u${i + 1}`), assistant(`a${i + 1}`)]).flat();

  it("draws the newest turns first and the rest after a frame", async () => {
    vi.useFakeTimers();
    try {
      const { view } = setup({ messages: long(50) });
      const ids = () => [...view.container.querySelectorAll(".message")].map((r) => r.getAttribute("data-message-id"));
      expect(ids()).toHaveLength(FIRST_TURNS);
      expect(ids().at(-1)).toBe("a50");
      await act(() => vi.runAllTimersAsync());
      expect(ids()).toHaveLength(100);
      expect(ids()[0]).toBe("u1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws everything at once when the record points back at an older turn", async () => {
    const { view } = setup({ messages: long(50), reveal: { id: "u2", nonce: 1 } });
    await new Promise((r) => setTimeout(r, 0));
    expect(view.container.querySelectorAll(".message")).toHaveLength(100);
    expect(view.container.querySelector('[data-message-id="u2"]')).toBeTruthy();
  });
});

describe("a reveal is done once (#242)", () => {
  it("does not scroll back to it when the conversation grows", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    // jsdom has no Web Animations; new rows rise in with one (useFlipRows).
    Element.prototype.animate = vi.fn(() => ({ cancel: () => {} }) as unknown as Animation);
    const reveal = { id: "u1", nonce: 1 };
    const stickToBottomRef = { current: false };
    const { view, listRef } = setup({ messages: [user("u1"), assistant("a1")], reveal, stickToBottomRef });
    await new Promise((r) => setTimeout(r, 30));
    expect(scroll).toHaveBeenCalledTimes(1);
    view.rerender(
      <MessageList
        {...({
          messages: [user("u1"), assistant("a1"), user("u2"), assistant("a2")],
          chatLoading: false,
          busy: true,
          agentBusy: true,
          settling: false,
          activity: null,
          interactionBusy: true,
          listRef,
          stickToBottomRef,
          reveal,
          canRegenerate: true,
          onRegenerate: () => {},
          readEditError: () => undefined,
          empty: null,
        } as unknown as Parameters<typeof MessageList>[0])}
      />,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe("a reveal in a list drawn again (48.0)", () => {
  it("says when the turn has been shown, and draws every turn before it goes there", async () => {
    const onRevealed = vi.fn();
    const messages = Array.from({ length: 40 }, (_, i) => user(`u${i + 1}`));
    let drawnThen = 0;
    const { view } = setup({ messages, reveal: { id: "u38", nonce: 1 }, onRevealed });
    Element.prototype.scrollIntoView = vi.fn(() => {
      drawnThen = view.container.querySelectorAll(".message").length;
    });
    await vi.waitFor(() => expect(onRevealed).toHaveBeenCalledTimes(1));
    expect(drawnThen).toBe(40);
  });
});
