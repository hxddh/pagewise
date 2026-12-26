// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

import { MessageContent } from "./MessageContent";

afterEach(cleanup);

const message = (parts: unknown[], finishReason?: string) => ({ id: "a", role: "assistant", parts, metadata: { finishReason } }) as never;
const thought = { type: "reasoning", text: "Perhaps page 3.", state: "done" };

it("keeps thinking in its fold when no answer came, and says that none did (54.0)", () => {
  const { container } = render(<MessageContent message={message([thought], "length")} />);
  expect(container.querySelector("details.reasoning-block")?.textContent).toContain("Perhaps page 3.");
  expect(container.querySelector(".message-empty-reply")?.textContent).toBe("agent.noReply");
});

it("says it of a reply with nothing in it, not of one that failed, was stopped or is being written", () => {
  const shown = (m: never, live = false) => {
    const { container } = render(<MessageContent message={m} live={live} />);
    return container.querySelector(".message-empty-reply") !== null;
  };
  expect(shown(message([{ type: "step-start" }], "stop"))).toBe(true);
  expect(shown(message([thought], "error"))).toBe(false);
  expect(shown(message([thought]))).toBe(false);
  expect(shown(message([], "stop"), true)).toBe(false);
});
