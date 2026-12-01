import { afterEach, describe, expect, it } from "vitest";
import {
  clearActiveReaderSelection,
  clearRunReaderSelection,
  getRunOrActiveReaderSelection,
  pinActiveReaderSelectionForDraft,
  setActiveReaderSelection,
} from "./active-selection";
import { beginAgentMessage, buildViewContextInstructions, clearAgentMessageContext } from "./agent-view-context";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { checkCitation, clearCitationChecks, tallyCitations, withClaim } from "./citation-check";
import { docCache } from "./doc-cache";
import { clearFindingAnchors } from "./finding-anchors";
import { polarityMismatch } from "./polarity-check";
import { pruneToolOutputsForHistory } from "./prune-chat-history";
import { quantities, unstatedQuantities } from "./quantities";
import { struckOutMismatch } from "./strikethrough-check";

describe("v30 hardened verification, agent compaction & reader selection upgrades", () => {
  afterEach(() => {
    docCache.clear();
    clearCitationChecks();
    clearFindingAnchors();
    clearActiveReaderSelection();
    clearAgentMessageContext();
  });

  it("parses parenthesized accounting negatives without misreading legal numeral restatements", () => {
    expect(unstatedQuantities("Operating margin was -12.5%", "Operating margin was (12.5%).")).toEqual([]);
    expect(
      unstatedQuantities("Operating margin was 12.5%", "Operating margin was (12.5%).").map((q) => q.text),
    ).toEqual(["12.5%"]);
    expect(unstatedQuantities("Net loss was -$1,200", "Adjusted EBITDA: ($1,200).")).toEqual([]);
    // Legal `thirty-six (36) months` stays positive +36, never -36.
    expect(unstatedQuantities("Term is 36 months", "The term is thirty-six (36) months.")).toEqual([]);
    // Dot-separated and US slash dates parse cleanly while Table/Figure labels are stripped.
    expect(unstatedQuantities("Signed on 2025-04-17", "Signed 2025.04.17 (see Table 4).")).toEqual([]);
    expect(quantities("See Figure 2, Table 4, and 图3 for details.")).toEqual([]);
  });

  it("catches clause-scoped exception & obligation flips while preserving conditional permissions", () => {
    expect(
      polarityMismatch(
        "Contractor may subcontract any work freely.",
        "Contractor shall not subcontract any work, except where approved in writing.",
      ),
    ).toEqual(["permitted vs prohibited (subcontract)"]);
    expect(
      polarityMismatch(
        "Contractor may subcontract work if approved in writing.",
        "Contractor shall not subcontract any work, except where approved in writing.",
      ),
    ).toEqual([]);
    expect(
      polarityMismatch(
        "Recipient must disclose Confidential Information.",
        "Recipient shall not disclose Confidential Information.",
      ),
    ).toEqual(["permitted vs prohibited (disclose)"]);
  });

  it("flags 2-character inline redlines (`<s>5%</s>`, `<s>甲方</s>`) unless deletion is disclosed", () => {
    const path = "/docs/redline.pdf";
    docCache.set({
      path,
      name: "redline.pdf",
      kind: "pdf",
      totalPages: 1,
      pages: [{ page: 1, text: "滞纳金比例为 <s>5%</s> 3%，由<s>甲方</s>乙方承担。", source: "native" }],
    });
    expect(struckOutMismatch(path, 1, [], "滞纳金比例为 5%", "滞纳金比例为 5%")).toEqual([
      "~~5%~~",
    ]);
    expect(
      struckOutMismatch(path, 1, [], "滞纳金比例为 5% 3%", "原 5% 已划掉改为 3%"),
    ).toEqual([]);
  });

  it("pools verified co-citations sharing the same claim span without letting unlocated quotes pass", async () => {
    const md =
      'Payment is 30% upfront and 70% on delivery 〔p2 "30% upfront"〕 〔p5 "70% on delivery"〕.';
    const firstAt = md.indexOf("〔p2");
    const secondAt = md.indexOf("〔p5");
    expect(claimBefore(md, firstAt)).toBe("Payment is 30% upfront and 70% on delivery");
    expect(claimBefore(md, secondAt)).toBe("Payment is 30% upfront and 70% on delivery");
    expect(coCitationsBefore(md, firstAt)).toEqual([{ pages: [5], quote: "70% on delivery" }]);
    expect(coCitationsBefore(md, secondAt)).toEqual([{ pages: [2], quote: "30% upfront" }]);

    // When only p2 is checked in isolation without a located sibling on p5, 70% is flagged:
    const isolated = withClaim(
      { status: "located", path: "/co.pdf", page: 2, rects: [], passage: "Deposit: 30% upfront." },
      claimBefore(md, firstAt),
      "30% upfront",
      "/co.pdf",
      coCitationsBefore(md, firstAt),
    );
    expect(isolated?.status).toBe("mismatch");
    expect(tallyCitations("/co.pdf", md).pending).toBe(2);
    void checkCitation;
  });

  it("keeps each page's digest when a multi-page read is shortened in history", () => {
    const batchOutput = {
      pages: [
        { page: 2, text: "# Deposit\n30% upfront " + "x".repeat(900) },
        { page: 5, text: "# Delivery\n14 days " + "y".repeat(900) },
        { page: 9, text: "# Governing Law\nNew York " + "z".repeat(900) },
      ],
    };
    const uiPruned = pruneToolOutputsForHistory([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-read",
            toolCallId: "t0",
            state: "output-available",
            input: { pages: "2, 5, 9" },
            output: batchOutput,
          },
        ],
      },
      { id: "u2", role: "user", parts: [{ type: "text", text: "follow up" }] },
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "ok" }] },
    ] as never);
    const summaryText = JSON.stringify(uiPruned[0]);
    expect(summaryText).toContain("pages 2, 5, 9");
    expect(summaryText).toContain("Deposit");
  });

  it("pins 'Ask about this' draft selections while ignoring off-screen selections on other pages", () => {
    const path = "/docs/paper.pdf";
    docCache.set({
      path,
      name: "paper.pdf",
      kind: "pdf",
      totalPages: 10,
      pages: Array.from({ length: 10 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1} body`, source: "native" })),
    });
    // Live selection on page 2 is ignored when viewing page 6:
    setActiveReaderSelection({ path, page: 2, text: "stale selection", kind: "text" });
    const instructionsOnP6 = buildViewContextInstructions({
      path,
      docName: "paper.pdf",
      viewingPage: 6,
      totalPages: 10,
      userText: "summarize this page",
      includeViewingPage: false,
    });
    expect(instructionsOnP6).not.toContain("stale selection");

    // Pinned draft selection is transferred into run-scoped context for Question 1,
    // cleared on run finish, and never leaks into Question 2:
    pinActiveReaderSelectionForDraft({
      path,
      page: 2,
      text: "pinned quote",
      kind: "region",
      pdfRect: { x: 10, y: 20, width: 120, height: 80 },
    });
    setActiveReaderSelection(null);
    const q1Ctx = {
      path,
      docName: "paper.pdf",
      viewingPage: 6,
      totalPages: 10,
      userText: "explain this figure",
      includeViewingPage: false,
    };
    beginAgentMessage(q1Ctx);
    expect(buildViewContextInstructions(q1Ctx)).toContain("pinned quote");
    expect(getRunOrActiveReaderSelection(path)?.text).toBe("pinned quote");

    // Question 1 finishes -> run selection clears:
    clearRunReaderSelection();
    expect(getRunOrActiveReaderSelection(path)).toBeNull();

    // Unrelated Question 2 on page 6 must NOT see the retired draft selection:
    const q2Ctx = {
      path,
      docName: "paper.pdf",
      viewingPage: 6,
      totalPages: 10,
      userText: "what is on page 6?",
      includeViewingPage: false,
    };
    beginAgentMessage(q2Ctx);
    expect(buildViewContextInstructions(q2Ctx)).not.toContain("pinned quote");
  });
});
