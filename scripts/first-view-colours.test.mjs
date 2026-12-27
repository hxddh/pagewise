import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const rust = readFileSync("src-tauri/src/first_view.rs", "utf8");
const css = readFileSync("src/styles/tokens.css", "utf8");

it("knows the app's own colours on the first launch (55.0)", () => {
  const [dark, light] = [...rust.matchAll(/\[\[(\d+), (\d+), (\d+)\], \[(\d+), (\d+), (\d+)\], \[(\d+), (\d+), (\d+)\]\]/g)].map((m) => m.slice(1).map(Number));
  const at = (name, from) => css.slice(from).match(new RegExp(`${name}: ([^;]+);`))[1];
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  for (const [told, from] of [[dark, 0], [light, css.indexOf("--bg-base: #f6f6f7")]]) {
    const [r, g, b, a] = at("--border-subtle", from).match(/[\d.]+/g).map(Number);
    const line = rgb(at("--bg-base", from)).map((n, i) => n + ([r, g, b][i] - n) * a);
    [...rgb(at("--bg-canvas", from)), ...rgb(at("--bg-surface", from)), ...line].forEach((n, i) => expect(Math.abs(n - told[i])).toBeLessThan(1.5));
  }
});
