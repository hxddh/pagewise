// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useI18n: () => ({
    locale: "en",
    t: (k: string, vars?: Record<string, unknown>) => (vars ? `${k}(${Object.values(vars).join(",")})` : k),
  }),
}));

import { AnswerUsage } from "./AnswerUsage";

afterEach(cleanup);

/** Each answer's footer (docs/MODEL-CONFIG.md): who answered, what it cost, and what went wrong quietly. */
describe("the usage line under an answer", () => {
  it("names the model that answered and its own tokens, with cache reads and reasoning apart", () => {
    const { container } = render(
      <AnswerUsage
        metadata={{
          model: "gpt-5.4-mini",
          respondedModel: "gpt-5.4-mini-2026-03-01",
          // Scan tokens ride in the totals; the line shows the answer's own.
          inputTokens: 13_500,
          indexInputTokens: 1_500,
          outputTokens: 900,
          indexOutputTokens: 100,
          cacheReadTokens: 8_000,
          reasoningTokens: 320,
        }}
      />,
    );
    expect(container.querySelector(".message-usage-line")?.textContent).toBe(
      "gpt-5.4-mini-2026-03-01 · agent.usageTokens(12,000,800) · agent.usageCached(8,000) · agent.usageReasoning(320)",
    );
    expect(container.querySelectorAll(".message-usage-note")).toHaveLength(0);
  });

  it("says how much was read, and each thing not done (59.0)", () => {
    const notes = (metadata: object) => [...render(<AnswerUsage metadata={metadata} only="notes" />).container.querySelectorAll(".message-usage-note")].map((n) => n.textContent);
    expect(notes({ model: "m", coverage: { read: 18, of: 194 }, notDone: ["unmark", "record"] })).toEqual(["agent.notUnmarked", "agent.notRecorded", "agent.readSome(18,194)"]);
    cleanup();
    expect(notes({ model: "m" })).toEqual([]);
  });

  it("offers to do again what was not done, and to answer from all the pages (61.0)", () => {
    const onRetry = vi.fn();
    const buttons = (metadata: object, retry: typeof onRetry | undefined = onRetry) => {
      cleanup();
      return render(<AnswerUsage metadata={metadata} only="notes" onRetry={retry} />).queryAllByRole("button");
    };
    for (const button of buttons({ notDone: "mark", coverage: { read: 3, of: 10 } })) button.click();
    expect(onRetry.mock.calls).toEqual([[], [true]]);
    expect(buttons({ notDone: ["mark"] }).map((b) => b.textContent)).toEqual(["agent.retry"]);
    // Asked for all of them, it has read what it can: the same again would end the same.
    expect(buttons({ coverage: { read: 80, of: 300, asked: true } })).toEqual([]);
    // Cut at its length, the run's own message has the button.
    expect(buttons({ notDone: "mark", finishReason: "length" })).toEqual([]);
    cleanup();
    expect(render(<AnswerUsage metadata={{ notDone: "mark" }} only="notes" />).queryAllByRole("button")).toEqual([]);
  });

  it("leaves out cache reads and reasoning when there were none", () => {
    const { container } = render(<AnswerUsage metadata={{ model: "deepseek-v4-flash", inputTokens: 10, outputTokens: 5 }} />);
    expect(container.textContent).toBe("deepseek-v4-flash · agent.usageTokens(10,5)");
  });

  it("says when the answer was cut at the length limit", () => {
    const { container } = render(<AnswerUsage metadata={{ model: "m", finishReason: "length" }} />);
    expect(container.querySelector(".message-usage-note")?.textContent).toBe("agent.truncated");
    cleanup();
    expect(render(<AnswerUsage metadata={{ model: "m", finishReason: "stop" }} />).container.textContent).not.toContain(
      "agent.truncated",
    );
  });

  it("says when it broke off or was filtered, with Retry (58.0)", () => {
    const retry = vi.fn();
    for (const [finishReason, said] of [["interrupted", "agent.cutOff"], ["content-filter", "agent.filtered"]] as const) {
      const { container } = render(<AnswerUsage metadata={{ model: "m", finishReason }} only="notes" onRetry={retry} />);
      expect(container.querySelector(".message-usage-note")?.textContent).toBe(said);
      container.querySelector("button")!.click();
      cleanup();
    }
    expect(retry).toHaveBeenCalledTimes(2);
    // A run that failed has its own Retry.
    const failed = render(<AnswerUsage metadata={{ model: "m", finishReason: "error" }} only="notes" onRetry={retry} />).container;
    expect(failed.textContent).toBe("agent.cutOff");
    cleanup();
    // Stopped by the reader: no reason came, and nothing is said.
    expect(render(<AnswerUsage metadata={{ model: "m", finishedAt: 2 }} only="notes" onRetry={retry} />).container.textContent).toBe("");
  });

  it("says what was asked for and not done (58.0)", () => {
    const { container } = render(<AnswerUsage metadata={{ model: "m", finishReason: "stop", notDone: "record" }} only="notes" />);
    expect(container.textContent).toBe("agent.notRecorded");
  });

  it("gives one line per setting the model ignored, with what the provider said on hover", () => {
    const { container } = render(
      <AnswerUsage metadata={{ model: "m", unsupported: ["reasoning — not supported by this model", "textVerbosity"] }} />,
    );
    const notes = [...container.querySelectorAll(".message-usage-note")];
    expect(notes.map((n) => n.textContent)).toEqual(["agent.usageIgnored(reasoning)", "agent.usageIgnored(textVerbosity)"]);
    expect(notes[0]!.getAttribute("title")).toBe("not supported by this model");
  });

  it("renders nothing without metadata to report", () => {
    expect(render(<AnswerUsage metadata={undefined} />).container.innerHTML).toBe("");
    expect(render(<AnswerUsage metadata={{ startedAt: 1 }} />).container.innerHTML).toBe("");
  });
});
