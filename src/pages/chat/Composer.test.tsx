// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

import { registerPreviewActions } from "../../lib/preview-actions";
const { Composer } = await import("./Composer");

const base = {
  busy: false,
  agentBusy: false,
  loading: false,
  hasApiKey: true,
  hasDocument: true,
  onStop: () => {},
  onConfigureApi: () => {},
};

function setup(overrides: Record<string, unknown> = {}) {
  const onSend = vi.fn(async () => true);
  const onDraftChange = vi.fn();
  const textareaRef = { current: null as HTMLTextAreaElement | null };
  const props = {
    draft: "what about risk?",
    onDraftChange,
    onSend,
    ...base,
    ...overrides,
    textareaRef,
  };
  const view = render(<Composer {...(props as Parameters<typeof Composer>[0])} />);
  const textarea = view.container.querySelector("textarea")!;
  return { view, textarea, onSend, onDraftChange };
}

const pressEnter = (textarea: HTMLElement) =>
  fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe("Composer", () => {
  it("sends on Enter and leaves Shift+Enter to the textarea", async () => {
    const { textarea, onSend } = setup();
    pressEnter(textarea);
    await vi.waitFor(() =>
      expect(onSend).toHaveBeenCalledWith("what about risk?"),
    );

    onSend.mockClear();
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("says nothing to send when the draft is blank", () => {
    const { view, textarea } = setup({ draft: "   " });
    expect((view.getByRole("button", { name: "agent.send" }) as HTMLButtonElement).disabled).toBe(true);
    pressEnter(textarea);
    expect(view.getByRole("button", { name: "agent.send" })).toBeTruthy();
  });

  it("turns Stop into Steer once the reader types during a run", () => {
    const onStop = vi.fn();
    const { view } = setup({ busy: true, draft: "", onStop });
    fireEvent.click(view.getByRole("button", { name: "agent.stop" }));
    expect(onStop).toHaveBeenCalled();
    // The button goes with the run: the keys stay in the box, and there Escape stops it too (60.0).
    expect(document.activeElement).toBe(view.container.querySelector("textarea"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);

    view.rerender(
      <Composer
        {...({
          draft: "page 40, not 4",
          onDraftChange: () => {},
          onSend: async () => true,
          ...base,
          busy: true,
          textareaRef: { current: null },
        } as Parameters<typeof Composer>[0])}
      />,
    );
    expect(view.getByRole("button", { name: "agent.steer" })).toBeTruthy();
  });

  it("says the keyboard line once and clears it when a send goes", async () => {
    const { view, textarea } = setup();
    expect(view.getByText("agent.hint")).toBeTruthy();
    pressEnter(textarea);
    await vi.waitFor(() => expect(view.queryByText("agent.hint")).toBeNull());
    expect(localStorage.getItem("pagewise.hint.composer")).toBe("1");
    // The room it had stays, and the box with it (56.0).
    expect(view.container.querySelector(".composer-hint")?.textContent).toBe("");
  });
});

describe("a quoted passage waits for the question (53.0)", () => {
  it("sends nothing on its own, idle or while an answer runs", async () => {
    const draft = "> Title passes on payment\n\n";
    const { view, textarea, onSend } = setup({ draft });
    expect(textarea.placeholder).toBe("agent.placeholderQuote");
    expect(view.container.querySelector<HTMLButtonElement>(".ask-send")!.disabled).toBe(true);
    pressEnter(textarea);
    view.unmount();
    const running = setup({ draft, busy: true, agentBusy: true });
    expect(running.view.container.querySelector(".ask-send")!.getAttribute("aria-label")).toBe("agent.stop");
    pressEnter(running.textarea);
    await Promise.resolve();
    expect(onSend).not.toHaveBeenCalled();
    expect(running.onSend).not.toHaveBeenCalled();
  });

  it("Escape takes it off, and a passage that was cut says how much of it goes along (55.0)", () => {
    const { view, textarea, onDraftChange } = setup({ draft: "> Title passes…\n> [Cut here: the first 13 of 90 characters selected.]\n\n" });
    expect(view.container.querySelector(".quote-chip-text")!.textContent).toBe("Title passes…");
    expect(view.container.querySelector(".quote-chip-cut")!.textContent).toBe("agent.quoteCut");
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onDraftChange).toHaveBeenCalledWith("");
  });

  it("Escape with words typed leaves the box for the page (56.0)", () => {
    const focus = vi.fn();
    registerPreviewActions({ prevPage: vi.fn(), nextPage: vi.fn(), goToPage: vi.fn(), focus });
    const { textarea, onDraftChange } = setup({ draft: "When?" });
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(onDraftChange).not.toHaveBeenCalled();
    registerPreviewActions(null);
  });
});
