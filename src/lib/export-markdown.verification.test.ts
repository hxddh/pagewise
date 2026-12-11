import { describe, expect, it } from "vitest";
import { chatToMarkdown } from "./export-markdown";
import { citationsToText } from "./citations";
import type { CitationStatus } from "./citation-check-store";

const answer = (text: string) => [{ id: "a", role: "assistant", parts: [{ type: "text", text }] }] as never;

/** A check per quote, as the chips would have read it. */
const reads = (byQuote: Record<string, CitationStatus>) => ({
  read: (_md: string, c: { quote: string | null }) => (c.quote && byQuote[c.quote] ? { status: byQuote[c.quote]! } : null),
});

describe("the conversation export says what each citation's check found (v43.1)", () => {
  const text =
    'Rent is $5,000 〔p12 "monthly rent of $5,000"〕. The term is ten years 〔p13 "term of ten years"〕. ' +
    'Revenue was $9bn 〔p14 "revenue for the year"〕. Notice goes by post 〔p15 "by registered post"〕.';
  const statuses = reads({
    "monthly rent of $5,000": "located",
    "term of ten years": "unlocated",
    "revenue for the year": "mismatch",
  });

  it("a verified, a not-found and a mismatched citation no longer read alike", () => {
    const md = chatToMarkdown(answer(text), "a.pdf", "en", statuses);
    expect(md).toContain('[p. 12: “monthly rent of $5,000” — wording found on the page]');
    expect(md).toContain("[p. 13: “term of ten years” — wording not found in the page's text]");
    expect(md).toContain("[p. 14: “revenue for the year” — wording found, but a number in the claim is not in that passage]");
    // No check came back in time: said so, not passed off as found.
    expect(md).toContain("[p. 15: “by registered post” — not checked yet]");
  });

  it("names printed page labels as the Brief does", () => {
    const pageLabels = Array.from({ length: 20 }, (_, i) => (i < 12 ? ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"][i]! : String(i - 11)));
    const md = chatToMarkdown(answer(text), "a.pdf", "en", { pageLabels, ...statuses });
    // Physical page 12 is printed "xii"; physical 13 is printed "1".
    expect(md).toContain("[p. xii (sheet 12): “monthly rent of $5,000”");
    expect(md).toContain("[p. 1 (sheet 13): “term of ten years”");
  });

  it("in Chinese, pages and reasons are in Chinese", () => {
    const md = chatToMarkdown(answer(text), "a.pdf", "zh-CN", statuses);
    expect(md).toContain("[第 13 页: “term of ten years” — 在该页可提取文本中未找到这段文字]");
    expect(md).toContain("[第 12 页: “monthly rent of $5,000” — 原文已在页面上找到]");
  });

  it("without a document context the export is as before", () => {
    expect(chatToMarkdown(answer(text), "a.pdf")).toContain('[p. 12: “monthly rent of $5,000”]');
  });

  it("a copied answer (no options) keeps its plain markers", () => {
    expect(citationsToText('Fact 〔p3-4 "x y z w"〕.')).toBe("Fact  [pp. 3–4: “x y z w”].");
  });
});
