// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MessageContent } from "./MessageContent";

afterEach(cleanup);

const check = { type: "steering-message", id: "citation-check:1", parts: [{ type: "text", text: "- 〔p4 \"x\"〕: not on the page" }] };
const answer = (extra: object, tail = '〔p4 "x"〕 → The fee is 7% 〔p4 "seven"〕.') =>
  ({
    id: "a1",
    role: "assistant",
    parts: [{ type: "text", text: 'The fee is 5% 〔p4 "x"〕.' }, check, { type: "text", text: tail }],
    metadata: { startedAt: 1, ...extra },
  }) as never;

/** The check's note says what happened (39.0), and a live correction is not shown as answer text. */
describe("the citation check's note", () => {
  it("does not show correction lines while they stream", () => {
    const { container } = render(<MessageContent message={answer({})} live />);
    expect(container.textContent).toContain("agent.citationCheck");
    expect(container.textContent).not.toContain("→");
  });

  it("says corrected only when the correction was placed", () => {
    expect(render(<MessageContent message={answer({ finishedAt: 2, citationFixesApplied: 1 }, "")} />).container.textContent).toContain("agent.citationCorrected");
    cleanup();
    expect(render(<MessageContent message={answer({ finishedAt: 2, citationFixesApplied: 0 })} />).container.textContent).toContain("agent.citationNotCorrected");
  });
});
