import { describe, expect, it, beforeEach } from "vitest";
import {
  beginAgentMessage,
  clearAgentMessageContext,
  appendContextToLastUserMessage,
  buildViewContextInstructions,
  type AgentMessageContext,
} from "./agent-view-context";
import { setReadingSection } from "./reading-section";

const ctx = (over: Partial<AgentMessageContext> = {}): AgentMessageContext => ({
  path: "/a.pdf",
  docName: "report",
  viewingPage: 3,
  totalPages: 10,
  userText: "summarize the whole document",
  ...over,
});

describe("agent-view-context", () => {
  beforeEach(() => {
    clearAgentMessageContext();
  });

  it("view instructions keep the page facts and stay lean", () => {
    const out = buildViewContextInstructions(ctx());
    expect(out).toContain("report");
    expect(out).toContain("10 pages");
    expect(out).toContain("page 3"); // viewing page preserved
    expect(out.length).toBeLessThan(320); // trimmed from the old prescriptive block
  });

  it("always shares the page number", () => {
    const out = buildViewContextInstructions(ctx({}));
    expect(out).toContain("report");
    expect(out).toContain("page 3");
  });

  it("omits the viewing-page hint when there is no valid viewing page", () => {
    const out = buildViewContextInstructions(ctx({ viewingPage: 0 }));
    expect(out).toContain("report");
    expect(out).not.toContain("viewing");
  });

});

describe("appendContextToLastUserMessage", () => {
  it("puts the volatile context on the newest user message, not the system prompt", () => {
    const messages = [
      { role: "user", content: "first question" },
      { role: "assistant", content: "an answer" },
      { role: "user", content: "second question" },
    ];
    const out = appendContextToLastUserMessage(messages, "\n\nActive document: 'a.pdf'.");

    expect(out).not.toBe(messages);
    expect(out?.[2]?.content).toContain("second question");
    expect(out?.[2]?.content).toContain("Active document");
    // Everything before it is untouched — that is the part a provider caches.
    expect(out?.[0]).toBe(messages[0]);
    expect(out?.[1]).toBe(messages[1]);
  });

  it("appends a text part when the message has structured content", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "look at this" }] },
    ];
    const out = appendContextToLastUserMessage(messages, "\n\nviewing page 4");
    expect(out?.[0]?.content).toEqual([
      { type: "text", text: "look at this" },
      { type: "text", text: "\n\nviewing page 4" },
    ]);
  });

  it("leaves everything alone when there is nothing to say or nowhere to put it", () => {
    const messages = [{ role: "user", content: "q" }];
    expect(appendContextToLastUserMessage(messages, "")).toBe(messages);
    expect(appendContextToLastUserMessage(messages, "   ")).toBe(messages);
    expect(appendContextToLastUserMessage([], "hint")).toEqual([]);
    expect(appendContextToLastUserMessage(undefined, "hint")).toBeUndefined();
    const noUser = [{ role: "assistant", content: "a" }];
    expect(appendContextToLastUserMessage(noUser, "hint")).toBe(noUser);
  });
});

describe("the headings a question carries (52.0)", () => {
  it("reach the document's end, and hold those around the page in view", async () => {
    const { headingsForMap } = await import("./agent-view-context");
    const outline = Array.from({ length: 200 }, (_, i) => ({ level: i % 10 === 0 ? 1 : 2, title: `Heading number ${i}`, page: i + 1 }));
    const shown = headingsForMap(outline, 95);
    expect(shown.map((h) => h.page)).toEqual(expect.arrayContaining([94, 95, 96]));
    expect(shown.filter((h) => h.level === 1)).toHaveLength(20);
    expect(shown.map((h) => h.page)).toEqual([...shown.map((h) => h.page)].sort((a, b) => a - b));
    // One flat level too long for the note: spread over it, not its first part.
    const flat = headingsForMap(outline.map((h) => ({ ...h, level: 1 })), 0);
    expect(flat.at(-1)!.page).toBeGreaterThan(180);
    expect(headingsForMap(outline.slice(0, 5), 0)).toHaveLength(5);
  });
});

it("names the section the reader is in, as it was when they asked (58.0)", () => {
  const asked = { path: "/s.pdf", docName: "s.pdf", viewingPage: 3, totalPages: 9, userText: "What does this section say?", selection: null };
  setReadingSection("/s.pdf", { title: 'Article 7 "Maintenance"', page: 3, level: 1 });
  beginAgentMessage(asked);
  setReadingSection("/s.pdf", { title: "Article 8", page: 4, level: 1 });
  expect(buildViewContextInstructions(asked)).toContain(`viewing page 3 in the section "Article 7 'Maintenance'"`);
  // Another document's section, or one further on than the page, is not where they are.
  const other = { ...asked, section: undefined, path: "/t.pdf" };
  beginAgentMessage(other);
  expect(buildViewContextInstructions(other)).not.toContain("section");
  clearAgentMessageContext();
});
