import { describe, expect, it } from "vitest";
import {
  NOT_IN_DOCUMENT_MARK,
  citationsToText,
  extractCitations,
  extractMalformedCitations,
  hasNotInDocumentMark,
  hideOpenCitation,
  stripCitations,
} from "./citations";
import { isUncitedFactualAnswer } from "./run-citation-check";
import { answerSentences } from "./answer-sentences";
import { SYSTEM_INSTRUCTIONS } from "./agent";

/**
 * The model declares "the document does not contain this" itself (v44), in
 * any language, instead of a regex guessing it from English or Chinese words.
 */
describe("〔—〕: not in the document", () => {
  it("is what the system prompt asks for", () => {
    expect(SYSTEM_INSTRUCTIONS).toContain(NOT_IN_DOCUMENT_MARK);
  });

  it("is a marker, not a citation and not a malformed one", () => {
    const answer = "Das Dokument nennt keine Vertragsstrafe〔—〕.";
    expect(hasNotInDocumentMark(answer)).toBe(true);
    expect(hasNotInDocumentMark("〔 - 〕 and 〔–〕")).toBe(true);
    expect(hasNotInDocumentMark('A fee〔p2 "fee"〕.')).toBe(false);
    expect(extractCitations(answer)).toEqual([]);
    expect(extractMalformedCitations(answer)).toEqual([]);
  });

  it("settles a refusal in languages the fallback regex cannot read", () => {
    const de = "Das Dokument enthält keine Angaben zu einer Vertragsstrafe oder einer Kündigungsgebühr. Es regelt nur die Laufzeit.";
    const ja = "この文書には違約金についての記載がありません。契約期間のみが定められています。";
    // Without the mark, the regex fallback misreads them as uncited claims…
    expect(isUncitedFactualAnswer(de)).toBe(true);
    expect(isUncitedFactualAnswer(ja)).toBe(true);
    // …with it, the model's own word settles it.
    expect(isUncitedFactualAnswer(de.replace("gebühr.", "gebühr〔—〕."))).toBe(false);
    expect(isUncitedFactualAnswer(ja.replace("ありません。", "ありません〔—〕。"))).toBe(false);
  });

  it("keeps the regex as the fallback for a model that does not mark", () => {
    expect(isUncitedFactualAnswer("The document does not mention any termination fee.")).toBe(false);
    expect(isUncitedFactualAnswer("文档中未提及任何违约金条款。")).toBe(false);
  });

  it("is hidden while half-streamed, and dropped from text that leaves the app", () => {
    expect(hideOpenCitation("No fee is named〔—")).toBe("No fee is named");
    expect(hideOpenCitation("No fee is named〔")).toBe("No fee is named");
    expect(hideOpenCitation("财税〔2024")).toBe("财税〔2024");
    expect(stripCitations("No fee is named〔—〕.")).toBe("No fee is named.");
    // Stopped inside a marker (54.0).
    expect(stripCitations('The term is 36 months 〔p2 "36 mo').trim()).toBe("The term is 36 months");
    expect(citationsToText('The term is 36 months 〔p2 "36 mo').trim()).toBe("The term is 36 months");
    expect(citationsToText('No fee〔—〕; a term〔p2 "36 months"〕.')).toBe('No fee; a term [p. 2: “36 months”].');
  });

  it("is not counted as an unchecked sentence under the answer", () => {
    const rows = answerSentences('No fee is named〔—〕. The term is 36 months〔p2 "36 months"〕.');
    expect(rows.map((r) => r.text)).toEqual(["The term is 36 months."]);
  });
});

// Codex on #229: the marker exempts the sentence it ends, not the answer.
describe("a marked absence beside uncited figures", () => {
  it("still asks for citations for the factual sentences", () => {
    const answer =
      "Eine Vertragsstrafe ist im Dokument nicht festgelegt 〔—〕. Der Umsatz betrug 12,4 Mio. EUR im Jahr 2024. Der Gewinn lag bei 1,8 Mio. EUR. Die Schulden beliefen sich auf 5,2 Mio. EUR.";
    expect(isUncitedFactualAnswer(answer)).toBe(true);
  });
  it.each([
    "合同中没有明确规定甲方的保密义务。记录此信息的依据为合同各条款，均未涉及甲方保密义务的相关内容。〔—〕",
    "The document does not contain information about the programming language used to implement the filter. Therefore, there is no information to support a statement about which programming language the filter is written in. 〔—〕",
  ])("does not ask an absence said twice for its quote (58.0)", (answer) => {
    expect(isUncitedFactualAnswer(answer)).toBe(false);
  });
  it("counts a table by its rows: cited rows with long cells are cited (58.0)", () => {
    const row = (n: number, cite: string) => `| 第 ${n} 期 | 合同签订并收到发票后支付。逾期的，每日计收违约金。累计不超过百分之五。 | ${n * 10}%${cite} |`;
    const table = (cite: string) => ["| 期次 | 付款条件与违约责任说明 | 比例 |", "|---|---|---|", row(1, cite), row(2, cite), row(3, cite)].join("\n");
    expect(isUncitedFactualAnswer(table('〔p3 "第一期"〕'))).toBe(false);
    expect(isUncitedFactualAnswer(table(""))).toBe(true);
  });
  it("lets an answer that is only marked absences stand", () => {
    expect(
      isUncitedFactualAnswer(
        "Eine Vertragsstrafe ist im Dokument nicht festgelegt 〔—〕. Auch eine Kündigungsfrist wird nirgends genannt 〔—〕.",
      ),
    ).toBe(false);
  });
});
