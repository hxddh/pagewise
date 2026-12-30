import { describe, expect, it } from "vitest";
import { hasFormula, plainWords } from "./plain-formula";

describe("what the assistant wrote, as plain text (58.0)", () => {
  it("says a formula in characters", () => {
    expect(plainWords("with $\\tau = 0.07$")).toBe("with τ = 0.07");
    expect(plainWords("**Loss** \\(\\frac{\\Delta x}{2} \\leq \\mathrm{max}\\)")).toBe("Loss Δ x/2 ≤ max");
    expect(plainWords("$$\\omega \\times \\sigma$$ and $\\foo$")).toBe("ω × σ and foo");
  });

  it("leaves amounts alone", () => {
    for (const text of ["It fell from $5 to $6.", "$1,200 and $80"]) {
      expect(hasFormula(text)).toBe(false);
      expect(plainWords(text)).toBe(text);
    }
  });
});
