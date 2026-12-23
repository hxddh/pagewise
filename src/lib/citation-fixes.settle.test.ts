import { describe, expect, it } from "vitest";
import { CITATION_CHECK_ID, CITATION_MISSING_ID, CITATION_UNREAD_ID, fixCitations } from "./citation-fixes";

type P = { type: string; text?: string; id?: string };
const t = (text: string): P => ({ type: "text", text });
const steer = (id: string): P => ({ type: "steering-message", id });
const tool: P = { type: "tool-readPages" };
const settled = (...parts: P[]) => fixCitations(parts, { finished: true }).parts.filter((p) => p.type === "text").map((p) => p.text);

describe("what the reader is left with after the app's own notes (48.0)", () => {
  const gaveUp = t("文档中未提及违约金。〔—〕");

  it("takes a short answer read from the pages over 'not in the document'", () => {
    expect(settled(gaveUp, steer(CITATION_UNREAD_ID), tool, t('违约金为5%。〔p7 "违约金5%"〕'))).toEqual(['违约金为5%。〔p7 "违约金5%"〕']);
    expect(settled(t("Not in the document. 〔—〕"), steer(CITATION_UNREAD_ID), tool, t("It is $500."))).toEqual(["It is $500."]);
  });

  it("keeps the answer when the model only said what it would read", () => {
    expect(settled(gaveUp, steer(CITATION_UNREAD_ID), t("I'll read those pages now."), tool)).toEqual([gaveUp.text]);
    expect(settled(gaveUp, steer(CITATION_UNREAD_ID), t("I'll read those pages now."))).toEqual([gaveUp.text]);
  });

  it("does not take the reply to the reader's own next words for the rewrite", () => {
    const answer = t("The term is three years from the date of signing.");
    expect(
      settled(answer, steer(CITATION_MISSING_ID), t("The term is three years from the day it is signed."), steer("reader-1"), t("Yes, it can be renewed once.")),
    ).toEqual([answer.text, "Yes, it can be renewed once."]);
  });

  it("shows one answer when the model wrote the whole of it again instead of its corrections", () => {
    const first = 'The fee is 5% 〔p4 "five percent"〕. It is paid yearly. It is not refunded.';
    const again = first.replace("p4", "p6");
    expect(settled(t(first), steer(`${CITATION_CHECK_ID}:1`), t(first))).toEqual([first]);
    expect(settled(t(first), steer(`${CITATION_CHECK_ID}:1`), t(again))).toEqual([again]);
    // A remark about the citation is not the answer again.
    const remark = 'I checked 〔p4 "five percent"〕 and the page does say so, word for word.';
    expect(settled(t(first), steer(`${CITATION_CHECK_ID}:1`), t(remark))).toEqual([first, remark]);
  });
});
