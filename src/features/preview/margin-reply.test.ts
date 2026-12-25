import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { marginReplyFor } from "./margin-reply";

const msg = (id: string, role: "user" | "assistant", text: string) =>
  ({ id, role, parts: [{ type: "text", text }] }) as unknown as UIMessage;
const list = [msg("u1", "user", "What is the fee?"), msg("a1", "assistant", "The fee is $350 〔p2〕 and")];

describe("the margin reply card", () => {
  it("stays once the answer has settled, whatever page it cites, until the reader closes it (52.0)", () => {
    expect(marginReplyFor(list, { dismissedId: null })?.messageId).toBe("a1");
    expect(marginReplyFor(list, { dismissedId: "a1" })).toBeNull();
  });

  it("shows nothing for an unanswered question", () => {
    expect(marginReplyFor([...list, msg("u2", "user", "and?")], { dismissedId: null })).toBeNull();
  });
});
