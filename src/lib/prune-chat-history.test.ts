import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import {
  compactToolOutput,
  isCompactedSummary,
  pruneToolOutputsForHistory,
  sanitizeDanglingToolParts,
} from "./prune-chat-history";

function readPageMessage(page: number, text: string, id = `m-${page}`): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "tool-read",
        toolCallId: `t-${page}`,
        state: "output-available",
        input: { pages: page },
        output: { pages: [{ page, text }] },
      },
    ],
  } as UIMessage;
}

function firstOutput(messages: UIMessage[], index = 0): unknown {
  const part = messages[index]?.parts[0];
  return part && "output" in part ? part.output : undefined;
}

describe("pruneToolOutputsForHistory", () => {
  it("keeps the latest assistant turn warm within WARM_TURN_MAX_CHARS for follow-ups", () => {
    const text = "x".repeat(5234);
    const out = pruneToolOutputsForHistory([readPageMessage(3, text)]);
    expect(firstOutput(out)).toEqual({ pages: [{ page: 3, text }] });
  });

  it("compacts older assistant turns (or warmMaxChars=0) with char count and digest", () => {
    const text = "x".repeat(5234);
    const out = pruneToolOutputsForHistory([
      readPageMessage(3, text, "a1"),
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "Done." }] } as UIMessage,
    ]);
    expect(firstOutput(out, 0)).toBe(
      "[Read page 3, 5234 chars — read again to quote verbatim]",
    );

    const rich = "# 4 Payment Schedule\n| Stage | Share |\nDeposit is 30% within 5 days.";
    const summary = compactToolOutput("read", { pages: 2 }, { pages: [{ page: 2, text: rich }] });
    expect(summary).toContain("4 Payment Schedule");
    expect(summary).toContain("30%");
    expect(summary).toMatch(/— read again to quote verbatim\]$/);
  });

  it("names only the pages a read returned, not the ones it was asked for", () => {
    const summary = compactToolOutput(
      "read",
      { pages: "1-10" },
      { pages: [{ page: 1, text: "Intro" }, { page: 2, text: "Terms" }, { page: 3, status: "scan-limit" }], next: { pages: "4-10" } },
    );
    expect(summary).toContain("pages 1–2,");
  });

  it("is idempotent: re-pruning does not overwrite the char count (N2 regression)", () => {
    const text = "x".repeat(5234);
    const once = pruneToolOutputsForHistory([readPageMessage(3, text)], 0);
    const twice = pruneToolOutputsForHistory(once, 0);
    expect(firstOutput(twice)).toBe(
      "[Read page 3, 5234 chars — read again to quote verbatim]",
    );
    expect(twice).toBe(once);
  });

  it("leaves a synthesized [cancelled] output as-is instead of fabricating counts", () => {
    const cancelled = sanitizeDanglingToolParts([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-search_in_document",
            toolCallId: "t1",
            state: "input-available",
            input: { query: "term" },
          },
        ],
      } as UIMessage,
    ]);
    const pruned = pruneToolOutputsForHistory(cancelled, 0);
    expect(firstOutput(pruned)).toBe("[cancelled]");
  });
});

describe("sanitizeDanglingToolParts", () => {
  it("synthesizes cancelled output for dangling tool parts", () => {
    const messages: UIMessage[] = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-read_pdf_page",
            toolCallId: "t1",
            state: "input-available",
            input: { page: 1 },
          },
        ],
      },
    ];
    const out = sanitizeDanglingToolParts(messages);
    const part = out[0]?.parts[0];
    expect(part && "output" in part && part.output).toBe("[cancelled]");
    expect(part && "state" in part && part.state).toBe("output-available");
  });
});

describe("look output", () => {
  it("survives pruning, because regenerating it costs another billed call", () => {
    const description = "A bar chart comparing revenue across three quarters.";
    const messages = [
      {
        id: "1",
        role: "assistant" as const,
        parts: [
          {
            type: "tool-look" as const,
            toolCallId: "c1",
            state: "output-available" as const,
            input: { page: 4, figure: 1 },
            output: { page: 4, target: "figure", figure: 1, figureCount: 2, description },
          },
        ],
      },
    ];
    const pruned = pruneToolOutputsForHistory(messages as never, 0);
    const part = (pruned[0]!.parts[0] as { output: { description: string } }).output;
    expect(part.description).toBe(description);
  });
});

