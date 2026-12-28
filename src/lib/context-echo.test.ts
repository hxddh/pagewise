import { describe, expect, it, vi } from "vitest";
import { buildViewContextInstructions } from "./agent-view-context";
import { renderReadText } from "./agent-tools/model-output";
import { answerAsShown, stripContextEcho, stripEchoFromParts } from "./context-echo";

vi.mock("./pdf", () => ({}));

const read = renderReadText({
  pages: [{ page: 3, text: "The warranty is 36 months." }],
  budget: { usedTokens: 3490, maxTokens: 18022, scansLeft: 10 },
});
const view = buildViewContextInstructions({
  docName: "contract-zh.pdf",
  totalPages: 6,
  viewingPage: 1,
  path: "/d/contract-zh.pdf",
} as never);

describe("the app's own lines, copied into an answer (48.0)", () => {
  it("takes out what the tool results and the question's context really say", () => {
    const answer = `质保期为三十六个月。\n\n${read}${view}\n\nDocument map:\n- Outline: p1 合同 | p2 第三条\n- Tables on pp. 1, 3`;
    expect(answer).toContain("Budget: usedTokens 3490");
    expect(answer).toContain("Active document:");
    // The page's words the model repeated are its answer; only the frame around them goes.
    expect(stripContextEcho(answer)).toBe("质保期为三十六个月。\n\nThe warranty is 36 months.");
  });

  it("takes out the marker's example, and the citation note's last request", () => {
    expect(stripContextEcho('我无法提供〔pN "exact words from page N"〕的引用。')).toBe("我无法提供的引用。");
    expect(
      stripContextEcho("Done.\nRead the pages, then reply with one line per citation and nothing else: the citation"),
    ).toBe("Done.");
  });

  it("takes the tags off a citation, and leaves words that are struck out (56.0)", () => {
    const m = '〔p2 "验收〔2024〕3号"〕';
    expect(answerAsShown(`| 起算 | 最终验收合格之日起 <s>${m}</s> |`)).toBe(`| 起算 | 最终验收合格之日起 ${m} |`);
    expect(answerAsShown(`A ~~${m} 〔p3 "b"〕~~.`)).toBe(`A ${m} 〔p3 "b"〕.`);
    expect(answerAsShown(`A <sup><s>${m}</s></sup>.`)).toBe(`A ${m}.`);
    for (const kept of [`<s>六十日</s> 三十日 ${m}`, `~~六十日 ${m}~~`, `a < b ${m}`]) expect(answerAsShown(kept)).toBe(kept);
  });

  it("leaves an answer that talks about the same things alone, byte for byte", () => {
    const answer =
      'Budget: the contract sets 4,368,000 for equipment 〔p1 "4,368,000"〕.\n\n\n- Outline: three parts\n- Tables on page 3 list prices\nActive document: the signed copy.\n---\np12 → see the appendix';
    expect(stripContextEcho(answer)).toBe(answer);
    expect(answerAsShown(answer)).toBe(answer);
  });

  it("takes out correction lines that could not be placed, only after the check", () => {
    const loose = "p12 → The abstract claims 7.4%";
    const parts = [
      { type: "text", text: `First.\n${loose}` },
      { type: "steering-message", id: "citation-check" },
      { type: "text", text: `${loose}\np12-13 → up to 18.9%` },
    ];
    const out = stripEchoFromParts(parts, (p) => p.type === "steering-message");
    expect(out[0]!.text).toContain(loose);
    expect(out[2]!.text).toBe("");
    const clean = [{ type: "text", text: "First." }];
    expect(stripEchoFromParts(clean, () => false)).toBe(clean);
  });
});

describe("an answer that reads like the document map (48.0)", () => {
  it.each(["- Tables on pp. 3, 7", "- Figures on pp. 2-4", "- PDF annotations on p3: two notes"])("keeps %s", (line) => {
    expect(stripContextEcho(line)).toBe(line);
  });
});
