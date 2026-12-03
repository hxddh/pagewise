// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MessageContent } from "./MessageContent";

afterEach(cleanup);

const answer = (finishReason?: string) =>
  ({
    id: "a1",
    role: "assistant",
    parts: [{ type: "text", text: "The fee is 5% and the term is" }],
    metadata: { startedAt: 1, finishedAt: 2, ...(finishReason ? { finishReason } : {}) },
  }) as never;

/** A cut answer says so (v35): it used to read as a finished one. */
describe("an answer cut at the length limit", () => {
  it("says it may be incomplete", () => {
    const { container } = render(<MessageContent message={answer("length")} />);
    expect(container.textContent).toContain("agent.truncated");
  });

  it("says nothing for an answer that ended on its own, or one still being written", () => {
    expect(render(<MessageContent message={answer("stop")} />).container.textContent).not.toContain("agent.truncated");
    cleanup();
    expect(render(<MessageContent message={answer("length")} live />).container.textContent).not.toContain("agent.truncated");
  });
});
