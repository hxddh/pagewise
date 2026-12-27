import { describe, expect, it } from "vitest";
import { clearActiveReaderSelection, pinActiveReaderSelectionForDraft, setActiveReaderSelection } from "./active-selection";
import { beginAgentMessage, buildViewContextInstructions, clearAgentMessageContext } from "./agent-view-context";
import { cutQuote, MAX_QUOTE, splitCut } from "./quote-cut";
import { splitQuote, withQuote } from "./quoted-draft";
import { estimateTokens } from "./token-estimate";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("the passage a question carries (55.0)", () => {
  it("goes whole up to 4,000 characters, and says how much was cut past that", () => {
    const clause = words(480);
    expect(clause.length).toBeGreaterThan(3_000);
    expect(cutQuote(clause, 128_000)).toBe(clause);
    const page = words(2_000);
    const quote = cutQuote(page, 128_000);
    const { text, cut } = splitCut(quote);
    expect(cut).toEqual({ shown: text.length - 1, total: page.length });
    expect(cut!.shown).toBeGreaterThan(MAX_QUOTE - 20);
    // Between words.
    expect(page.startsWith(`${text.slice(0, -1)} `)).toBe(true);
    // Through the draft and back, still known as cut.
    expect(splitCut(splitQuote(withQuote(quote, "why?")).quote!).cut).toEqual(cut);
  });

  it("is cut to a tenth of a small window, once and with the first length", () => {
    const zh = "承租人应当按期支付租金。".repeat(400);
    for (const window of [8_192, 16_384, 32_768]) {
      const quote = cutQuote(cutQuote(zh), window);
      expect(estimateTokens(splitCut(quote).text)).toBeLessThanOrEqual(window * 0.1 + 1);
      expect(splitCut(quote).cut!.total).toBe(zh.length);
      expect(cutQuote(quote, window)).toBe(quote);
      expect(quote.match(/Cut here/g)).toHaveLength(1);
    }
  });

  it("is sent once: what is said of the place names its page only", () => {
    const text = words(400);
    pinActiveReaderSelectionForDraft({ path: "/a.pdf", page: 7, text, kind: "text" });
    const ctx = { path: "/a.pdf", docName: "a.pdf", viewingPage: 9, totalPages: 40, userText: withQuote(text, "What does it say?") };
    beginAgentMessage(ctx);
    const said = buildViewContextInstructions(ctx);
    clearAgentMessageContext();
    expect(said).toContain("quoted at the head of this message is selected on page 7");
    expect(said).not.toContain("word3");
  });

  it("a passage selected and not over the question is not told", () => {
    setActiveReaderSelection({ path: "/a.pdf", page: 9, text: "an old sentence about something else", kind: "text" });
    const ctx = { path: "/a.pdf", docName: "a.pdf", viewingPage: 9, totalPages: 40, userText: "What is chapter 2 about?" };
    beginAgentMessage(ctx);
    expect(buildViewContextInstructions(ctx)).not.toContain("old sentence");
    clearActiveReaderSelection();
    clearAgentMessageContext();
  });

  it("keeps its page when other words are selected before it is sent", () => {
    pinActiveReaderSelectionForDraft({ path: "/a.pdf", page: 3, text: "Revenue fell by twelve percent", kind: "text" });
    setActiveReaderSelection({ path: "/a.pdf", page: 9, text: "some words to copy", kind: "text" });
    const ctx = { path: "/a.pdf", docName: "a.pdf", viewingPage: 9, totalPages: 40, userText: withQuote("Revenue fell by twelve percent", "Why?") };
    beginAgentMessage(ctx);
    expect(buildViewContextInstructions(ctx)).toContain("page 3.");
    clearActiveReaderSelection();
    clearAgentMessageContext();
  });
});
