/**
 * The base every surface stands on (49.0), held by numbers rather than by eye.
 *
 * Before it there were five ways to say "this one is chosen", three greys with
 * a blue cast, and an accent colour on anything that wanted attention. Each
 * was reasonable where it was added; what nobody saw was the sum.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const STYLES = fileURLToPath(new URL("../src/styles/", import.meta.url));
const files = [
  ...readdirSync(STYLES).filter((f) => f.endsWith(".css")),
  ...readdirSync(join(STYLES, "app")).map((f) => `app/${f}`),
];
const css = Object.fromEntries(
  files.map((f) => [f, readFileSync(join(STYLES, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")]),
);

/** Innermost rules of a sheet: `{ sel, body }`. */
const rules = (source) =>
  [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim().replace(/\s+/g, " "), body: m[2] }));

const tokens = (selector) => {
  const body = rules(css["tokens.css"]).find((r) => r.sel.endsWith(selector)).body;
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
};
const dark = tokens(":root");
const themes = { dark, light: { ...dark, ...tokens('[data-theme="light"]') } };

/** [r, g, b, a] of a hex or rgba() value. */
function colour(value) {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const rgba = /^rgba\(([^)]+)\)$/.exec(value);
  if (!rgba) throw new Error(`${value} is neither a six-digit hex nor rgba()`);
  return rgba[1].split(",").map(Number);
}
const over = (top, ground) => top.slice(0, 3).map((c, i) => c * top[3] + ground[i] * (1 - top[3]));
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("the design base", () => {
  it("lets no component's own colour cover what a check found (Codex on #261)", () => {
    // Equal weight, so the later sheet wins: the levels belong in the one imported last.
    const holding = Object.keys(css).filter((f) => /\.tone-(?:verified|check|notFound)\b/.test(css[f]));
    expect(holding).toEqual(["app/14-states.css"]);
    const imported = [...readFileSync(join(STYLES, "../App.tsx"), "utf8").matchAll(/import "\.\/styles\/([^"]+)"/g)].map((m) => m[1]);
    expect(imported.at(-1)).toBe("app/14-states.css");
  });

  it("draws a page's picture at the page's size, whatever size its last paint wrote on it (56.0)", () => {
    const picture = rules(css["preview.css"]).filter((r) => r.sel === ".pdf-page-slot .preview-canvas");
    expect(picture).toHaveLength(1);
    expect(picture[0].body).toMatch(/width: 100% !important;\s*height: 100% !important;/);
  });

  it("says at the foot of the answer over the page that there is more, with a line and no fade (56.0)", () => {
    const sheet = rules(css["preview.css"]);
    const text = sheet.find((r) => r.sel === ".margin-reply-text").body;
    expect(text).toMatch(/max-height: clamp\([^;]*vh/);
    // The cover goes with the words, the line stays: at the end one hides the other.
    expect(text).toMatch(/var\(--bg-elevated\)\) 0 100% \/ 100% 1px no-repeat local,\s*linear-gradient\(var\(--border\), var\(--border\)\) 0 100% \/ 100% 1px no-repeat;/);
    // On the page, that is: beside it the words are on the plain canvas, and fade into it (58.0).
    const over = sheet.filter((r) => !r.sel.includes("[data-beside]"));
    expect(over.filter((r) => /margin-reply/.test(r.sel) && /transparent|blur/.test(r.body))).toEqual([]);
    // One piece with the bar: no gap for the page to show through.
    expect(sheet.find((r) => r.sel === ".margin-ask-stack").body).not.toMatch(/gap/);
  });

  it("lets a note grow to the foot of the window, not past it (59.0)", () => {
    const input = rules(css["preview.css"]).find((r) => r.sel === ".gutter-mark-input").body;
    expect(input).toMatch(/max-height: [^;]*--radix-popover-content-available-height/);
  });

  it("sets a question larger than every heading of its answer (56.0)", () => {
    const sheet = rules(css["app/04-chat.css"]);
    const size = (sel) => {
      const token = /font-size: calc\(var\((--[\w-]+)\)/.exec(sheet.filter((r) => r.sel === sel).at(-1).body)[1];
      return Number(new RegExp(`${token}:\\s*([\\d.]+)px`).exec(css["tokens.css"])[1]);
    };
    const question = size(".message.user .message-body");
    for (const heading of [".message.assistant .markdown h1", ".markdown h2", ".markdown h3"]) expect(size(heading)).toBeLessThan(question);
  });

  it("keeps the record's count readable on the chosen tab (56.0)", () => {
    const count = rules(css["app/13-chat-late.css"]).find((r) => r.sel === ".panel-tab-count").body;
    expect(count).toMatch(/color: var\(--text-secondary\)/);
  });

  it("writes a warning in the record as one sentence, its control after the last word (56.0)", () => {
    const sheet = rules(css["app/04-chat.css"]);
    expect(sheet.find((r) => r.sel === ".record-locate-said").body).toMatch(/display: block/);
    expect(readFileSync(join(STYLES, "../components/RecordPanel.tsx"), "utf8")).toMatch(/record-locate record-locate-said /);
  });

  it("keeps the ask box in the corner away from the sidebar that lies over the page (56.0, 58.0)", () => {
    const stack = rules(css["preview.css"]).find((r) => r.sel === ".margin-ask-stack").body;
    expect(stack).toMatch(/right: var/);
    expect(stack).not.toMatch(/left:/);
  });

  it("keeps an answer's own actions readable before they are pointed at (54.0)", () => {
    const rest = rules(css["app/04-chat.css"]).find((r) => r.sel === ".message-assistant-actions").body;
    const alpha = Number(/opacity:\s*([\d.]+)/.exec(rest)?.[1] ?? 1);
    for (const [name, t] of Object.entries(themes)) {
      const ground = colour(t["--bg-surface"]);
      const ink = colour(t["--text-secondary"]).slice(0, 3);
      expect(ratio(over([...ink, alpha], ground), ground), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every text colour at 4.5:1 on every ground it is set on, hovered and chosen included", () => {
    const low = [];
    for (const [theme, t] of Object.entries(themes)) {
      for (const surface of ["--bg-canvas", "--bg-base", "--bg-surface", "--bg-elevated"]) {
        for (const state of [null, "--bg-hover", "--bg-selected"]) {
          // Nothing on the canvas itself is a row to hover or choose but a margin note.
          const ground = state ? over(colour(t[state]), colour(t[surface])) : colour(t[surface]).slice(0, 3);
          const inks = ["--text", "--text-secondary"];
          // The chosen rule steps muted words up to secondary; checked below.
          if (state !== "--bg-selected") inks.push("--text-muted");
          // The colours of a state are words on a plain ground.
          if (!state) inks.push("--success", "--warning", "--danger", "--finding-text");
          for (const ink of inks) {
            const r = ratio(colour(t[ink]).slice(0, 3), ground);
            if (r < 4.5) low.push(`${theme} ${ink} on ${surface}${state ? ` + ${state}` : ""}: ${r.toFixed(2)}`);
          }
        }
      }
    }
    expect(low.join("\n")).toBe("");
    const chosen = rules(css["app/14-states.css"]).find((r) => /var\(--bg-selected\)/.test(r.body));
    expect(chosen.body).toContain("--text-muted: var(--text-secondary);");
  });

  it("keeps the greys neutral", () => {
    const tinted = [];
    for (const [theme, t] of Object.entries(themes)) {
      for (const [name, value] of Object.entries(t)) {
        if (!/^--(bg|border|text(-secondary|-muted)?$|segment|scrim)/.test(name) || value.startsWith("var(")) continue;
        const [r, g, b] = colour(value);
        if (Math.max(r, g, b) - Math.min(r, g, b) > 8) tinted.push(`${theme} ${name}: ${value}`);
      }
    }
    expect(tinted.join("\n")).toBe("");
  });

  it("says 'this one is chosen' one way", () => {
    const grounds = rules(css["app/14-states.css"]).filter((r) => /var\(--bg-selected\)/.test(r.body));
    expect(grounds).toHaveLength(1);
    const elsewhere = files
      .filter((f) => !["tokens.css", "app/14-states.css"].includes(f))
      .flatMap((f) => rules(css[f]).filter((r) => /var\(--segment\)/.test(r.body)).map((r) => `${f}: ${r.sel}`));
    expect(elsewhere).toEqual([]);
  });

  it("draws one segmented control", () => {
    const defined = files.flatMap((f) => rules(css[f]).map((r) => r.sel).filter((s) => s === ".segmented" || s === ".segment"));
    expect(defined.sort()).toEqual([".segment", ".segmented"]);
  });

  it("keeps the accent to its roles", () => {
    /*
     * The main action, a switch that is on, focus, progress, what is being
     * dropped or boxed, and what is selected or being pointed out ON THE PAGE.
     * Anything else that wants the accent is asking for attention it has not
     * been given: say it with weight or a ground, or add the role here and why.
     */
    const ROLES = [
      /:focus(-visible)?$/, // focus, everywhere
      /^\.ui-btn--primary/, // the main action
      /input\[type="checkbox"\]:checked/, // a switch that is on
      /progress|^\.loading-bar-fill/, // how far
      /^\.resize-handle/, // the edge being dragged
      /^\.(drop-overlay|region-)/, // what is being dropped or boxed
      /^\.(pdf-|text-layer|textLayer|cite-highlight|link-|page-flash|reading-)/, // on the page itself
      /search-highlight|^\.hit-term$/, // the word found, on the page and in the list of hits (58.0)
      /::selection/,
    ];
    const strays = files
      .filter((f) => f !== "tokens.css")
      .flatMap((f) =>
        rules(css[f])
          .filter((r) => /var\(--accent(-hover|-muted)?\)/.test(r.body) && !ROLES.some((role) => role.test(r.sel)))
          .map((r) => `${f}: ${r.sel}`),
      );
    expect(strays.join("\n")).toBe("");
  });

  it("has five type steps for the interface", () => {
    const steps = Object.keys(dark).filter((n) => /^--text-(xs|sm|md|base|lg|xl|display)$/.test(n));
    expect(steps).toEqual(["--text-xs", "--text-sm", "--text-base", "--text-lg", "--text-display"]);
  });
});
