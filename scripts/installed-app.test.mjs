import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { darkestUnderMark, decodePng, fixturePdf, launchTimes, lightsTilt, markShare } from "./installed-app.mjs";

const chunk = (type, body) => {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, "latin1");
  body.copy(out, 8);
  return out;
};

/** A PNG whose rows use every filter in turn. */
function png(width, height, at) {
  const rows = [];
  const px = (x, y) => (x < 0 || y < 0 ? [0, 0, 0] : at(x, y));
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const [pa, pb, pc] = [p - a, p - b, p - c].map(Math.abs);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = y % 5;
    const row = [f];
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const [l, u, d] = [px(x - 1, y)[c], px(x, y - 1)[c], px(x - 1, y - 1)[c]];
        row.push((px(x, y)[c] - [0, l, u, (l + u) >> 1, paeth(l, u, d)][f]) & 255);
      }
    }
    rows.push(Buffer.from(row));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.alloc(8), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

describe("the installed-app check (48.0)", () => {
  it("reads a screenshot's pixels through every PNG filter", () => {
    const at = (x, y) => [(x * 37 + y * 11) & 255, (x * y * 7) & 255, (200 - x * 3 + y) & 255];
    const { pixels } = decodePng(png(13, 11, at));
    for (let y = 0; y < 11; y++) for (let x = 0; x < 13; x++) expect([...pixels.subarray((y * 13 + x) * 3, (y * 13 + x) * 3 + 3)]).toEqual(at(x, y));
  });

  it("finds the document's colour, and not in a screen that has none", () => {
    const page = png(10, 10, (x, y) => (x < 3 && y < 5 ? [217, 13, 153] : [24, 24, 27]));
    expect(markShare(decodePng(page))).toBe(0.15);
    // The app's own blues, reds and white, and a runner's desktop.
    const palette = [[255, 255, 255], [37, 99, 235], [220, 38, 38], [0, 120, 215], [16, 124, 16], [128, 60, 200]];
    expect(markShare(decodePng(png(6, 1, (x) => palette[x])))).toBe(0);
  });

  it("measures the window's buttons against the title (50.0)", () => {
    const window = (lights, zoom = lights) => {
      const discs = [[255, 95, 87], [254, 188, 46], [40, 200, 64]];
      return decodePng(png(220, 100, (x, y) => {
        const n = [16, 39, 62].findIndex((c) => Math.hypot(x - c, y - (c === 62 ? zoom : lights)) <= 7);
        if (n >= 0) return discs[n];
        return y >= 49 && y <= 60 && x >= 87 && x < 150 && x % 3 ? [29, 29, 31] : [246, 246, 246];
      }));
    };
    expect(lightsTilt(window(46))).toBeCloseTo(-8.5);
    expect(Math.abs(lightsTilt(window(55)))).toBeLessThan(1);
    // Two level and one not is not level (51.0).
    expect(lightsTilt(window(55, 47))).toBeLessThan(-7);
    expect(lightsTilt(decodePng(png(120, 95, () => [246, 246, 246])))).toBeNull();
  });

  it("says how dark the words under the highlight are, the margin's dot and the word it stops short of left out (61.0)", () => {
    const shot = (ink) =>
      darkestUnderMark(
        decodePng(
          png(200, 30, (x, y) => {
            if (y < 8 || y > 20) return [255, 255, 255];
            if (x > 180 && x < 185) return [255, 176, 0];
            if (x > 101 && x < 105) return [0, 0, 0];
            if (x < 20 || x > 100) return [255, 255, 255];
            return x % 5 === 0 ? ink : [255, 232, 156];
          }),
        ),
      );
    expect(shot([0, 0, 0])).toBe(0);
    expect(shot([140, 117, 41])).toBe(140);
    expect(darkestUnderMark(decodePng(png(200, 30, () => [255, 255, 255])))).toBeNull();
  });

  it("writes a PDF whose cross-reference table points at its objects", () => {
    const pdf = fixturePdf().toString("latin1");
    const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o, o + 7)).toBe(`${i + 1} 0 obj`));
    expect(Number(pdf.match(/startxref\n(\d+)/)[1])).toBe(pdf.indexOf("xref\n0 7"));
  });
});

describe("how long the installed app took (52.0)", () => {
  it("reads each launch's lines from its own start, and says what was not written", () => {
    const text = "start 1000\r\nwindow 1400\npage 2100\nstart 9000\nwindow 9300\n";
    expect(launchTimes(text)).toEqual([{ window: 400, page: 1100 }, { window: 300, page: undefined }]);
    expect(launchTimes("start 5\n")).toEqual([{ window: undefined, page: undefined }]);
  });
});
