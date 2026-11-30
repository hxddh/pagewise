import { describe, expect, it } from "vitest";
import { pinActiveReaderSelectionForDraft, setActiveReaderSelection } from "./active-selection";
import { beginAgentMessage, buildViewContextInstructions, clearAgentMessageContext } from "./agent-view-context";

describe("the Ask about this pin goes with its own question (v31.2)", () => {
  it("is not told to an unrelated question once the quote was deleted from the draft", () => {
    // "Ask about this" on p.3: PreviewPane pins, then clears the live overlay
    pinActiveReaderSelectionForDraft({ path: "/a.pdf", page: 3, text: "Revenue fell 12%", kind: "text" });
    setActiveReaderSelection(null);
    // reader deletes the quote, types "summarise chapter 5", sends (no code path clears the pin)
    const ctx = { path: "/a.pdf", docName: "a.pdf", viewingPage: 9, totalPages: 40, userText: "summarise chapter 5", includeViewingPage: false };
    beginAgentMessage(ctx);
    const prompt = buildViewContextInstructions(ctx);
    clearAgentMessageContext();
    expect(prompt).not.toContain("Revenue fell 12%");
  });
  it("still goes with the question that quotes it", () => {
    pinActiveReaderSelectionForDraft({ path: "/a.pdf", page: 3, text: "Revenue fell 12%", kind: "text" });
    setActiveReaderSelection(null);
    const ctx = { path: "/a.pdf", docName: "a.pdf", viewingPage: 3, totalPages: 40, userText: '"Revenue fell 12%" why?', includeViewingPage: false };
    beginAgentMessage(ctx);
    const prompt = buildViewContextInstructions(ctx);
    clearAgentMessageContext();
    expect(prompt).toContain("Revenue fell 12%");
  });
});
