// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  MessageAssistantFooter: (props: {
    live?: boolean;
    canRegenerate?: boolean;
    onKeep?: (claim: string, pages: number[], source: { body: string; messageId: string }) => void;
    onKeepVerified?: (sentences: unknown[], messageId: string) => void;
    onRegenerate?: () => void;
  }) => (
    <div data-testid="footer">
      <span data-testid="live">{String(!!props.live)}</span>
      <button
        type="button"
        data-testid="keep"
        onClick={() => props.onKeep?.("a claim", [2], { body: "the answer", messageId: "a1" })}
      >
        keep
      </button>
      <button
        type="button"
        data-testid="keep-verified"
        onClick={() => props.onKeepVerified?.([{ claim: "c", page: 2, quote: "q" }], "a1")}
      >
        keep verified
      </button>
      <button type="button" data-testid="regen" onClick={() => props.onRegenerate?.()}>
        regen
      </button>
    </div>
  ),
}));

const { MessageRow } = await import("./MessageRow");
const { draftOf, setDraft, __resetDraftsForTests } = await import("../../lib/drafts");

const { buildDraftFromRecordPrompt } = await import("../../lib/playbooks");

const assistant: UIMessage = {
  id: "a1",
  role: "assistant",
  parts: [{ type: "text", text: "an answer" }],
} as UIMessage;
const question: UIMessage = {
  id: "u1",
  role: "user",
  parts: [{ type: "text", text: "what about risk?" }],
} as UIMessage;

const base = {
  live: false,
  settling: false,
  activity: null,
  canRegenerate: false,
  onRegenerate: () => {},
  readEditError: () => undefined,
  interactionBusy: false,
};

afterEach(() => {
  cleanup();
  __resetDraftsForTests();
});

