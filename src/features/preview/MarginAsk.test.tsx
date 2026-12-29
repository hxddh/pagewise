// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => ({ status: "located" }));
vi.mock("../../lib/citation-check", () => ({
  cachedCitationCheck: () => ({ status: check.status, page: 2, rects: [{ x: 1, y: 2, width: 3, height: 4 }] }),
  checkCitation: () => new Promise(() => {}),
  withClaim: (c: unknown) => c,
  subscribeChecks: () => () => {},
  checksEpoch: () => 0,
  checksRevision: () => 0,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const keep = vi.hoisted(() => ({ fn: vi.fn(async (..._args: unknown[]) => 1) }));
vi.mock("../../lib/keep-answer", async (orig) => ({ ...(await orig<object>()), keepAnswer: keep.fn }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MarginAsk, type MarginAskState } from "./MarginAsk";
import { experimental_createSteering } from "ai";
import { __resetRunSteeringForTests, closeRunSteering, openRunSteering, steerRun } from "../../lib/agent-steering";
import { registerPreviewActions } from "../../lib/preview-actions";
import { addFinding, keptFromMessage, removeFinding, __resetFindingStoreForTests } from "../../lib/finding-store";

afterEach(() => {
  cleanup();
  check.status = "located";
});

const REPLY = [
  'Revenue fell 5% 〔p2 "Revenue fell 5%"〕.',
  "",
  "- first point",
  "- second point",
  "",
  "| Year | Sales |",
  "| --- | --- |",
  "| 2024 | 12 |",
  "",
  "See page 4.",
].join("\n");

function mount(onRevealCitation = vi.fn(), onJump = vi.fn(), extra: Partial<MarginAskState> = {}) {
  const ask: MarginAskState = {
    draft: "",
    busy: false,
    focusNonce: 0,
    reply: { messageId: "a1", text: REPLY },
    onDraftChange: () => {},
    onSubmit: () => {},
    onStop: () => {},
    onRevealCitation,
    ...extra,
  };
  const view = render(<MarginAsk ask={ask} path="/doc.pdf" totalPages={9} onJump={onJump} />);
  return { card: view.container.querySelector(".margin-reply-text")!, onRevealCitation, onJump, view };
}

describe("the margin's answer keeps what the panel would show (v31.1)", () => {
  it("keeps lists and tables", () => {
    const { card } = mount();
    expect(card.querySelectorAll("li")).toHaveLength(2);
    expect(card.querySelector("table td")?.textContent).toBe("2024");
  });

  it("keeps the verified citation as a chip that lights its passage", () => {
    const { card, onRevealCitation } = mount();
    const chip = card.querySelector<HTMLButtonElement>("button.cite");
    expect(chip, "citation chip was stripped").not.toBeNull();
    fireEvent.click(chip!);
    expect(onRevealCitation).toHaveBeenCalledWith(2, [{ x: 1, y: 2, width: 3, height: 4 }], undefined);
  });

  it("turns a page reference into a jump", () => {
    const { card, onJump } = mount();
    card.querySelector<HTMLButtonElement>(".page-ref-link")?.click();
    expect(onJump).toHaveBeenCalledWith(4);
  });
});

describe("the margin as a place to ask (D6, P2, P4, P5)", () => {
  it("asks again here from a red chip, in its own input", () => {
    check.status = "unlocated";
    const onDraftChange = vi.fn();
    const { card } = mount(vi.fn(), vi.fn(), { onDraftChange });
    fireEvent.click(card.querySelector<HTMLButtonElement>("button.cite")!);
    expect(screen.getByText("cite.popover.search")).toBeTruthy();
    fireEvent.click(screen.getByText("cite.popover.ask"));
    expect(onDraftChange).toHaveBeenCalledWith("cite.popover.askPrompt");
  });

  it("shows the answer while it is written, announced only once it is done", () => {
    const { view } = mount(vi.fn(), vi.fn(), { busy: true, reply: { messageId: "a2", text: "Revenue fe" } });
    const card = view.container.querySelector(".margin-reply-card");
    expect(card?.textContent).toContain("Revenue fe");
    expect(card?.getAttribute("aria-live")).toBe("off");
  });

  it("shows no half-written citation, and no Thinking once there is text (54.0)", async () => {
    const half = 'Revenue fell 〔p2 "Reven';
    const { view } = mount(vi.fn(), vi.fn(), { busy: true, reply: { messageId: "a2", text: half, live: true } });
    const text = () => view.container.querySelector(".margin-reply-text")!.textContent;
    await vi.waitFor(() => expect(text()).toContain("Revenue fell"));
    await new Promise((r) => setTimeout(r, 200));
    expect(text()).not.toContain("〔");
    expect(view.container.querySelector(".margin-ask-status")).toBeNull();
    cleanup();
    // Before the first word it says so; a tool at work is named beside the text.
    expect(mount(vi.fn(), vi.fn(), { busy: true, reply: null }).view.container.querySelector(".margin-ask-status")?.textContent).toBe("agent.thinking");
    cleanup();
    const reading = mount(vi.fn(), vi.fn(), { busy: true, progress: "Reading page 4", reply: { messageId: "a2", text: "So far", live: true } });
    expect(reading.view.container.querySelector(".margin-ask-status")?.textContent).toBe("Reading page 4");
  });

  it("keeps the question a run failed on, and asks it again (54.0)", () => {
    const onRetry = vi.fn();
    const failed = { reply: null, errorMessage: "No answer.", failedQuestion: "> a passage\n\nWhat is the fee?", onRetry };
    const { view } = mount(vi.fn(), vi.fn(), failed);
    expect(view.container.querySelector(".margin-ask-notice-question")?.textContent).toBe("What is the fee?");
    fireEvent.click(screen.getByRole("button", { name: "agent.retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    cleanup();
    // One that never went is back in the bar: Retry would ask the question before it.
    mount(vi.fn(), vi.fn(), { ...failed, draft: "And the term?" });
    expect(screen.queryByRole("button", { name: "agent.retry" })).toBeNull();
  });

  it("offers this page's first suggested question as its prompt", () => {
    const { view } = mount(vi.fn(), vi.fn(), { reply: null, placeholder: "What does page 3 say?" });
    expect(view.container.querySelector("textarea")?.getAttribute("placeholder")).toBe("What does page 3 say?");
  });

  it("sends on Enter and keeps Shift+Enter for a new line", () => {
    const onSubmit = vi.fn();
    const { view } = mount(vi.fn(), vi.fn(), { draft: "why?", onSubmit });
    const input = view.container.querySelector("textarea")!;
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("why?");
  });
});

describe("Keep in the margin (v32)", () => {
  it("keeps the margin's answer without leaving the margin", async () => {
    __resetFindingStoreForTests();
    keep.fn.mockImplementationOnce(async (path, _n, id) => {
      addFinding(path as string, { pages: [2], claim: "Revenue fell 5%", stamp: "", author: "reader", source: { messageId: id as string } });
      return 1;
    });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "record.keepShort" }));
    expect(keep.fn).toHaveBeenCalledWith("/doc.pdf", 9, "a1", REPLY, undefined);
    expect(await screen.findByRole("button", { name: "record.keptShort" })).toBeTruthy();
  });

  it("follows the record: kept elsewhere shows Kept, deleted in the Record offers Keep again (v34)", async () => {
    __resetFindingStoreForTests();
    mount();
    expect(screen.getByRole("button", { name: "record.keepShort" })).toBeTruthy();
    act(() => {
      addFinding("/doc.pdf", { pages: [2], claim: "Kept from the panel", stamp: "", author: "reader", source: { messageId: "a1" } });
    });
    expect(screen.getByRole("button", { name: "record.keptShort" })).toBeTruthy();
    act(() => {
      for (const f of keptFromMessage("/doc.pdf", "a1")) removeFinding("/doc.pdf", f.id);
    });
    expect(screen.getByRole("button", { name: "record.keepShort" })).toBeTruthy();
  });

  it("offers no Keep while the answer is still being written", () => {
    mount(vi.fn(), vi.fn(), { busy: true });
    expect(screen.queryByRole("button", { name: "record.keepShort" })).toBeNull();
  });
});

describe("the page gives way to the margin's answer (45.0)", () => {
  it("leaves room after the last page for as far as the card reaches into the canvas", () => {
    const wrap = document.createElement("div");
    wrap.className = "preview-canvas-wrap";
    document.body.appendChild(wrap);
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this === wrap ? rect(0, 900) : rect(640, 876)) as DOMRect;
    });
    const view = render(
      <MarginAsk
        ask={{ draft: "", busy: false, focusNonce: 0, onDraftChange: () => {}, onSubmit: () => {}, onStop: () => {}, onRevealCitation: vi.fn() }}
        path="/doc.pdf"
        totalPages={9}
        onJump={() => {}}
      />,
      { container: wrap },
    );
    expect(wrap.style.getPropertyValue("--margin-ask-clearance")).toBe("260px");
    view.unmount();
    expect(wrap.style.getPropertyValue("--margin-ask-clearance")).toBe("");
    spy.mockRestore();
    wrap.remove();
  });
});

describe("a quoted passage waits for the question (53.0)", () => {
  const QUOTE = "> Title passes on payment\n\n";
  function ask(draft: string, busy = false) {
    const onSubmit = vi.fn();
    const { view } = mount(vi.fn(), vi.fn(), { draft, busy, onSubmit, reply: null, placeholder: "Summarize this page" } as Partial<MarginAskState>);
    const input = view.container.querySelector("textarea")!;
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(view.container.querySelector("form")!);
    return { view, input, onSubmit };
  }

  it("offers no other question, and sends nothing on its own", () => {
    const { view, input, onSubmit } = ask(QUOTE);
    expect(input.placeholder).toBe("agent.placeholderQuote");
    expect(view.container.querySelector<HTMLButtonElement>(".ask-send")!.disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not redirect a running answer with a passage alone", () => {
    const { view, onSubmit } = ask(QUOTE, true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(view.queryByText("agent.steer")).toBeNull();
  });

  it("Escape takes the passage off before a question is typed, and leaves a typed one alone (55.0)", () => {
    const onDraftChange = vi.fn();
    const box = (draft: string) => mount(vi.fn(), vi.fn(), { draft, onDraftChange, reply: null } as Partial<MarginAskState>).view.container.querySelector("textarea")!;
    fireEvent.keyDown(box(`${QUOTE}When?`), { key: "Escape" });
    expect(onDraftChange).not.toHaveBeenCalled();
    cleanup();
    fireEvent.keyDown(box(QUOTE), { key: "Escape" });
    expect(onDraftChange).toHaveBeenCalledWith("");
  });

  it("Escape then leaves the box, its draft in it (56.0)", () => {
    const focus = vi.fn();
    registerPreviewActions({ prevPage: vi.fn(), nextPage: vi.fn(), goToPage: vi.fn(), focus });
    const onDismissReply = vi.fn();
    const box = (extra: object) => mount(vi.fn(), vi.fn(), { onDismissReply, ...extra } as Partial<MarginAskState>).view.container.querySelector("textarea")!;
    expect(fireEvent.keyDown(box({ draft: QUOTE }), { key: "Escape" })).toBe(false);
    cleanup();
    fireEvent.keyDown(box({}), { key: "Escape" });
    expect(onDismissReply).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
    cleanup();
    fireEvent.keyDown(box({ draft: "When?" }), { key: "Escape" });
    expect(focus).toHaveBeenCalledTimes(1);
    registerPreviewActions(null);
  });

  it("sends the passage with the question", () => {
    const { onSubmit } = ask(`${QUOTE}When?`);
    expect(onSubmit).toHaveBeenLastCalledWith("> Title passes on payment\n\nWhen?");
  });
});

it("shows what the reader said to the run until the run has taken it (58.0)", () => {
  const steering = experimental_createSteering();
  openRunSteering(steering);
  const { view } = mount(vi.fn(), vi.fn(), { busy: true });
  act(() => void steerRun("only the third instalment"));
  expect(view.container.querySelector(".margin-ask-status")!.textContent).toContain("only the third instalment");
  act(() => closeRunSteering(steering));
  expect(view.container.textContent).not.toContain("only the third instalment");
  __resetRunSteeringForTests();
});
