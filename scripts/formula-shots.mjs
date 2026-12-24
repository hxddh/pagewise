#!/usr/bin/env node
/**
 * An answer full of formulas, photographed in the engine this platform's app
 * runs in: WebKit on macOS and Linux, Chromium on Windows (50.0).
 *
 *   node scripts/formula-shots.mjs [--out shots]      after `npm run build`
 *
 * For a person to look at. The mathematics font is the system's, so a picture
 * from one platform says nothing about the others. Fails when a formula is
 * left as source.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as playwright from "playwright";
import { serveDist } from "./perf-probe.mjs";
import { harnessModels, installTauriMock } from "./ui-harness/tauri-mock.mjs";

const args = process.argv.slice(2);
const out = resolve(args[args.indexOf("--out") + 1] ?? "shots");
const engine = process.env.FORMULA_ENGINE ?? (process.platform === "win32" ? "chromium" : "webkit");

const ANSWER = String.raw`The rate starts at \(\rho = \frac{1}{64}\) and is halved to \(\rho_{\min} = 2^{-9}\). It costs $5, not $6.

\[
\hat{d}_k = \sqrt{\frac{1}{n}\sum_{i=1}^{n}\left(x_i - \bar{x}\right)^2}, \qquad \widehat{abc} \ne \vec{v}
\]

$$P(A \mid B) = \begin{cases} \dfrac{P(B \mid A)\,P(A)}{P(B)} & P(B) > 0 \\ 0 & \text{otherwise} \end{cases}$$

$$\underbrace{\int_0^\infty e^{-x^2}\,dx}_{\text{Gauss}} = \frac{\sqrt{\pi}}{2}, \quad A = \begin{pmatrix} a & b \\ c & d \end{pmatrix}$$

$$\overbrace{a_1 + a_2 + \cdots + a_n}^{n} + \underbrace{b}_{1} \xrightarrow{\text{as } n \to \infty} \overrightarrow{AB} + \overline{x + y + z}$$

| Class | Size |
|---|---:|
| \(k\) | \(2^{k+1} - 1\) |
| 第一类 | \(\sqrt{n} \le 10\) |`;

const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "h", object: "chat.completion.chunk", created: 1, model: "h", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const path = "/docs/paper.pdf";
const doc = { page_count: 3, title: "Paper", outline: [], pages: [1, 2, 3].map((page) => ({ page, text: `Page ${page} of the paper.`, needs_vision: false, has_table: false })) };

mkdirSync(out, { recursive: true });
const server = await serveDist(0);
const browser = await playwright[engine].launch(engine === "chromium" && process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
let left = 0;
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1440, height: 900 }, colorScheme: theme, reducedMotion: "reduce" });
    await page.route("**/chat/completions", (r) =>
      r.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: `${chunk({ role: "assistant", content: "" })}${chunk({ content: ANSWER })}${chunk({}, "stop")}data: [DONE]\n\n` }),
    );
    await page.addInitScript(installTauriMock, {
      pdfB64: readFileSync("eval/corpus/paper-en.pdf").toString("base64"),
      apiKey: "sk-harness",
      doc,
      files: { "models.json": harnessModels(), "preferences.json": { app: { theme, locale: "en" } } },
    });
    await page.addInitScript((p) => { window.__HARNESS_OPEN_PATH__ = p; }, path);
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "load" });
    await page.getByRole("button", { name: /open document/i }).first().click();
    await page.locator('.pdf-page-slot[data-page="1"] canvas').first().waitFor();
    await page.locator("textarea").first().fill("How is the rate defined?");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    await page.keyboard.press("ControlOrMeta+Backslash");
    await page.locator(".message-assistant-footer").first().waitFor();
    await page.locator(".md-math math").first().waitFor();
    await page.waitForTimeout(500);
    left += await page.locator(".md-math code").count();
    await page.locator(".markdown").last().screenshot({ path: join(out, `formulas-${engine}-${process.platform}-${theme}.png`) });
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`${engine} on ${process.platform}: ${left} formulas left as source`);
process.exit(left ? 1 : 0);
