import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { plainIfSame, withPlainProfiles } from "./pdf-worker.mjs";

const plain = { gray: "gray", rgb: "rgb" };
/** A profile that shows `to(r, g, b)`. */
const profile = (to) => ({
  getRgbItem: (src, _from, dest) => dest.set(to(...(src.length === 1 ? [src[0], src[0], src[0]] : src).map((n) => Math.round(n * 255)))),
});

it("takes a profile that changes nothing for the plain space, and keeps every other", () => {
  const near = profile((r, g, b) => [Math.min(255, r + 2), Math.max(0, g - 1), b]);
  expect(plainIfSame(near, 3, plain)).toBe("rgb");
  expect(plainIfSame(near, 1, plain)).toBe("gray");
  // Only saturated colours move: a wide-gamut profile agrees along the greys.
  const wide = profile((r, g, b) => [Math.min(255, r + Math.round((r - g) * 0.2) + (r > g ? 3 : 0)), g, b]);
  expect(plainIfSame(wide, 3, plain)).toBe(wide);
  const gamma = profile((r) => Array(3).fill(Math.round(255 * (r / 255) ** 1.2)));
  expect(plainIfSame(gamma, 1, plain)).toBe(gamma);
  expect(plainIfSame(near, 4, plain)).toBe(near);
});

it("finds its place in the pdf.js that is installed, and says so when it cannot", () => {
  const worker = readFileSync("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", "utf8");
  const made = withPlainProfiles(worker);
  expect(made.length).toBeGreaterThan(worker.length);
  expect(made).toContain("plainIfSame(icc");
  expect(() => withPlainProfiles("nothing of the kind")).toThrow("found 0");
});
