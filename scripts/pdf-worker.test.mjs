import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { noteGlyph, placesOf, plainIfSame, withPlaces, withPlainProfiles } from "./pdf-worker.mjs";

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

describe("the letters' places (60.0)", () => {
  /** A run as pdf.js reads it: each part `[letters, advance, the gap after it]`, in points; `" "` is a space pdf.js puts in. */
  const read = (parts) => {
    const item = { str: [], transform: [10, 0, 0, 10, 100, 50], prevTransform: null, textAdvanceScale: 1, vertical: false, totalWidth: 0 };
    let x = 100;
    for (const [letters, advance, gap = 0] of parts) {
      if (letters === " ") {
        item.str.push(" ");
        x += advance;
        continue;
      }
      item.prevTransform = [10, 0, 0, 10, x + advance, 50];
      noteGlyph(item, letters, advance);
      x += advance + gap;
      item.totalWidth = x - gap - 100;
    }
    return item;
  };

  it("are each glyph's own, and a wide space is the space's", () => {
    expect(placesOf(read([["a", 10], ["b", 10], [" ", 70], ["c", 10]]), "ab c")).toEqual([0, 1000, 2000, 9000, 10000]);
  });

  it("share a ligature out among its letters", () => {
    expect(placesOf(read([["o", 20], ["\ufb01", 60], ["t", 20]]), "ofit")).toEqual([0, 2000, 5000, 8000, 10000]);
  });

  it("run from the right in Hebrew, and are left out where the order is mixed", () => {
    expect(placesOf(read([["\u05d2", 20], ["\u05d1", 30], ["\u05d0", 50]]), "\u05d0\u05d1\u05d2")).toEqual([10000, 5000, 2000, 0]);
    expect(placesOf(read([["\u05d2", 20], ["a", 30], ["b", 50]]), "ab\u05d2")).toBeUndefined();
  });

  it("are noted anew for the next run", () => {
    const item = read([["a", 10], ["b", 10]]);
    placesOf(item, "ab");
    item.str.length = 0;
    item.prevTransform = [10, 0, 0, 10, 110, 50];
    noteGlyph(item, "c", 10);
    item.totalWidth = 10;
    expect(placesOf(item, "c")).toEqual([0, 10000]);
  });

  it("go into the pdf.js that is installed beside the shortcut, and say so when they cannot", () => {
    const worker = readFileSync("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", "utf8");
    const made = withPlaces(withPlainProfiles(worker));
    expect([/\|\|noteGlyph\(\w+,\w+,\w+\);/, /\{at:placesOf\(\w+,\w+\.str\),str:/].map((place) => place.test(made))).toEqual([true, true]);
    expect(() => withPlaces("nothing of the kind")).toThrow("found 0,0");
  });
});
