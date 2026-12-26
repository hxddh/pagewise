// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { TextItemRect } from "../../lib/types";

let pages: Record<number, TextItemRect[]> = {};
vi.mock("../../lib/pdf", () => ({ pageTextItems: async (_p: string, page: number) => pages[page] ?? [] }));
vi.mock("../../lib/ocr/ocr-service", () => ({ ocrEnabled: () => false, ocrPage: async () => null }));
vi.mock("../../i18n", () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}(${Object.values(vars).join(",")})` : key),
    locale: "en",
  }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));

import { MessageRow } from "./MessageRow";
import { CitationContext } from "../../components/CitationChip";
import { clearCitationChecks } from "../../lib/citation-check";
import { clearFindingAnchors } from "../../lib/finding-anchors";
import type { UIMessage } from "ai";

const PATH = "/docs/contract.pdf";
const run = (text: string, y = 700): TextItemRect => ({ text, rect: { x: 72, y, width: 400, height: 12 } });

const ANSWER = '质保期为三十六个月〔p3 "最终验收合格之日起三十六个月"〕。维修由乙方负责〔p4 "乙方负责保修期内的维修"〕。';

function answer(withMetadata: boolean, text = ANSWER): UIMessage {
  return {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "step-start" },
      {
        type: "tool-read",
        toolCallId: "r",
        state: "output-available",
        input: { pages: [3, 4] },
        output: { pages: [{ page: 3, text: "最终验收合格之日起三十六个月" }, { page: 4, text: "乙方负责保修期内的维修" }] },
      },
      { type: "step-start" },
      { type: "text", text },
    ],
    ...(withMetadata ? { metadata: { startedAt: 1, finishedAt: 2 } } : {}),
  } as never;
}

function view(message: UIMessage) {
  return render(
    <CitationContext.Provider value={{ path: PATH, totalPages: 10, onReveal: () => {} }}>
      <MessageRow
        message={message}
        live={false}
        settling={false}
        activity={null}
        canRegenerate={false}
        onRegenerate={() => {}}
        readEditError={() => undefined}
        interactionBusy={false}
      />
    </CitationContext.Provider>,
  );
}

beforeEach(() => {
  pages = {
    3: [run("最终验收合格之日起三十六个月。")],
    4: [run("乙方负责保修期内的维修。")],
  };
  clearFindingAnchors();
  clearCitationChecks();
});
afterEach(cleanup);

/**
 * One row under a settled answer (46.0).
 *
 * 45.0 said each answer had one row under it, but three blocks still sat
 * between the answer and that row: the step that read the pages, a "Verify
 * citations (N)" bar, and the "Pages read" chips. They are the answer's
 * provenance, so they now live in its footer: the tally opens the citation
 * stepper, and the steps and pages are in "…".
 */
describe("under a settled answer", () => {
  it("is the footer's one row: no step line, verify bar or pages trail beside it", async () => {
    const { container } = view(answer(true));
    const body = container.querySelector(".message-parts")!;
    expect(body.querySelector(".tool-chip, .tool-fold-wrap")).toBeNull();
    expect(body.querySelector(".verify-strip")).toBeNull();
    expect(body.querySelector(".pages-read-trail")).toBeNull();
    // The footer is the only block after the answer's text.
    await waitFor(() => expect(container.querySelector(".citation-tally-toggle")).not.toBeNull());
    expect(container.querySelectorAll(".message-assistant-footer")).toHaveLength(1);
  });

  it("counts a passage quoted for two sentences as the two citations it is (54.0)", async () => {
    const { container } = view(answer(true, `${ANSWER}保修期内免费〔p4 "乙方负责保修期内的维修"〕。`));
    await waitFor(() => expect(container.querySelector(".citation-tally-toggle")?.getAttribute("aria-label")).toContain("cite.verifyStrip(3)"));
  });

  it("opens the citation stepper from the tally", async () => {
    const { container } = view(answer(true));
    const toggle = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>(".citation-tally-toggle");
      if (!el) throw new Error("no tally toggle");
      return el;
    });
    expect(container.querySelector(".verify-strip-card")).toBeNull();
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = function () { shown.push(this); };
    onTestFinished(() => void Reflect.deleteProperty(Element.prototype, "scrollIntoView"));
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Brought into view: under the last answer it opened below the fold (54.0).
    expect(shown.map((e) => e.className)).toContain("verify-strip-card");
    const card = container.querySelector(".verify-strip-card")!;
    expect(card.textContent).toContain("1 / 2");
    fireEvent.click(toggle);
    expect(container.querySelector(".verify-strip-card")).toBeNull();
  });

  it("keeps the steps and pages read in the More menu", async () => {
    const { container, getByLabelText } = view(answer(true));
    fireEvent.click(getByLabelText("agent.moreActions"));
    const sources = await waitFor(() => {
      const el = document.querySelector(".answer-sources-note");
      if (!el) throw new Error("no sources in More");
      return el;
    });
    expect(sources.querySelectorAll(".pages-read-chip")).toHaveLength(2);
    expect(sources.querySelector(".tool-chip, .tool-fold-wrap")).not.toBeNull();
    expect(container.querySelector(".message-parts .pages-read-trail")).toBeNull();
  });

  it("keeps them under the answer when there is no footer to carry them", () => {
    const { container } = view(answer(false));
    expect(container.querySelector(".message-assistant-footer")).toBeNull();
    const body = container.querySelector(".message-parts")!;
    expect(body.querySelector(".tool-chip, .tool-fold-wrap")).not.toBeNull();
    expect(body.querySelector(".pages-read-trail")).not.toBeNull();
    expect(body.querySelector(".verify-strip")).not.toBeNull();
  });
});
