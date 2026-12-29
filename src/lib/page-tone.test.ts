/** A drawn page is the colour the blank one before it was (57.0): the tone's filter makes its surface of white. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tokens = readFileSync("src/styles/tokens.css", "utf8");

/** White through a chain of CSS filters, by the matrices of the Filter Effects specification, clamped at each step. */
function white(filter: string): number[] {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  let c = [1, 1, 1];
  for (const [, name, raw] of filter.matchAll(/([\w-]+)\(([\d.]+)(?:deg)?\)/g)) {
    const a = Number(raw);
    const [r, g, b] = c as [number, number, number];
    if (name === "brightness") c = c.map((v) => v * a);
    else if (name === "contrast") c = c.map((v) => (v - 0.5) * a + 0.5);
    else if (name === "invert") c = c.map((v) => v * (1 - 2 * a) + a);
    else if (name === "sepia") {
      const mix = (from: number, x: number, y: number, z: number) => from * (1 - a) + (x * r + y * g + z * b) * a;
      c = [mix(r, 0.393, 0.769, 0.189), mix(g, 0.349, 0.686, 0.168), mix(b, 0.272, 0.534, 0.131)];
    } else if (name !== "hue-rotate") throw new Error(`no matrix here for ${name}`); // turns a grey into itself
    c = c.map(clamp);
  }
  return c.map((v) => Math.round(v * 255));
}

describe("the page tones (57.0)", () => {
  it.each(["warm", "dim"])("%s", (tone) => {
    const rule = new RegExp(`\\[data-page="${tone}"\\] \\{([^}]*)\\}`).exec(tokens)![1]!;
    const surface = /--page-surface: #(\w{6})/.exec(rule)![1]!.match(/../g)!.map((h) => parseInt(h, 16));
    const drawn = white(/--page-filter: ([^;]*);/.exec(rule)![1]!);
    drawn.forEach((v, i) => expect(Math.abs(v - surface[i]!)).toBeLessThanOrEqual(1));
  });
});
