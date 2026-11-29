// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/citation-check", () => ({
  cachedCitationCheck: () => ({ status: "located", page: 2, rects: [{ x: 1, y: 2, width: 3, height: 4 }] }),
  checkCitation: () => new Promise(() => {}),
  withClaim: (c: unknown) => c,
  subscribeChecks: () => () => {},
  checksEpoch: () => 0,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MarginAsk, type MarginAskState } from "./MarginAsk";

afterEach(cleanup);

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

function mount(onRevealCitation = vi.fn(), onJump = vi.fn()) {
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
  };
  const view = render(<MarginAsk ask={ask} path="/doc.pdf" totalPages={9} onJump={onJump} />);
  return { card: view.container.querySelector(".margin-reply-text")!, onRevealCitation, onJump };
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
