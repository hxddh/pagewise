// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k), locale: "en" }),
}));

import { AnswerSources, MessageContent } from "./MessageContent";

afterEach(cleanup);

describe("a tool group's time (v33)", () => {
  it("is its own steps' time, not the whole run's", () => {
    const message = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "tool-search", toolCallId: "s", state: "output-available", input: { query: "fee" }, output: { hits: [] } },
        { type: "tool-read", toolCallId: "r", state: "output-available", input: { pages: 2 }, output: { pages: [] } },
        { type: "step-start" },
        { type: "text", text: "The fee is 5%." },
      ],
      metadata: { startedAt: 1, finishedAt: 2, stepUsage: [{ durationMs: 1_500 }, { durationMs: 42_000 }] },
    } as never;
    const { container } = render(<MessageContent message={message} />);
    expect(container.textContent).toContain("1.5s");
    expect(container.textContent).not.toContain("44s");
  });

  it("is the same in the footer's menu (46.0), where the answer's step is not a tool's", () => {
    const message = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "tool-search", toolCallId: "s", state: "output-available", input: { query: "fee" }, output: { hits: [] } },
        { type: "tool-read", toolCallId: "r", state: "output-available", input: { pages: 2 }, output: { pages: [] } },
        { type: "step-start" },
        { type: "text", text: "The fee is 5%." },
      ],
      metadata: { startedAt: 1, finishedAt: 2, stepUsage: [{ durationMs: 1_500 }, { durationMs: 42_000 }] },
    } as never;
    const { container } = render(<AnswerSources message={message} />);
    expect(container.textContent).toContain("1.5s");
    expect(container.textContent).not.toContain("44s");
  });
});
