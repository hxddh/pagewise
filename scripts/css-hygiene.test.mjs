import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { appliedClassNames } from "./find-dead-css.mjs";

/**
 * Surface hygiene kept as invariants instead of as one-off tidying.
 *
 * Every one of these was done by hand once and grew back, because nothing failed
 * when it did: 116 unreachable rules had accumulated since the v3 shell replaced
 * the sidebar, the library list and the onboarding steps; four `@keyframes` had
 * outlived every animation that referenced them; and 6.3's argument about which
 * buttons should stay hand-written lived in one comment about a set nobody
 * recorded. A cleanup nobody can regress is a cleanup that happens once.
 *
 * These run in the normal test suite, so a rule with no markup behind it — or a
 * `<button>` with no reason behind it — fails on the commit that adds it.
 */

// fileURLToPath, not `.pathname`: on Windows a file: URL's pathname is
// "/D:/a/repo/src", and handing that leading slash to fs resolves to
// "D:\\D:\\a\\repo\\src". That doubled drive letter failed the 7.7.0 Windows
// release build, and it is the second Windows-only break from a check added
// on Linux and never run anywhere else.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIRS = ["src/styles/app", "src/styles"];

function stylesheets() {
  const out = [];
  for (const dir of DIRS) {
    for (const file of readdirSync(join(ROOT, dir))) {
      if (file.endsWith(".css")) out.push(join(ROOT, dir, file));
    }
  }
  return out;
}

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Comments replaced by blanks, so line numbers still point at the source. */
const blankComments = (css) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

