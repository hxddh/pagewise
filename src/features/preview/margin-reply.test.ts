import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { marginReplyFor } from "./margin-reply";

const msg = (id: string, role: "user" | "assistant", text: string) =>
  ({ id, role, parts: [{ type: "text", text }] }) as unknown as UIMessage;
const list = [msg("u1", "user", "What is the fee?"), msg("a1", "assistant", "The fee is $350 〔p2〕 and")];

describe("the margin reply card (v34)", () => {
  it("stays while the answer streams, even once it cites the page in view", () => {
    const reply = marginReplyFor(list, { dismissedId: null, streaming: true, hasCardOnPage: () => true });
    expect(reply?.messageId).toBe("a1");
  });

  it("gives way to the page's own card once the answer has settled", () => {
    expect(marginReplyFor(list, { dismissedId: null, streaming: false, hasCardOnPage: () => true })).toBeNull();
    expect(marginReplyFor(list, { dismissedId: null, streaming: false, hasCardOnPage: () => false })?.messageId).toBe("a1");
  });

  it("shows nothing for a dismissed answer or an unanswered question", () => {
    expect(marginReplyFor(list, { dismissedId: "a1", streaming: true, hasCardOnPage: () => false })).toBeNull();
    expect(marginReplyFor([...list, msg("u2", "user", "and?")], { dismissedId: null, streaming: true, hasCardOnPage: () => false })).toBeNull();
  });
});
