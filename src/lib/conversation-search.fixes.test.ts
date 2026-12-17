import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { CITATION_CHECK_ID, CITATION_MISSING_ID } from "./citation-fixes";
import { searchMessages, visibleText } from "./conversation-search";
import { marginReplyFor } from "../features/preview/margin-reply";

// 47.0: the margin's reply card and conversation search showed an answer as the
// model wrote it — its uncited first draft and its raw `〔…〕 → …` fix lines.
const draft = "The contract total is $500,000 payable within 30 business days.";
const rewrite = 'The fee is 5% 〔p4 "five percent"〕. The term is two years 〔p6 "two years"〕.';
const fix = '- 〔p4 "five percent"〕 → The fee is 7% 〔p4 "seven percent"〕.';

function answer(finished: boolean): UIMessage {
  return {
    id: "a1",
    role: "assistant",
    metadata: finished ? { startedAt: 1, finishedAt: 2 } : { startedAt: 1 },
    parts: [
      { type: "text", text: draft },
      { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, parts: [{ type: "text", text: "cite" }] },
      { type: "text", text: rewrite },
      { type: "steering-message", id: `${CITATION_CHECK_ID}:2`, parts: [{ type: "text", text: "check" }] },
      { type: "text", text: fix },
    ],
  } as unknown as UIMessage;
}

describe("answers outside the chat show what the chat shows", () => {
  it("a finished answer: one cited answer, the correction placed", () => {
    expect(visibleText(answer(true))).toBe('The fee is 7% 〔p4 "seven percent"〕. The term is two years 〔p6 "two years"〕.');
  });

  it("a live answer: no fix lines", () => {
    expect(visibleText(answer(false))).not.toContain("→");
  });

  it("search does not find the raw fix syntax or the dropped draft", () => {
    expect(searchMessages([answer(true)], "→")).toHaveLength(0);
    expect(searchMessages([answer(true)], "business days")).toHaveLength(0);
  });

  it("the margin's reply card", () => {
    const reply = marginReplyFor([answer(true)], { dismissedId: null, streaming: false, hasCardOnPage: () => false });
    expect(reply?.text).not.toContain("→");
    expect(reply?.text).not.toContain(draft);
  });

  it("a user's message is left as written", () => {
    const m = { id: "u", role: "user", parts: [{ type: "text", text: '〔p1 "a"〕 → b' }] } as unknown as UIMessage;
    expect(visibleText(m)).toBe('〔p1 "a"〕 → b');
  });
});
