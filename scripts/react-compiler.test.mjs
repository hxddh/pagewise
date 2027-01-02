import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "oxc-transform-react";
import { expect, it } from "vitest";

/**
 * Every component is compiled, or says that it is not to be (62.0).
 *
 * One effect with an import() in it, and one dependency missing from a list, left all of `AppContent` and all of
 * `PreviewPane` as they were written. The build said so, among thirty warnings nobody read.
 */
const files = readdirSync("src", { recursive: true })
  .map((name) => join("src", String(name)))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.|\.d\.ts$/.test(name));

it("leaves no component out without its saying so", async () => {
  const left = [];
  for (const file of files) {
    const code = readFileSync(file, "utf8");
    // Said in the file, with its reason: `useDocAgent`, and the host it is handed to.
    if (/^\s*"use no memo";/m.test(code)) continue;
    const { errors } = await transform(file, code, { jsx: { runtime: "automatic" }, reactCompiler: { reportDiagnostics: true, outputMode: "client" } });
    left.push(...errors.map((e) => `${file}: ${e.message}\n${e.codeframe ?? ""}`));
  }
  expect(left).toEqual([]);
});
