import { describe, expect, it } from "vitest";
import { seedDraft } from "./active-selection";

describe("seedDraft (Ask about this, v31.1)", () => {
  it("seeds an empty draft with the quote", () => {
    expect(seedDraft("", null, '"alpha"')).toBe('"alpha" ');
  });

  it("replaces an unsent quote instead of piling a second one on", () => {
    const first = seedDraft("", null, '"alpha"');
    expect(seedDraft(first, '"alpha"', '"beta"')).toBe('"beta" ');
  });

  it("keeps the reader's own words around the replaced quote", () => {
    expect(seedDraft('"alpha" what does this mean?', '"alpha"', '"beta"')).toBe(
      '"beta" what does this mean?',
    );
  });

  it("adds to what the reader typed when no earlier quote is left in it", () => {
    expect(seedDraft("compare with", '"alpha"', '"beta"')).toBe('compare with "beta" ');
  });
});
