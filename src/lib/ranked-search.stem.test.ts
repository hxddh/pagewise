import { describe, expect, it } from "vitest";
import { rankPages, tokenize } from "./ranked-search";

describe("stemmer singular/plural agreement (v42.1)", () => {
  const pairs: Array<[string, string]> = [
    ["supply", "supplies"],
    ["family", "families"],
    ["quickly", "quick"],
    ["assembly", "assemblies"],
    ["anomaly", "anomalies"],
    ["warranty", "warranties"],
    ["indemnity", "indemnities"],
  ];
  it.each(pairs)("%s and %s share a stem", (a, b) => {
    expect(tokenize(a)).toEqual(tokenize(b));
  });

  it("finds a page that says 'supplies' when searching 'supply', as v41 did", () => {
    const docs = [
      { page: 1, text: "Buyer pays for all supplies delivered under this order." },
      { page: 2, text: "Nothing relevant here." },
    ];
    expect(rankPages(docs, "supply")[0]?.page).toBe(1);
    expect(rankPages([{ page: 1, text: "The supply of parts is monthly." }], "supplies")[0]?.page).toBe(1);
    expect(rankPages([{ page: 1, text: "All families are covered." }], "family")[0]?.page).toBe(1);
  });
});

describe("stemmer conflates -ed/-ing forms with the base word (v43.1)", () => {
  const groups: string[][] = [
    ["supply", "supplies", "supplied", "supplying"],
    ["ship", "ships", "shipped", "shipping"],
    ["lease", "leases", "leased", "leasing"],
    ["use", "uses", "used", "using"],
    ["apply", "applies", "applied", "applying"],
    ["plan", "plans", "planned", "planning"],
    ["commit", "committed", "committing"],
    ["make", "makes", "making"],
    ["date", "dates", "dated", "dating"],
    ["need", "needs", "needed", "needing"],
    ["pass", "passed", "passing"],
    ["focus", "focused", "focusing"],
    ["price", "prices", "priced", "pricing"],
    ["analysis", "analyses"],
  ];
  it.each(groups)("%s and its forms share a stem", (...forms) => {
    const stems = new Set(forms.map((f) => tokenize(f).join(" ")));
    expect([...stems]).toHaveLength(1);
  });

  it("a page that says 'shipped' ranks for 'shipping', and 'leasing' for 'lease'", () => {
    const docs = [
      { page: 1, text: "Nothing relevant here." },
      { page: 2, text: "Goods are shipped within ten days." },
      { page: 3, text: "Equipment leasing is excluded." },
    ];
    expect(rankPages(docs, "shipping")[0]?.page).toBe(2);
    expect(rankPages(docs, "lease")[0]?.page).toBe(3);
    expect(rankPages([{ page: 1, text: "Supplies supplied by the vendor." }], "supplying")[0]?.page).toBe(1);
  });
});

describe("ranked search folds accents and hyphenated compounds (v43.1)", () => {
  it.each([
    ["naive", "A naïve reading fails."],
    ["cafe", "Meet at the café."],
    ["societe", "Société Générale lends."],
    ["cooperation", "Full co-operation is required."],
    ["co-operation", "Full cooperation is required."],
    ["email", "Notices go by e-mail."],
  ])("'%s' ranks the page '%s'", (query, text) => {
    const docs = [
      { page: 1, text: "Nothing relevant here at all." },
      { page: 2, text },
    ];
    expect(rankPages(docs, query)[0]?.page).toBe(2);
  });

  it("tokenize keeps CJK as it was", () => {
    expect(tokenize("本协议适用中国法律")).toEqual(["本协", "协议", "议适", "适用", "用中", "中国", "国法", "法律"]);
    expect(tokenize("がか")).toEqual(["がか"]);
    expect(tokenize("한국어")).toEqual(["한국", "국어"]);
  });

  it("line-wrap hyphens still give the joined word and its parts", () => {
    expect(tokenize("web- proxy", { includeHyphenParts: true })).toEqual(expect.arrayContaining(["web", "proxy", "webproxy"]));
  });
});
