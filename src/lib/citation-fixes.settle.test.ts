import { describe, expect, it } from "vitest";
import { CITATION_CHECK_ID, CITATION_MISSING_ID, CITATION_UNREAD_ID, fixCitations, withoutFixLines } from "./citation-fixes";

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

describe("a correction that is not one leaves the sentence as it is (56.0)", () => {
  const answer = '质保期为三十六个月 〔p3 "共36个月"〕。从最终验收合格之日起算 〔p3 "自最终验收合格之日起"〕。设备由乙方安装。';
  const bad = '〔p3 "共36个月"〕';
  const run = (first: string, line: string) => fixCitations([t(first), steer(`${CITATION_CHECK_ID}:1`), t(line)]);
  const said = (first: string, line: string) => run(first, line).parts.filter((p) => p.type === "text").map((p) => p.text);

  it("changes the marker alone when only a citation comes back", () => {
    const right = '〔p3 "质保期为最终验收合格之日起三十六个月"〕';
    expect(said(answer, `${bad} → ${right}`)).toEqual([answer.replace(bad, right)]);
    expect(said(answer, `${bad} → <s>${right}</s>。`)).toEqual([answer.replace(bad, right)]);
    const row = `| 质保期 | 三十六个月 ${bad} |\n| 起算 | 验收 〔p3 "验收"〕 |`;
    expect(said(row, `${bad} → ${right}`)).toEqual([row.replace(bad, right)]);
    expect(run(answer, `${bad} → ${right}`)).toMatchObject({ applied: 1, corrected: 1, removed: 0 });
  });

  it("keeps the failed quote when the new one is about something else, or is the same", () => {
    for (const line of [`${bad} → 〔p5 "附件为不可分割的组成部分"〕`, `${bad} → ${bad}`, `${bad} → 〔p5〕`]) {
      expect(said(answer, line)).toEqual([answer]);
      expect(run(answer, line)).toMatchObject({ applied: 0, corrected: 0 });
    }
  });

  it("does not put a sentence about something else in its place", () => {
    expect(said(answer, `${bad} → 本合同一式陆份 〔p6 "本合同一式陆份"〕。`)).toEqual([answer]);
    const en = 'The warranty lasts 36 months 〔p3 "thirty six"〕. The rest follows.';
    expect(said(en, '〔p3 "thirty six"〕 → This Agreement is made in six copies 〔p6 "six copies"〕.')).toEqual([en]);
    // One value for another shares no word, and is a correction all the same.
    expect(said("| Fee | $500 〔p3 \"$500\"〕 |", '〔p3 "$500"〕 → $450 〔p3 "$450"〕')).toEqual(['| Fee | $450 〔p3 "$450"〕 |']);
    expect(said("| CEO | Ann Lee 〔p3 \"Ann\"〕 |", '〔p3 "Ann"〕 → Bo Chan 〔p3 "Bo Chan"〕')).toEqual(['| CEO | Bo Chan 〔p3 "Bo Chan"〕 |']);
  });

  it("says a statement was taken out, never that it was corrected", () => {
    expect(run(answer, `${bad} → `)).toMatchObject({ applied: 1, corrected: 0, removed: 1 });
    // Another citation still stands for the sentence: it stays.
    const two = '质保期为三十六个月 〔p3 "共36个月"〕〔p4 "质保三年"〕。从最终验收合格之日起算。设备由乙方安装。';
    expect(said(two, `${bad} →`)).toEqual([two]);
  });

  it("counts a quote once, and only the ones a rewritten answer changed", () => {
    expect(run(answer, `${bad} → 质保期为三年 〔p3 "三年"〕。\n${bad} → 质保期为三年 〔p3 "三年"〕。`).corrected).toBe(1);
    const first = 'The fee is 5% 〔p4 "five percent"〕. It is paid yearly. It is not refunded.';
    expect(run(first, first.replace("p4", "p6")).corrected).toBe(1);
    expect(run(first, `${first} Thanks.`).corrected).toBe(0);
  });
});

describe("a correction line in a shape of the model's own (58.0)", () => {
  const note = steer(`${CITATION_CHECK_ID}:1`);
  const first = 'The fee is 5% 〔p4 "five percent"〕. Done.';

  it("is put on its sentence, with the arrow inside the brackets, or with none", () => {
    for (const line of [
      '〔p4 "five percent" → The fee is 7% 〔p4 "seven percent"〕.〕',
      'p4 "five percent" → The fee is 7% 〔p4 "seven percent"〕.',
      '- p4 “five percent” -> The fee is 7% 〔p4 "seven percent"〕.',
      '【p4 "five percent"】 → The fee is 7% 〔p4 "seven percent"〕.',
    ]) expect(settled(t(first), note, t(line)), line).toEqual(['The fee is 7% 〔p4 "seven percent"〕. Done.']);
  });

  it("is never shown when it has no place, and a sentence without its quote is not put in", () => {
    const row = '|甲方|每日万分之三〔p3 "每逾期一日按逾期付款金额的万分之三"〕|';
    expect(settled(t(row), note, t('〔p3 "每逾期一日按逾期付款金额的万分之三" → 乙方应在收到每期付款前向甲方开具发票。〕\n\n〔p4 "别处" → 别的。〕'))).toEqual([row]);
    const plain = "质保期为三十六个月。〔p3〕";
    expect(settled(t(plain), note, t("p3 → 质保期为最终验收合格之日起三十六个月。\n\np3 6.2 → 别的。"))).toEqual([plain]);
    expect(withoutFixLines('Fine.\np6 "Where admission does not')).toBe("Fine.");
    expect(withoutFixLines('〔p3 "a b c" → d〕')).toBe("");
  });
});
