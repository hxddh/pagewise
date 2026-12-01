// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => ({ status: "located" }));
vi.mock("../../lib/citation-check", () => ({
  cachedCitationCheck: () => ({ status: check.status, page: 2, rects: [{ x: 1, y: 2, width: 3, height: 4 }] }),
  checkCitation: () => new Promise(() => {}),
  withClaim: (c: unknown) => c,
  subscribeChecks: () => () => {},
  checksEpoch: () => 0,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const keep = vi.hoisted(() => ({ fn: vi.fn(async () => 1) }));
vi.mock("../../lib/keep-answer", () => ({ keepAnswer: keep.fn }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MarginAsk, type MarginAskState } from "./MarginAsk";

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
    visible: true,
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
    mount();
    fireEvent.click(screen.getByRole("button", { name: "record.keepShort" }));
    expect(keep.fn).toHaveBeenCalledWith("/doc.pdf", 9, "a1", REPLY);
    expect(await screen.findByRole("button", { name: "record.keptShort" })).toBeTruthy();
  });

  it("offers no Keep while the answer is still being written", () => {
    mount(vi.fn(), vi.fn(), { busy: true });
    expect(screen.queryByRole("button", { name: "record.keepShort" })).toBeNull();
  });
});
