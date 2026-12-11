import { describe, expect, it } from "vitest";
import { foldWithMap, searchDocumentPages } from "./document-search";
import { searchForAgent } from "../document/search";

const page = (text: string, n = 1) => ({ page: n, text }) as never;

describe("search folds Latin diacritics (v43.1)", () => {
  it.each([
    ["naive", "A naïve reading of clause 4 fails."],
    ["cafe", "Meet at the café on the corner."],
    ["societe", "Société Générale is the lender."],
    ["Societe Generale", "Société Générale is the lender."],
    ["über", "Uber pays the fee."],
  ])("%s finds %s", (query, text) => {
    expect(searchDocumentPages([page(text)], query, 200)).toHaveLength(1);
  });

  it("the hit's match and index cover the accented characters themselves", () => {
    const text = "A naïve reading of the Société clause.";
    const [hit] = searchDocumentPages([page(text)], "naive", 200);
    expect(hit?.match).toBe("naïve");
    expect(hit?.index).toBe(text.indexOf("naïve"));
    const [soc] = searchDocumentPages([page(text)], "societe", 200);
    expect(soc?.match).toBe("Société");
  });

  it("a decomposed accent (letter + combining mark) folds as the precomposed one", () => {
    const { folded, map } = foldWithMap("naïve x");
    expect(folded).toBe("naive x");
    // `v` sits after the dropped mark: index 4 in the source.
    expect(map[3]).toBe(4);
  });

  it("CJK keeps its marks: が is not か, and Hangul is not split", () => {
    expect(searchDocumentPages([page("これはかです")], "が", 200)).toHaveLength(0);
    expect(searchDocumentPages([page("これはがです")], "が", 200)).toHaveLength(1);
    expect(foldWithMap("한국어").folded).toBe("한국어");
    expect(searchDocumentPages([page("본 계약은 한국어로 작성된다")], "한국어", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("本协议 适用 中国法律")], "本协议适用", 200)).toHaveLength(1);
  });

  it("the assistant's search finds the accented page too", () => {
    const hits = searchForAgent([page("Nothing here.", 1), page("The Société must notify.", 2)] as never, "societe");
    expect(hits.map((h) => h.page)).toEqual([2]);
  });
});

describe("search joins hyphenated compounds (v43.1)", () => {
  it("cooperation finds co-operation and the reverse", () => {
    expect(searchDocumentPages([page("Full co-operation is required.")], "cooperation", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("Full cooperation is required.")], "co-operation", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("Send it by e-mail.")], "email", 200)).toHaveLength(1);
  });

  it("the match spans the hyphen in the source", () => {
    const text = "Full co-operation is required.";
    const [hit] = searchDocumentPages([page(text)], "cooperation", 200);
    expect(hit?.match).toBe("co-operation");
    expect(hit?.index).toBe(text.indexOf("co-operation"));
  });

  it("line-wrap hyphenation still joins, and ranges and minus signs are kept", () => {
    expect(searchDocumentPages([page("we will im-\nprove it")], "improve", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("from 2019-2020 on")], "2019-2020", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("from 2019-2020 on")], "20192020", 200)).toHaveLength(0);
    expect(searchDocumentPages([page("pages A–B")], "AB", 200)).toHaveLength(0);
  });

  it("the assistant's word-start search still finds the second half of a compound", () => {
    const hits = searchForAgent([page("The non-compete clause binds.", 3)] as never, "compete");
    expect(hits[0]?.page).toBe(3);
    expect(hits[0]?.match).toBeUndefined();
  });
});
