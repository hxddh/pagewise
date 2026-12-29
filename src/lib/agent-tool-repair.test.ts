import { describe, it, expect } from "vitest";
import { coerceNumericToolInput } from "./agent-tool-repair";

describe("coerceNumericToolInput", () => {
  it("coerces a single string-encoded numeric field", () => {
    expect(coerceNumericToolInput('{"page":"5"}')).toBe('{"page":5}');
  });

  it("coerces multiple numeric fields and leaves non-numeric fields untouched", () => {
    const out = coerceNumericToolInput('{"page":"2","figure":"1","path":"/a.pdf"}');
    expect(JSON.parse(out!)).toEqual({ page: 2, figure: 1, path: "/a.pdf" });
  });

  it("takes a whole entry with no op for a new one, and guesses nothing about one with an id (58.0)", () => {
    const entry = { claim: "Thirty-six months.", pages: [3], evidence: "thirty-six months" };
    expect(JSON.parse(coerceNumericToolInput(JSON.stringify(entry))!)).toEqual({ op: "add", ...entry });
    expect(coerceNumericToolInput(JSON.stringify({ ...entry, id: "3fa85f" }))).toBeNull();
    expect(JSON.parse(coerceNumericToolInput(JSON.stringify({ ...entry, id: "warranty_period" }))!)).toEqual({ op: "add", ...entry });
    expect(coerceNumericToolInput(JSON.stringify({ claim: entry.claim }))).toBeNull();
  });

  it("leaves out a field filled in with nothing (58.0)", () => {
    const marks = [{ page: 2, quote: "within thirty days" }];
    expect(JSON.parse(coerceNumericToolInput(JSON.stringify({ marks, quote: "", page: 1 }))!)).toEqual({ marks, page: 1 });
  });

  it("coerces maxChars and offset", () => {
    const out = coerceNumericToolInput('{"page":3,"offset":"120","maxChars":"6000"}');
    expect(JSON.parse(out!)).toEqual({ page: 3, offset: 120, maxChars: 6000 });
  });

  it("coerces maxResults (search)", () => {
    const out = coerceNumericToolInput('{"query":"term","maxResults":"100"}');
    expect(JSON.parse(out!)).toEqual({ query: "term", maxResults: 100 });
  });

  it("returns null when all numeric fields are already numbers", () => {
    expect(coerceNumericToolInput('{"page":5,"maxChars":6000}')).toBeNull();
  });

  it("returns null for non-numeric string values", () => {
    expect(coerceNumericToolInput('{"page":"abc"}')).toBeNull();
    expect(coerceNumericToolInput('{"page":""}')).toBeNull();
    expect(coerceNumericToolInput('{"page":"  "}')).toBeNull();
  });

  it("ignores unrelated string fields", () => {
    expect(coerceNumericToolInput('{"query":"invoice total"}')).toBeNull();
  });

  it("returns null for unparseable or non-object input", () => {
    expect(coerceNumericToolInput("not json")).toBeNull();
    expect(coerceNumericToolInput("[1,2,3]")).toBeNull();
    expect(coerceNumericToolInput("42")).toBeNull();
    expect(coerceNumericToolInput("null")).toBeNull();
  });
});