describe("CSS hygiene", () => {
  it("defines no class the app never applies", () => {
    // find-dead-css.mjs is the authority on what "applies" means — it reads
    // class positions, not any occurrence of the string, because
    // `import "./recent-files"` used to be mistaken for markup.
    const output = execFileSync(
      process.execPath,
      [join(ROOT, "scripts/find-dead-css.mjs")],
      { encoding: "utf8" },
    );
    const count = Number(/(\d+) defined but never applied/.exec(output)?.[1]);
    expect(Number.isFinite(count)).toBe(true);
    expect(count, `\n${output}`).toBe(0);
  });

  it("keeps no @keyframes nothing animates", () => {
    const css = withoutComments(stylesheets().map((f) => readFileSync(f, "utf8")).join("\n"));
    const defined = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
    const used = new Set();
    for (const m of css.matchAll(/animation(?:-name)?\s*:\s*([^;]+);/g)) {
      for (const token of m[1].split(/[\s,]+/)) if (defined.has(token)) used.add(token);
    }
    const orphaned = [...defined].filter((name) => !used.has(name)).sort();
    expect(orphaned, "declared but never animated").toEqual([]);
  });

  it("writes no value out that a token already names", () => {
    // Counted honestly — see scripts/css-literals.mjs for why the previous
    // number (95) was wrong by about 95 to 1. Zeros, percentage circles and
    // `em` values are not violations.
    const output = execFileSync(
      process.execPath,
      [join(ROOT, "scripts/css-literals.mjs")],
      { encoding: "utf8" },
    );
    expect(output.trim(), output).toBe(
      "No CSS literal has a token that could replace it.",
    );
  });

  it("reads the snapshot whatever line endings it arrives with", () => {
    // This broke the 7.6.0 Windows release build. Git checks the snapshot out
    // with CRLF on a Windows runner, and splitting it on "\n" alone left a
    // trailing "\r" on every stored line — so every line differed from the live
    // one by an invisible character, and the failure printed `was: X` / `now: X`
    // identically for each, saying nothing. Linux and macOS passed, so the
    // release published with four assets instead of six.
    const snapshot = join(ROOT, "scripts/css-order.snapshot");
    const original = readFileSync(snapshot);
    try {
      writeFileSync(snapshot, original.toString("utf8").replace(/\n/g, "\r\n"));
      expect(() =>
        execFileSync(process.execPath, [join(ROOT, "scripts/check-css-order.mjs")], {
          encoding: "utf8",
        }),
      ).not.toThrow();
    } finally {
      writeFileSync(snapshot, original);
    }
  });

  it("gives a reason for every hand-written <button>", () => {
    // 6.3 argued that a few elements should stay raw — a card loses its meaning
    // as a control, a tab is not a button, an inline affordance inside a
    // sentence has no box. The argument was right and lived in one comment,
    // about a set nobody recorded, so it could not tell an exception from
    // something nobody had got round to. Each site now says which it is.
    const output = execFileSync(
      process.execPath,
      [join(ROOT, "scripts/check-raw-buttons.mjs")],
      { encoding: "utf8" },
    );
    expect(output).toContain("Raw-button check passed");
  });

  it("resolves its own directory in a way that works on Windows", () => {
    // Twice in two releases a check I added broke the Windows release build and
    // nothing else, because I only ever ran it here. 7.6.0 was a CRLF snapshot;
    // 7.7.0 was `new URL(…, import.meta.url).pathname`, which yields
    // "/D:/a/repo/src" on Windows and resolves to "D:\\D:\\a\\repo\\src".
    //
    // The real fix is not another careful reading — it is this: the idiom cannot
    // be used at all. A script that needs a path from its own URL has to go
    // through fileURLToPath.
    const offenders = [];
    for (const file of readdirSync(join(ROOT, "scripts"))) {
      if (!file.endsWith(".mjs")) continue;
      const source = readFileSync(join(ROOT, "scripts", file), "utf8");
      const live = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      if (/import\.meta\.url\s*\)\s*\.pathname/.test(live)) offenders.push(file);
    }
    expect(
      offenders,
      "use fileURLToPath(new URL(..., import.meta.url)) — .pathname breaks on Windows",
    ).toEqual([]);
  });

  it("draws every elevation and every timing from the scale", () => {
    // 8.0 found twelve hand-written drop shadows across eleven distinct values,
    // while `--shadow-md` sat defined-and-unused at a twelfth geometry; and two
    // animations declared at two speeds each — `popover-in` at 0.14s and 0.16s,
    // `pulse` at 1s and 1.2s. Both are the shape spacing, type and radius had
    // before they were scaled, and both drift the same way: nobody chooses the
    // second value, it just gets written next to the thing it decorates.
    //
    // Rings and insets are not elevation — `0 0 0 1px` is a border drawn with a
    // shadow, and an inset accent is a marker. Neither belongs on a scale of
    // how far a surface floats, the same way `em` is not a spacing step.
    //
    // A genuinely off-scale timing is allowed, but it has to say so: mark it
    // `motion-exception:` with the reason, like a hand-written <button>.
    const offenders = [];
    for (const file of stylesheets()) {
      if (file.endsWith("tokens.css")) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      const rel = file.slice(ROOT.length).split(sep).join("/");
      lines.forEach((line, i) => {
        const shadow = /box-shadow:\s*([^;]+);/.exec(line);
        if (
          shadow &&
          !/var\(--shadow/.test(shadow[1]) &&
          !/inset/.test(shadow[1]) &&
          !/^0 0 0 1px/.test(shadow[1].trim())
        ) {
          offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
        }
        const timing = /(?:transition|animation):\s*([^;]+);/.exec(line);
        if (timing && /\d+m?s/.test(timing[1]) && !/var\(--/.test(timing[1])) {
          const reason = lines.slice(Math.max(0, i - 4), i).join("\n");
          if (!/motion-exception:\s*\S/.test(reason)) {
            offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
          }
        }
      });
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("gives the overlays and the citation highlight a movement, and stops for reduced motion", () => {
    // 18.0 named four movements worth having: a panel opening and closing, an
    // overlay arriving and leaving, an answer being inserted, and a citation
    // lighting up. Two of them are held here — the overlays' enter/exit and the
    // citation's decay — because both are written in a stylesheet, and the two
    // states of both are what the acceptance asks for: with the movement, and
    // with the operating system asking for less of it.
    //
    // The reduced-motion half is not per-rule. It is the global block in
    // 11-pdf-layers.css that collapses every animation and transition to
    // 0.01ms, and it only works while it is the last word on the subject —
    // which is why it is asserted rather than assumed.
    const read = (rel) =>
      readFileSync(join(ROOT, "src/styles", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

    // Leaving as well as arriving. Radix writes `data-state` and keeps the
    // overlay mounted until the exit has run, so both directions are here.
    const palette = read("app/09-palette-status.css");
    expect(palette).toContain('.palette-panel[data-state="open"]');
    expect(palette).toContain('.palette-panel[data-state="closed"]');
    expect(read("app/12-shell-rail.css")).toContain('.library-drawer[data-state="closed"]');
    expect(read("preview.css")).toContain('.anchored-popover[data-state="closed"]');

    // The citation lands brighter and settles to the wash it always had, over
    // the 250ms step rather than an off-scale number.
    const layers = read("app/11-pdf-layers.css");
    expect(layers).toMatch(/animation: citation-decay var\(--transition-slow\)/);

    const block = layers.slice(layers.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block, "the reduced-motion block moved or lost a property").toContain(
      "animation-duration: 0.01ms !important",
    );
    expect(block).toContain("transition-duration: 0.01ms !important");
  });

  it("gives the reading surface its four movements, and stops them all for reduced motion", () => {
    // 19.0's package 3 names four movements: the panel opening and closing, an
    // answer being inserted, a list adding or removing a row, and the page
    // margin appearing. The last is a stylesheet movement and is asserted here.
    // The others run in JavaScript — motion for the record list, a FLIP in
    // `useFlipRows` for the transcript — where a stylesheet cannot reach them,
    // and they are asserted where they run:
    // `RecordPanel.motion.test.tsx`, `RecordPanel.reduced-motion.test.tsx` and
    // `MessageList.motion.test.tsx`.
    const read = (rel) =>
      readFileSync(join(ROOT, "src/styles", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

    // The panel and the sidebar slide from script since 58.0, because the page beside them is fitted once and
    // glides with them: `pane-slide.test.ts` holds that, reduced motion included. No second transition here.
    expect(read("app/02-shell-layout.css")).not.toMatch(/\.chat-column\s*\{[^}]*transition:/s);

    // The margin arriving: 150ms and a 2px shift, from the page outward.
    const preview = read("preview.css");
    expect(preview, "the gutter's arrival lost its keyframes").toContain("@keyframes gutter-in");
    expect(preview).toMatch(/\.page-gutter\s*\{[^}]*animation:\s*gutter-in 150ms/s);
    expect(preview).toMatch(/@keyframes gutter-in\s*\{\s*from\s*\{[^}]*translateX\(-2px\)/s);

    // And ONE authority over all four: the global block in 11-pdf-layers.css.
    // A second `prefers-reduced-motion` block anywhere would be a second
    // opinion about what "instant" means.
    const stylesheets = [];
    const walk = (dir) => {
      for (const entry of readdirSync(join(ROOT, "src/styles", dir), { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(dir, entry.name));
        else if (entry.name.endsWith(".css")) {
          // Forward slashes: this list is compared in an assertion, and on
          // Windows `join` hands back backslashes. (The repo has been bitten by
          // exactly this twice — see the Windows-checks note in ci.yml.)
          stylesheets.push(join(dir, entry.name).split("\\").join("/"));
        }
      }
    };
    walk(".");
    const blocks = stylesheets.filter((rel) =>
      readFileSync(join(ROOT, "src/styles", rel), "utf8").includes(
        "@media (prefers-reduced-motion: reduce)",
      ),
    );
    expect(blocks, "the reduced-motion block must be the only one").toEqual([
      "app/11-pdf-layers.css",
    ]);
  });

  it("checks both of the reader's own colour settings, ratios included (19.0)", () => {
    /*
     * The two token sets that are not themes: `prefers-contrast: more`, where
     * the same three palettes get higher floors, and `forced-colors: active`,
     * where the platform owns the palette. Both are checked here for the same
     * reason the tokens themselves are checked at all — a token set nobody
     * measures is a token set that drifts, and a reader who needs high contrast
     * is the reader least able to absorb the drift.
     */
    const tokens = readFileSync(join(ROOT, "src/styles/tokens.css"), "utf8");

    /** The text inside the braces of one `@media (…) {` block. */
    const mediaBlock = (source, query) => {
      const start = source.indexOf(`${query} {`);
      expect(start, `${query} is missing from tokens.css`).toBeGreaterThan(-1);
      let depth = 0;
      for (let i = start + query.length + 1; i < source.length; i++) {
        if (source[i] === "{") depth += 1;
        else if (source[i] === "}") {
          depth -= 1;
          if (depth === 0) return source.slice(start, i + 1);
        }
      }
      throw new Error(`unbalanced braces after ${query}`);
    };

    /** The custom properties declared in one selector's block. */
    const declarations = (source, selector) => {
      const start = source.indexOf(`${selector} {`);
      expect(start, `${selector} not found`).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf("}", start));
      const out = {};
      for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
      return out;
    };

    const luminance = (value) => {
      const m = /^#([0-9a-f]{6})$/i.exec(value);
      expect(m, `${value} is not a six-digit hex colour the ratio can be read from`).toBeTruthy();
      const channels = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
      const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };

    // --- more contrast: the floors are raised, not restated ----------------
    const more = mediaBlock(tokens, "@media (prefers-contrast: more)");
    const base = {
      dark: declarations(tokens, ":root"),
      light: declarations(tokens, '[data-theme="light"]'),
    };
    const raised = {
      dark: declarations(more, ":root"),
      light: declarations(more, '[data-theme="light"]'),
    };
    for (const theme of ["dark", "light"]) {
      const surface = base[theme]["--bg-surface"];
      expect(surface, `no --bg-surface for the ${theme} set`).toBeTruthy();
      for (const token of ["--text", "--text-secondary", "--text-muted"]) {
        const value = raised[theme][token];
        expect(value, `${token} is not raised for the ${theme} theme`).toBeTruthy();
        expect(
          ratio(value, surface),
          `${theme} ${token} ${value} on ${surface} is below the 7:1 the raised set promises`,
        ).toBeGreaterThanOrEqual(7);
      }
      // The base set's floor is AA; the raised one is measured against it, so a
      // change that made the raised set LOOSER than the base set would fail.
      expect(
        ratio(raised[theme]["--text"], surface),
        `${theme}: the raised text token is not more contrasty than the base one`,
      ).toBeGreaterThan(ratio(base[theme]["--text"], surface));
    }

    // --- forced colours: nothing here is a colour we chose -----------------
    const SYSTEM_COLOURS = new Set([
      "Canvas",
      "CanvasText",
      "LinkText",
      "VisitedText",
      "ActiveText",
      "ButtonFace",
      "ButtonText",
      "ButtonBorder",
      "Field",
      "FieldText",
      "Highlight",
      "HighlightText",
      "SelectedItem",
      "SelectedItemText",
      "Mark",
      "MarkText",
      "GrayText",
      "AccentColor",
      "AccentColorText",
    ]);
    const forced = declarations(mediaBlock(tokens, "@media (forced-colors: active)"), ":root");
    expect(Object.keys(forced).length, "the forced-colours set is empty").toBeGreaterThan(8);
    for (const [name, value] of Object.entries(forced)) {
      expect(
        SYSTEM_COLOURS.has(value),
        `${name}: ${value} is a value we chose; in forced-colors the platform owns every colour`,
      ).toBe(true);
    }
  });

  it("keeps red text and a matched word readable on the grounds they stand on (55.0)", () => {
    // Both were measured under 4.5:1 in the dark theme: red on a raised surface under the
    // pointer, and the row chosen in the search under what lights the word (the page's blue since 58.0).
    const tokens = readFileSync(join(ROOT, "src/styles/tokens.css"), "utf8");
    const chrome = readFileSync(join(ROOT, "src/styles/app/07-preview-chrome.css"), "utf8");
    const hex = (v) => [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
    const over = (top, a, under) => top.map((c, i) => c * a + under[i] * (1 - a));
    const luminance = (rgb) => {
      const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    const mix = (selector) => Number(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")} \\{[^}]*--accent\\) (\\d+)%`).exec(chrome)?.[1]) / 100;
    for (const [selector, hit] of [[":root", ".hit-term"], ['[data-theme="light"]', ".hit-term"]]) {
      const start = tokens.indexOf(`${selector} {`);
      const body = tokens.slice(start, tokens.indexOf("\n}", start));
      const token = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1];
      const wash = (name) => /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(token(name)).slice(1).map(Number);
      const raised = hex(token("--bg-elevated"));
      const ground = (name) => over(wash(name).slice(0, 3), wash(name)[3], raised);
      expect(ratio(hex(token("--danger")), ground("--bg-hover")), `${selector} --danger`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(hex(token("--text")), over(hex(token("--accent")), mix(hit), ground("--bg-selected"))), hit).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("gives each pseudo-element of a citation chip one job (55.0)", () => {
    // The click area took `::after` in 54, and the "?" of a doubtful chip, which is there too, was drawn over its number.
    const css = withoutComments(readFileSync(join(ROOT, "src/styles/app/04-chat.css"), "utf8"));
    const rules = [...css.matchAll(/([^{}]*\.cite[\w.:-]*)::(before|after)\s*\{([^}]*)\}/g)]
      // The box around a chip and its full stop has its own (61.0).
      .filter((m) => !/\.cite-tail$/.test(m[1].trim()));
    const areas = rules.filter((m) => /inset:|\bleft:/.test(m[3])).map((m) => m[2]);
    const words = rules.filter((m) => /content: "[^"]+"/.test(m[3])).map((m) => m[2]);
    expect(areas.length).toBeGreaterThan(0);
    expect(words.length).toBeGreaterThan(0);
    expect(areas.filter((p) => words.includes(p))).toEqual([]);
  });

  it("never lets a long file name take the width of the arrow beside it (55.0)", () => {
    const css = withoutComments(readFileSync(join(ROOT, "src/styles/app/07-preview-chrome.css"), "utf8"));
    expect(css).toMatch(/\.preview-filename-btn > svg \{\s*flex-shrink: 0;/);
  });

  it("keeps the in-document search panel from stretching over the document", () => {
    // Both of these shipped, and nothing in the suite could have caught them:
    // the DOM was correct throughout. Search found its matches and built the
    // count, page numbers and snippets with ordinary contrast. What was wrong
    // was where they landed, which only a screenshot showed.
    //
    //   1. `.doc-search-overlay` is `display: flex` with `inset: 0` and no
    //      `align-items`, so the default `stretch` made the panel as tall as the
    //      window — 852px. `.doc-search-results` sits `top: calc(100% + 6px)`
    //      against that panel, so in a 900px window the results rendered at
    //      y=905: complete, and off the bottom edge. The panel is a translucent
    //      blurred surface, so at full height it also covered the document it
    //      was searching.
    //
    //   2. With that fixed, the close button turned out to be wrapping onto its
    //      own line, because `.doc-search-panel` was `display: block`. The
    //      evidence had been in the stylesheet all along: that panel's input is
    //      given `flex: 1`, which is inert unless the parent is a flex box.
    //      Someone wrote the child half and not the parent half.
    //
    // Asserted against stylesheet text, like every other check in this file,
    // because jsdom has no layout engine. The geometry itself was verified once
    // with the screenshot harness: panel 852px -> 30px, results y=905 -> y=109.
    const body = (css, selector) => {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
      const start = stripped.indexOf(`${selector} {`);
      expect(start, `${selector} not found`).toBeGreaterThan(-1);
      return stripped.slice(start, stripped.indexOf("}", start));
    };
    const read = (rel) => readFileSync(join(ROOT, "src/styles", rel), "utf8");

    const overlay = body(read("app/09-palette-status.css"), ".doc-search-overlay");
    expect(overlay).toContain("display: flex");
    expect(
      overlay,
      "flex defaults to align-items: stretch, which made the panel as tall as " +
        "the window and pushed the results off the bottom of it",
    ).toMatch(/align-items:\s*(flex-)?start/);

    expect(
      body(read("preview.css"), ".doc-search-panel"),
      "the close button wrapped onto its own line; the input's `flex: 1` does " +
        "nothing unless this is a flex container",
    ).toContain("display: flex");
  });

  it("gives the page sidebar room for its own tab strip", () => {
    // "Pages | Outline | Marks" needed 124px of the 112px a 128px sidebar left
    // them, so the third tab ran past the edge and rendered as "Mar". The
    // buttons were never clipped internally (scrollWidth === width) — the strip
    // simply overflowed, which is the same shape as 8.1.0's search results and
    // just as invisible to a DOM test.
    //
    // This floor did NOT fix that, and this check passed for two releases while
    // the tab was still cut off. The width was asserted on the sidebar, but the
    // strip is not the sidebar's only child: it shares the header row with a
    // control, and `min-width: 0` let it be squeezed to 119px while its content
    // needed 136 — the same numbers at 1440px as at 900px, so widening the
    // window never revealed it either. A proxy for the thing that matters is
    // not the thing that matters. What holds it now is the check below.
    //
    // The floor still earns its place: it is what keeps the thumbnails legible.
    // Held as a width rather than a computed layout because jsdom has no layout
    // engine and the geometry was measured with the harness.
    const css = readFileSync(join(ROOT, "src/styles/app/07-preview-chrome.css"), "utf8");
    const width = /\.side-pane\s*\{[^}]*?width:\s*(\d+)px/s.exec(
      css.replace(/\/\*[\s\S]*?\*\//g, ""),
    );
    expect(width, ".side-pane width not found").toBeTruthy();
    expect(
      Number(width[1]),
      "three tab labels plus padding need more than this; at 128px the last one was cut off",
    ).toBeGreaterThanOrEqual(160);
  });

  it("keeps the thumbnail row pitch and the list gap agreeing", () => {
    // ThumbnailSidebar windows its list: how many rows fit, which row is first,
    // the spacer above the window and the scroll that reveals the current page
    // are all measured in `rowHeight` (54.0: a slide's row is lower). That has to be the distance from one
    // row's top to the next — the button plus the gap under it.
    //
    // It was the button height alone (112) while the list also applied an 8px
    // gap, so the real pitch was 120 and every one of those sums was off by 8px
    // per row, drifting further down a long document. The two numbers live in
    // different files and nothing made them agree.
    const tsx = readFileSync(join(ROOT, "src/components/ThumbnailSidebar.tsx"), "utf8");
    const css = readFileSync(join(ROOT, "src/styles/app/07-preview-chrome.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");

    const gap = Number(/const THUMB_GAP = (\d+)/.exec(tsx)?.[1]);
    const button = Number(/const THUMB_BUTTON_HEIGHT = (\d+)/.exec(tsx)?.[1]);
    expect(Number.isFinite(gap) && Number.isFinite(button), "constants not found").toBe(true);

    expect(
      tsx,
      "rowHeight must be the pitch — button + gap — not the button alone",
    ).toContain("const rowHeight = buttonHeight + THUMB_GAP;");

    // And the thumbnail fills the column it is drawn in.
    //
    // `renderThumbnail` sets the canvas width and height INLINE, so
    // `.thumb-canvas { width: 100% }` never applied — measured at 96px inside a
    // 146px card, with 40px of background painted either side of every page.
    // 96 was right for a 128px sidebar; it was widened to 160 for the tab strip
    // and the thumbnails were never revisited. Two numbers in two files with
    // nothing making them agree, which is the same shape as the pitch bug
    // above.
    const image = Number(/const THUMB_IMAGE_WIDTH = (\d+)/.exec(tsx)?.[1]);
    expect(Number.isFinite(image), "THUMB_IMAGE_WIDTH not found").toBe(true);
    expect(
      tsx,
      "renderThumbnail must be given THUMB_IMAGE_WIDTH, not a literal",
    ).toMatch(/renderThumbnail\([^)]*THUMB_IMAGE_WIDTH/);
    const sidebar = Number(/\.side-pane\s*\{[^}]*?width:\s*(\d+)px/s.exec(css)?.[1]);
    expect(Number.isFinite(sidebar), ".side-pane width not found").toBe(true);
    // Sidebar less the list's padding, the button's padding and its border —
    // and a couple of px for the scrollbar any real document brings.
    expect(
      image,
      `a ${image}px thumbnail in a ${sidebar}px sidebar leaves a band of background either side`,
    ).toBeGreaterThan(sidebar - 32);
    expect(image).toBeLessThan(sidebar - 16);
    // Tall enough that a portrait page is not shrunk on every single row.
    const LETTER = 792 / 612;
    expect(
      button,
      `a ${image}px-wide portrait page is ${Math.ceil(image * LETTER)}px tall and will not fit a ${button}px row`,
    ).toBeGreaterThanOrEqual(Math.ceil(image * LETTER) + 24);

    const listGap = /\.thumb-list\s*\{[^}]*?gap:\s*var\(--space-([a-z0-9]+)\)/s.exec(css);
    expect(listGap, ".thumb-list gap not found").toBeTruthy();
    const SPACING = { "2xs": 2, xs: 4, sm: 6, md: 8, lg: 12, xl: 16, "2xl": 24 };
    expect(
      SPACING[listGap[1]],
      `.thumb-list draws a ${SPACING[listGap[1]]}px gap but the pitch assumes ${gap}px`,
    ).toBe(gap);
  });

  it("reports a failed document open through one surface, not two", () => {
    // `.file-error-banner` is fixed at top:12/right:12 and `.toast-viewport` at
    // top:16/right:16 — the same corner, by construction. So a failure reported
    // through both draws the same sentence twice, four pixels apart, and the
    // toast's close button lands on the banner's Dismiss: measured with the
    // screenshot harness, `elementFromPoint` at the centre of the banner's
    // button (1387, 21, 28x28) returned `.toast-close`. The banner could not be
    // dismissed until the toast expired on its own.
    //
    // The banner is the surface that stays. A document that would not open is a
    // state the reader is left sitting in, not an event that went past.
    //
    // Asserted as source text for the same reason as its neighbours: jsdom has
    // no layout engine, and the overlap is geometry.
    const css = (rel) =>
      readFileSync(join(ROOT, "src/styles", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (text, selector) => {
      const start = text.indexOf(`${selector} {`);
      expect(start, `${selector} not found`).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf("}", start));
    };
    // 16.0 moved toasts to the bottom left, so the two no longer share a
    // corner — asserted too, so a toast moving back to the top right is seen.
    const banner = rule(css("app/13-chat-late.css"), ".file-error-banner");
    expect(banner).toContain("position: fixed");
    expect(banner).toMatch(/top:\s*\d+px/);
    expect(banner).toMatch(/right:\s*\d+px/);
    const toasts = rule(css("app/08-recents-toasts.css"), ".toast-viewport");
    expect(toasts).toContain("position: fixed");
    expect(toasts).toMatch(/bottom:\s*\d+px/);
    expect(toasts).not.toMatch(/\btop:/);

    // 19.0: the provider became `useWorkbench`, called directly by App. The
    // invariant is about the load-failure path, wherever it lives.
    const src = readFileSync(join(ROOT, "src/session/useWorkbench.ts"), "utf8");
    const at = src.indexOf("setFileError(msg)");
    expect(at, "the document-load failure path moved").toBeGreaterThan(-1);
    const open = src.lastIndexOf("catch (", at);
    const close = src.indexOf(".finally(() => {", at);
    expect(open > -1 && close > at, "could not bound the catch block").toBe(true);
    expect(
      src.slice(open, close),
      "the banner already says this; a toast saying it again covers the banner's Dismiss",
    ).not.toMatch(/\bshowToast\s*\(/);
  });

  it("leaves the sidebar tab strip alone in its header row", () => {
    // The strip fits its 143px allocation with 19px to spare — but only because
    // nothing else is in that row. It used to share it with a chevron that hid
    // the sidebar, 24px of a header that had 143, and the strip was squeezed to
    // 119 against 136 of tabs.
    //
    // That chevron was a duplicate: PreviewToolbar renders the same control
    // with the same `preview.thumbnailsHide` label whenever `totalPages > 1`,
    // which is exactly when a sidebar can exist — and being a toggle, it is
    // also the only one that can bring the panel back.
    //
    // Widening the sidebar instead was measured and rejected: at a 900px window
    // the preview toolbar has 319px for 314px of controls, so taking 40 more
    // for the sidebar puts that bar back into overlap. The two fixes pull
    // against each other and the room has to come from inside the header.
    for (const file of [
      "src/components/ThumbnailSidebar.tsx",
      "src/components/OutlineSidebar.tsx",
    ]) {
      expect(
        readFileSync(join(ROOT, file), "utf8"),
        `${file} puts a second control in the row the tab strip needs; the toolbar already has this one`,
      ).not.toContain("preview.thumbnailsHide");
    }
  });

  it("lays the preview toolbar out in three columns that cannot overlap", () => {
    // The page controls were `position: absolute; left: 50%` — out of flow, so
    // the row placed the filename and the tool buttons as though the middle
    // group were not there, and it drew over both. At 900px, this app's own
    // minWidth, the three groups measured 228-361, 318-434 and 373-523: a click
    // at the centre of "Mark a region" landed on a page button.
    //
    // The first repair gave both sides `flex: 1 1 0`, which centred the middle
    // group correctly and squeezed the right column to 78px for 168px of
    // buttons — with `justify-content: flex-end` that overflows the *start*
    // edge, so the same two buttons were unreachable one layer further in.
    // Both halves are needed: sides that flex equally to keep the middle
    // centred, and a right column pinned to its content so it cannot be
    // squeezed into the middle.
    // Both files: `.preview-toolbar-center` was declared in each of them, half
    // its layout in one and half in the other, and merging it moved the whole
    // rule into part 07. The invariant is about the toolbar, not about which
    // file happens to hold a line of it.
    const css = [
      readFileSync(join(ROOT, "src/styles/preview.css"), "utf8"),
      readFileSync(join(ROOT, "src/styles/app/07-preview-chrome.css"), "utf8"),
    ]
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector) => {
      const start = css.indexOf(`${selector} {`);
      expect(start, `${selector} not found`).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf("}", start));
    };

    expect(
      rule(".preview-toolbar-center"),
      "out of flow, this group is free to draw on top of the two beside it",
    ).not.toMatch(/position:\s*absolute/);
    for (const side of [".toolbar-left", ".toolbar-right"]) {
      expect(rule(side), `${side} must share the slack so the middle stays centred`).toMatch(
        /flex:\s*1\s+1\s+0/,
      );
    }
    expect(
      rule(".toolbar-right"),
      "without this the buttons overflow leftward over the page controls",
    ).toMatch(/min-width:\s*max-content/);
  });

  it("declares each selector in one part, not two", () => {
    /*
     * The sediment, made testable.
     *
     * Thirteen parts imported in a fixed order, where "later overrides earlier"
     * is the mechanism, produce a specific decay: the same selector written out
     * twice in two files, the later one silently winning, and the earlier one's
     * declarations dead without anything saying so. Six of them had accumulated
     * — `.message.user` redeclared whole in part 10 so the border written in
     * part 4 never applied, `.tool-steps-list` bulleted in part 4 and numbered
     * in part 13, `.preview-panel` given its `position` two files away from its
     * definition. `13-chat-late.css` is what that decay is named after.
     *
     * This is the `--mark-highlight` lesson at the level of rules rather than
     * values: one thing written in two places drifts until the two disagree,
     * and the drift is invisible because the file that loses is still there
     * looking correct. Same-file duplication is left alone — that is a cascade
     * an author can see in one screen.
     */
    const byFile = new Map();
    for (const file of stylesheets()) {
      // Every stylesheet, not only the numbered parts: `.zoom-menu-item.active`
      // was declared in part 09 AND in preview.css, in two different dialects,
      // and an app-only scan could not see it.
      const rel = file.slice(ROOT.length).split(sep).join("/");
      const css = withoutComments(readFileSync(file, "utf8"));
      // Top-level rules only. A `*` inside `@media (prefers-reduced-motion)`
      // and the `*` reset in part 01 are not the same rule, and neither are two
      // `50%` stops belonging to different `@keyframes`.
      const seen = new Set();
      let depth = 0;
      let head = "";
      for (const ch of css) {
        if (ch === "{") {
          if (depth === 0) {
            const prelude = head.trim();
            if (prelude && !prelude.startsWith("@")) {
              for (const part of prelude.split(",")) {
                const sel = part.trim().replace(/\s+/g, " ");
                // `:root`, `html` and `body` are document hooks rather than
                // components: the token file owns the custom properties and the
                // base file owns typography, and neither is the other's
                // duplicate.
                if (sel && !/^(:root|html|body|\*)$/.test(sel)) seen.add(sel);
              }
            }
          }
          depth += 1;
          head = "";
        } else if (ch === "}") {
          depth = Math.max(0, depth - 1);
          head = "";
        } else if (depth === 0) {
          head += ch;
        }
      }
      byFile.set(rel, seen);
    }

    const owners = new Map();
    for (const [rel, seen] of byFile) {
      for (const sel of seen) {
        if (!owners.has(sel)) owners.set(sel, []);
        owners.get(sel).push(rel);
      }
    }
    const shared = [...owners]
      .filter(([, files]) => files.length > 1)
      .map(([sel, files]) => `${sel}  —  ${files.join(", ")}`);
    expect(
      shared,
      `declared in more than one part; merge them into the part that owns the selector:\n${shared.join("\n")}`,
    ).toEqual([]);
  });

  it("expresses selection in one file, in the idioms that file names", () => {
    /*
     * "This one is selected", written once.
     *
     * It had been written in 29 selectors across nine files, in six visual
     * dialects — `accent-muted` fill with accent text, `bg-hover` fill with
     * plain text, `bg-hover` plus an inset bar, an accent border with a ring,
     * accent text with a tinted border and no fill, and a wash at its own mix.
     * The settings screen showed three of them in one row of controls. Tidy,
     * tokenized, and impossible for the eye to learn.
     *
     * `14-states.css` names three idioms and owns all of them. Everything else
     * must not restate one: this fails on the commit that writes the fourth
     * dialect somewhere new, which is the only way a consolidation survives.
     *
     * The exceptions are ink on the document rather than chrome — a reader's
     * mark and an assistant's finding answer to `--mark-highlight` and
     * `--finding`, never to the accent — plus the in-use dot, which is a
     * status marker.
     */
    const OWNER = "src/styles/app/14-states.css";
    const ALLOWED_ELSEWHERE = [
      /pdf-mark-selected/,
      /pdf-finding-selected/,
      /provider-cell\.in-use/,
      /pdf-text-layer-active/,
    ];
    const STATE = /(\.active\b|\.selected\b|-selected\b|\.here\b|\[aria-selected|\[aria-pressed|--active\b)/;

    const offenders = [];
    for (const file of stylesheets()) {
      const rel = file.slice(ROOT.length).split(sep).join("/");
      if (rel === OWNER) continue;
      const css = withoutComments(readFileSync(file, "utf8"));
      let depth = 0;
      let head = "";
      for (const ch of css) {
        if (ch === "{") {
          if (depth === 0) {
            const prelude = head.trim().replace(/\s+/g, " ");
            if (
              prelude &&
              !prelude.startsWith("@") &&
              STATE.test(prelude) &&
              !ALLOWED_ELSEWHERE.some((ok) => ok.test(prelude))
            ) {
              offenders.push(`${rel}  ${prelude}`);
            }
          }
          depth += 1;
          head = "";
        } else if (ch === "}") {
          depth = Math.max(0, depth - 1);
          head = "";
        } else if (depth === 0) {
          head += ch;
        }
      }
    }
    expect(
      offenders,
      `selection styled outside ${OWNER}; move it into one of that file's three idioms:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("gives every control a focus ring it cannot lose", () => {
    // Sixteen `:focus-visible` rules covered some sixty families of control,
    // and four places switched the outline off. The floor in 14-states.css is
    // written with `:where()` so it carries no specificity — a component with
    // its own considered focus style still wins, and one with none is no
    // longer invisible to the keyboard.
    const states = readFileSync(join(ROOT, "src/styles/app/14-states.css"), "utf8");
    expect(states, "the zero-specificity focus floor must survive").toMatch(
      /:where\([^)]*button[^)]*\):focus-visible\s*\{[^}]*outline:/,
    );
    // And nothing may switch it off without saying why on the line above.
    const offenders = [];
    for (const file of stylesheets()) {
      const rel = file.slice(ROOT.length).split(sep).join("/");
      // Two readings of the same file, deliberately. The offence is looked for
      // in code with comments blanked — several of these rules explain, in
      // prose, the `outline: none` they replaced, and a scan that read its own
      // documentation would report the documentation. The REASON is then looked
      // for in the raw text, because a reason is a comment. Blanking preserves
      // line count, so the two line up.
      const raw = readFileSync(file, "utf8").split("\n");
      const code = blankComments(raw.join("\n")).split("\n");
      code.forEach((line, i) => {
        if (!/outline:\s*none/.test(line)) return;
        // Back to the end of the previous rule rather than a fixed number of
        // lines: a reason worth writing runs longer than any window I would
        // pick, and one of these already does.
        let from = i;
        while (from > 0 && !/\}/.test(code[from - 1])) from -= 1;
        const reason = raw.slice(from, i).join("\n");
        if (!/focus-exception:\s*\S/.test(reason)) offenders.push(`${rel}:${i + 1}`);
      });
    }
    expect(
      offenders,
      `outline switched off with no \`focus-exception:\` reason above it:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("keeps the cascade in the order the snapshot records", () => {
    // Splitting App.css into 13 parts is only safe while they concatenate in the
    // original order — later rules deliberately override earlier ones. This is
    // the same check as `npm run check:css-order`, run with the suite so a
    // reordering cannot reach a build.
    expect(() =>
      execFileSync(process.execPath, [join(ROOT, "scripts/check-css-order.mjs")], {
        encoding: "utf8",
      }),
    ).not.toThrow();
  });

  /*
   * `find-dead-css.mjs` said "0 defined but never applied" for two releases
   * while six rules had no markup behind them. The cause was the interpolation
   * exemption: a test fixture writing `/doc-${i}.pdf` registered "doc" as a
   * class prefix, and every `.doc-*` rule in the app was excused. The exemption
   * now comes only from class positions, and these are the shapes that
   * distinguish the two — a path is not a class list, however similar it looks.
   */
  describe("the dead-class scan's exemption", () => {
    it("is not fooled by a path built from a template", () => {
      const { found, composed } = appliedClassNames("const p = `/doc-${i}.pdf`;");
      expect([...composed]).toEqual([]);
      expect([...found]).toEqual([]);
    });

    it("follows a class list assigned to a local", () => {
      const source = [
        'const classes = ["ui-btn", `ui-btn--${variant}`, cond ? "x" : ""];',
        "return <button className={classes} />;",
      ].join("\n");
      const { found, composed } = appliedClassNames(source);
      expect(found.has("ui-btn")).toBe(true);
      expect([...composed]).toContain("ui-btn");
    });

    it("does not read an object literal a function returns", () => {
      // The fixture that hid `.tool-label`: `{ type: `tool-${name}` }` is a
      // value, not a class, and following it made "tool" a live prefix.
      const source = "function t(name) { return { type: `tool-${name}` }; }";
      const { composed } = appliedClassNames(source);
      expect([...composed]).toEqual([]);
    });

    it("takes the prefix from a template used as a class", () => {
      const source = 'return <span className={`cite-${level}`} />;';
      const { composed } = appliedClassNames(source);
      expect([...composed]).toContain("cite");
    });
  });

  it("draws all of a mark in its own ink, a dimmed page included (58.0)", () => {
    const css = readFileSync(join(ROOT, "src/styles/app/11-pdf-layers.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));
    const noted = rules.filter((r) => /pdf-mark-noted$/.test(r.sel));
    expect(noted).toHaveLength(2);
    for (const r of noted) expect(r.body).toContain("var(--mark-deep)");
    // A colour of its own in here would paint the red, blue and green marks yellow: it is the stronger selector.
    for (const r of rules.filter((r) => /data-page.*pdf-mark/.test(r.sel))) expect(r.body, r.sel).not.toMatch(/background|--mark-highlight/);
  });

});