describe("MessageRow", () => {
  it("draws an answer with its footer state and keeps the wiring", () => {
    const onKeep = vi.fn();
    const onKeepVerified = vi.fn();
    const onRegenerate = vi.fn();
    const view = render(
      <MessageRow
        {...base}
        message={assistant}
        live
        canRegenerate
        onKeep={onKeep}
        onKeepVerified={onKeepVerified}
        onRegenerate={onRegenerate}
      />,
    );
    expect(view.getByTestId("content").textContent).toBe("a1");
    expect(view.getByTestId("live").textContent).toBe("true");

    fireEvent.click(view.getByTestId("keep"));
    expect(onKeep).toHaveBeenCalledWith("a claim", [2], {
      body: "the answer",
      messageId: "a1",
    });
    fireEvent.click(view.getByTestId("keep-verified"));
    expect(onKeepVerified).toHaveBeenCalledWith([{ claim: "c", page: 2, quote: "q" }], "a1");
    fireEvent.click(view.getByTestId("regen"));
    expect(onRegenerate).toHaveBeenCalled();
  });

  it("offers no edit trigger without a handler, and one with it", () => {
    const view = render(<MessageRow {...base} message={question} />);
    expect(view.queryByText("agent.editMessage")).toBeNull();

    view.rerender(<MessageRow {...base} message={question} onEdit={vi.fn(async () => true)} />);
    expect(view.getByText("agent.editMessage")).toBeTruthy();
  });

  it("rewrites a question and closes the form when the resend goes", async () => {
    const onEdit = vi.fn(async () => true);
    const view = render(<MessageRow {...base} message={question} onEdit={onEdit} />);
    fireEvent.click(view.getByText("agent.editMessage"));
    const textarea = view.container.querySelector("textarea")!;
    expect((textarea as HTMLTextAreaElement).value).toBe("what about risk?");
    fireEvent.change(textarea, { target: { value: "what about cost?" } });
    fireEvent.submit(view.container.querySelector("form")!);
    await vi.waitFor(() =>
      expect(onEdit).toHaveBeenCalledWith("u1", "what about cost?"),
    );
    await vi.waitFor(() => expect(view.container.querySelector("textarea")).toBeNull());
  });

  it("offers no Edit of a checklist's instructions, which the reader did not write (59.0)", () => {
    const sent = { ...question, metadata: { task: { title: "Fees", items: [] } } } as UIMessage;
    expect(render(<MessageRow {...base} message={sent} onEdit={vi.fn()} />).queryByText("agent.editMessage")).toBeNull();
    cleanup();
    const old = { ...question, parts: [{ type: "text", text: buildDraftFromRecordPrompt("en") }] } as UIMessage;
    expect(render(<MessageRow {...base} message={old} onEdit={vi.fn()} />).queryByText("agent.editMessage")).toBeNull();
  });

  it("edits the question under its passage, which can be taken off (55.0)", async () => {
    const onEdit = vi.fn(async () => true);
    const asked = { ...question, parts: [{ type: "text", text: "> the clause\n\nwhat about risk?" }] } as typeof question;
    const view = render(<MessageRow {...base} message={asked} onEdit={onEdit} />);
    fireEvent.click(view.getByText("agent.editMessage"));
    const textarea = view.container.querySelector("textarea")!;
    expect(textarea.value).toBe("what about risk?");
    expect(view.container.querySelector(".quote-chip-text")!.textContent).toBe("the clause");
    fireEvent.change(textarea, { target: { value: "and cost?" } });
    fireEvent.submit(view.container.querySelector("form")!);
    await vi.waitFor(() => expect(onEdit).toHaveBeenCalledWith("u1", "> the clause\n\nand cost?"));
  });

  it("shows the provider's own error when the resend fails", async () => {
    const view = render(
      <MessageRow
        {...base}
        message={question}
        onEdit={vi.fn(async () => false)}
        readEditError={() => "the provider said no"}
      />,
    );
    fireEvent.click(view.getByText("agent.editMessage"));
    fireEvent.submit(view.container.querySelector("form")!);
    await vi.waitFor(() => expect(view.getByRole("alert").textContent).toBe("the provider said no"));
  });

  describe("a question being edited when its document is left (57.0)", () => {
    const at = { ...base, message: question, path: "/a.pdf" };
    const kept = () => draftOf("/a.pdf", "question", "u1");
    const field = (view: ReturnType<typeof render>) => view.container.querySelector("textarea");

    it("is open again with the words typed, and is not sent by itself", () => {
      const onEdit = vi.fn(async () => true);
      const first = render(<MessageRow {...at} onEdit={onEdit} />);
      fireEvent.click(first.getByText("agent.editMessage"));
      expect(kept()).toBeUndefined(); // nothing typed yet
      fireEvent.change(field(first)!, { target: { value: "what about co" } });
      first.unmount();
      const again = render(<MessageRow {...at} onEdit={onEdit} />);
      expect(field(again)!.value).toBe("what about co");
      expect(document.activeElement).not.toBe(field(again)); // the reader is reading
      expect(render(<MessageRow {...at} path="/b.pdf" onEdit={onEdit} />).container.querySelector("textarea")).toBeNull();
      expect(onEdit).not.toHaveBeenCalled();
    });

    it("typed back to what it was stays open, with nothing to keep", () => {
      setDraft("/a.pdf", "question", "what about", "u1");
      const view = render(<MessageRow {...at} onEdit={vi.fn(async () => true)} />);
      fireEvent.change(field(view)!, { target: { value: "what about risk?" } });
      expect([field(view)!.value, kept()]).toEqual(["what about risk?", undefined]);
    });

    it("is not kept once cancelled or sent, and is when it could not be", async () => {
      setDraft("/a.pdf", "question", "draft", "u1");
      let ok = true;
      const view = render(<MessageRow {...at} onEdit={vi.fn(async () => ok)} />);
      fireEvent.click(view.getByText("common.cancel"));
      expect([field(view), kept()]).toEqual([null, undefined]);
      for (ok of [true, false]) {
        fireEvent.click(view.getByText("agent.editMessage"));
        fireEvent.change(field(view)!, { target: { value: "again" } });
        fireEvent.submit(view.container.querySelector("form")!);
        await vi.waitFor(() => expect(kept()).toBe(ok ? undefined : "again"));
      }
      expect(field(view)!.value).toBe("again");
    });
  });

  it("refuses to resubmit while something is running", () => {
    const onEdit = vi.fn(async () => true);
    const view = render(
      <MessageRow {...base} message={question} onEdit={onEdit} interactionBusy />,
    );
    expect(view.queryByText("agent.editMessage")).toBeNull();
  });
});