describe("what an answer marked (56.0)", () => {
  it("keeps the marks' ids, which its Undo needs in every later turn and after a restart", () => {
    const output = { shown: true, page: 2, marked: 1, markIds: ["m1"] };
    expect(compactToolOutput("show", { marks: [{ page: 2, quote: "x" }] }, output)).toBe(output);
  });
});

describe("a summary pruned again", () => {
  it("stays as it is", () => {
    const summary = compactToolOutput("read", { pages: 4 }, { pages: [{ page: 4, text: "Clause 9. ".repeat(1800) }] });
    expect(isCompactedSummary(summary)).toBe(true);
    expect(compactToolOutput("read", { pages: 4 }, summary)).toBe(summary);
  });
});

describe("the pages the latest answer cited (39.0)", () => {
  const big = (n: number) => `Page ${n} words. `.repeat(600);
  const answer = (): UIMessage =>
    ({
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-read",
          toolCallId: "t1",
          state: "output-available",
          input: { pages: "1-3" },
          output: { pages: [1, 2, 3].map((page) => ({ page, text: big(page) })) },
        },
        { type: "text", text: 'The term is two years 〔p2 "Page 2 words."〕.' },
      ],
    }) as UIMessage;

  it("stay word for word past the warm budget, and the trail still names every page read", async () => {
    const out = pruneToolOutputsForHistory([answer()]);
    const kept = firstOutput(out) as { pages: Array<{ page: number; text: string }>; otherPages: string };
    expect(kept.pages).toEqual([{ page: 2, text: big(2) }]);
    expect(kept.otherPages).toMatch(/^\[Read pages 1–3, /);
    const { collectReadPages } = await import("./read-pages");
    expect(collectReadPages(out[0]!.parts)).toEqual([1, 2, 3]);
    // Idempotent.
    expect(pruneToolOutputsForHistory(out)).toBe(out);
  });

  it("are digested like the rest once a newer answer exists", () => {
    const later = { id: "a2", role: "assistant", parts: [{ type: "text", text: "Ok." }] } as UIMessage;
    expect(typeof firstOutput(pruneToolOutputsForHistory([answer(), later]), 0)).toBe("string");
    // Kept on the turn before, it becomes the summary when a newer answer arrives.
    const kept = pruneToolOutputsForHistory([answer()]);
    expect(firstOutput(pruneToolOutputsForHistory([...kept, later]), 0)).toMatch(/^\[Read pages 1–3, /);
  });
});

// v47 review §3.2-1: a kept page lost the header of the table it continues, and
// a page read in part looked read through.
describe("a page kept word for word keeps what the read said about it (v47)", () => {
  it("carries continuesTable, complete: false and the read's next", () => {
    const output = {
      pages: [
        { page: 4, text: "Revenue 120 98" },
        { page: 5, text: "Cost 40 37", continuesTable: { from: 4, header: "Item 2024 2023" } },
        { page: 6, text: "Tax 12 ".repeat(30), complete: false },
      ],
      next: { pages: "6-9", offset: 210 },
    };
    const kept = compactToolOutput("read", { pages: "4-9" }, output, { pages: new Set([5, 6]), left: 100_000 }) as {
      pages: Array<Record<string, unknown>>;
      next?: unknown;
    };
    expect(kept.pages).toEqual([
      { page: 5, text: "Cost 40 37", continuesTable: { from: 4, header: "Item 2024 2023" } },
      { page: 6, text: "Tax 12 ".repeat(30), complete: false },
    ]);
    expect(kept.next).toEqual({ pages: "6-9", offset: 210 });
  });

  it("does not carry next when every kept page is complete", () => {
    const output = {
      pages: [
        { page: 4, text: "Revenue 120 98" },
        { page: 5, text: "Tax 12", complete: false },
      ],
      next: { pages: "5-9", offset: 6 },
    };
    const kept = compactToolOutput("read", { pages: "4-9" }, output, { pages: new Set([4]), left: 100_000 }) as Record<string, unknown>;
    expect(kept.pages).toEqual([{ page: 4, text: "Revenue 120 98" }]);
    expect("next" in kept).toBe(false);
  });
});
