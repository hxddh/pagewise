// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MessageContent } from "./MessageContent";
import en from "../i18n/locales/en.json";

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

  it("is a quiet note, not the bold quote the reader's own words get (46.0)", () => {
    const { container } = render(<MessageContent message={answer({ finishedAt: 2, citationFixesApplied: 1 }, "")} />);
    expect(container.querySelector(".message-check-note")?.textContent).toContain("agent.citationCorrected");
    expect(container.querySelector(".message-steer")).toBeNull();
  });

  it("says corrected only when the correction was placed", () => {
    expect(render(<MessageContent message={answer({ finishedAt: 2, citationFixesApplied: 1 }, "")} />).container.textContent).toContain("agent.citationCorrected");
  });

  it("leaves no note under the answer once a repair placed nothing (v43.1)", () => {
    const { container } = render(<MessageContent message={answer({ finishedAt: 2, citationFixesApplied: 0 })} />);
    expect(container.textContent).not.toContain("agent.citationCheck");
    expect(container.querySelector(".message-check-note, .message-steer")).toBeNull();
    // The answer itself is still there.
    expect(container.textContent).toContain("The fee is 5%");
  });
});

describe("the note's count reads as English (v43.1)", () => {
  const agent = (en as { agent: Record<string, string> }).agent;
  it.each(["citationCheck", "citationCorrected"])("%s has a singular and a _plural form, and no quote(s)", (key) => {
    expect(agent[key]).toContain("1 quote did");
    expect(agent[`${key}_plural`]).toContain("{{count}} quotes did");
  });
  it("no note says quote(s)", () => {
    expect(JSON.stringify(en)).not.toContain("quote(s)");
  });

  it("says a statement was taken out, and not corrected (56.0)", () => {
    const note = (extra: object) => render(<MessageContent message={answer({ finishedAt: 2, ...extra })} />).container.querySelector(".message-check-note")?.textContent;
    expect(note({ citationFixesApplied: 0, citationRemoved: 1 })).toBe("agent.citationRemoved");
    expect(note({ citationFixesApplied: 1 })).not.toContain("agent.citationRemoved");
  });

  it("names an answer that quoted no pages for what it was (45.0), not \"0 quotes did not hold\"", () => {
    const missing = (extra: object, live = false) =>
      render(
        <MessageContent
          message={
            {
              id: "a2",
              role: "assistant",
              parts: [
                { type: "text", text: "The fee is 5%." },
                { type: "steering-message", id: "citation-check:missing:1", parts: [{ type: "text", text: "Add quotes" }] },
                { type: "text", text: 'The fee is 5% 〔p4 "5%"〕.' },
              ],
              metadata: { startedAt: 1, ...extra },
            } as never
          }
          live={live}
        />,
      ).container.textContent;
    expect(missing({}, true)).toContain("agent.citationMissing");
    expect(missing({ finishedAt: 2, citationFixesApplied: 1 })).toContain("agent.citationAdded");
    expect(missing({ finishedAt: 2, citationFixesApplied: 1 })).not.toContain("agent.citationCorrected");
    expect(missing({ finishedAt: 2, citationFixesApplied: 0 })).not.toContain("agent.citation");
  });
});
