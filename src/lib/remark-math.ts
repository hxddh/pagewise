import type { Code, Construct, Effects, Extension, State, TokenizeContext } from "micromark-util-types";

/**
 * Formulas in an answer (50.0): `\( … \)`, `\[ … \]`, `$$ … $$` and `$ … $`.
 *
 * Parsed as Markdown syntax rather than found in the text afterwards: by then
 * `\(` has become `(` and `x_1 … y_1` an emphasis. Positions stay those of the
 * source, which the citation check reads claims from.
 *
 * A single `$` is money far more often than it is a formula — "$5 and $6" —
 * and a figure set as mathematics would lose its currency. So it opens one
 * only when what it holds could not be an amount (`readsAsFormula`).
 */

const [BACKSLASH, DOLLAR] = [92, 36];
const CLOSER: Record<number, number> = { 40: 41, 91: 93 }; // ( ) and [ ]

/** Longer than this without a close is not a formula: a stray opener must not read on through the answer. */
const MAX_LENGTH = 4000;

export function readsAsFormula(body: string): boolean {
  if (!body || /^\s|\s$/.test(body)) return false;
  // Signs no amount carries.
  if (/[\\^_{}]/.test(body)) return true;
  // "$1.2M, up from US$": it starts as an amount.
  // "$(0.15)/$(0.10)": so does a loss, and the next one follows.
  if (/^[-+]?[\d.,]|^\([\d.,]+\).*[-–/,;]$/.test(body)) return false;
  // "$x$", "$n + 1$", "$O(n)$"; never words, in any script.
  return !/[A-Za-z]{3,}|[^\x20-\x7e]/.test(body) && /^[A-Za-z(|]/.test(body) && !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(body);
}

/** An operator, a Greek letter, a power, or a letter made for mathematics (ℝ, 𝑥). */
const FORMULA_SIGN = /[\\^_{}*\p{Sm}·\u00b2\u00b3\u00b9\u0370-\u03ff\u2070-\u209f\u2100-\u214f\u2190-\u22ff\u{1d400}-\u{1d7ff}]/u;

/**
 * Brackets a model escaped for Markdown, not a formula's: a contract's
 * `\[Company Name\]` and `\[●\]`, the source `\[5\]`, the clause `3\(a\)`.
 * `before` is the character they follow.
 */
function readsAsBrackets(body: string, square: boolean, before: Code): boolean {
  // "max(a, b)", "rate/2", "n!", "log n" are formulas too.
  if (FORMULA_SIGN.test(body) || /[A-Za-z]\((?!s\))|[A-Za-z]\s*\/\s*\d|!$|^\s*(?:log|ln|exp|min|max|sin|cos|tan|lim|mod|det)\b/.test(body)) return false;
  if (/[^\P{L}A-Za-z]|^\s*[●•○■□…]+\s*$/u.test(body)) return true;
  // Round ones hold "ABCD" and "xyz" too: words there are two in a row.
  if ((square ? /[a-z]{3}|[A-Za-z]{4}/ : /[A-Za-z]{3,}\s+[A-Za-z]{3,}/).test(body)) return true;
  // "5", "5, 7", "5-7"; spaced, the hyphen is a minus.
  if (square) return /^\s*(?:\d{1,4}(?:[-–]\d{1,4})?(?:\s*,\s*|\s*$))*$/.test(body);
  return before !== null && before > 0 && /[A-Za-z0-9)]/.test(String.fromCodePoint(before)) && /^(?:[a-z]|[ivx]+|\d+)$/i.test(body.trim());
}

const isEol = (code: Code) => code !== null && code < -2;

/** `flow`: the formula has the lines to itself, so blank-looking and list-looking lines inside belong to it. */
function mathConstruct(marker: number, flow: boolean): Construct {
  return {
    name: flow ? "mathFlow" : "mathText",
    concrete: flow,
    tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const self = this;
      let close = 0;
      let single = false;
      let body = "";
      let length = 0;
      const before = self.previous;
      return start;

      function start(code: Code): State | undefined {
        effects.enter("math" as never);
        effects.enter("mathData" as never);
        effects.consume(code);
        return opener;
      }
      function opener(code: Code): State | undefined {
        if (marker === DOLLAR) {
          if (code === DOLLAR) {
            effects.consume(code);
            return content;
          }
          if (flow) return nok(code);
          single = true;
          return content(code);
        }
        close = code === null ? 0 : (CLOSER[code] ?? 0);
        if (!close || (flow && code !== 91)) return nok(code);
        effects.consume(code);
        return content;
      }
      function content(code: Code): State | undefined {
        if (code === null || (length += 1) > MAX_LENGTH) return nok(code);
        if (isEol(code)) {
          if (flow && self.interrupt) return ok(code);
          if (flow && self.parser.lazy[self.now().line]) return nok(code);
          effects.exit("mathData" as never);
          effects.enter("lineEnding");
          effects.consume(code);
          effects.exit("lineEnding");
          return lineStart;
        }
        if (marker === DOLLAR && code === DOLLAR) {
          if (single) return readsAsFormula(body) ? singleEnd(code) : nok(code);
          effects.consume(code);
          return secondDollar;
        }
        if (code === BACKSLASH) {
          body += "\\";
          effects.consume(code);
          return escaped;
        }
        body += code > 0 ? String.fromCodePoint(code) : " ";
        effects.consume(code);
        return content;
      }
      function lineStart(code: Code): State | undefined {
        if (flow && self.parser.lazy[self.now().line]) return nok(code);
        body += "\n";
        // A line of its own: `mathData` may not be empty.
        if (code === null) return nok(code);
        if (isEol(code)) {
          effects.enter("lineEnding");
          effects.consume(code);
          effects.exit("lineEnding");
          return lineStart;
        }
        effects.enter("mathData" as never);
        return content(code);
      }
      function escaped(code: Code): State | undefined {
        if (marker === BACKSLASH && code === close) {
          if (readsAsBrackets(body.slice(0, -1), close === 93, before)) return nok(code);
          effects.consume(code);
          return body.length > 1 ? after : nok;
        }
        if (code === null || isEol(code)) return content(code);
        body += String.fromCodePoint(Math.max(32, code));
        effects.consume(code);
        return content;
      }
      function secondDollar(code: Code): State | undefined {
        if (code !== DOLLAR || !body.trim()) return nok(code);
        effects.consume(code);
        return after;
      }
      function singleEnd(code: Code): State | undefined {
        effects.consume(code);
        return after;
      }
      function after(code: Code): State | undefined {
        // "$x$5" is two amounts.
        if (single && code !== null && code >= 48 && code <= 57) return nok(code);
        effects.exit("mathData" as never);
        effects.exit("math" as never);
        return flow ? trailing(code) : ok(code);
      }
      // Text after it — a citation, a full stop — makes it part of a paragraph.
      function trailing(code: Code): State | undefined {
        if (code === null || isEol(code)) return ok(code);
        if (code !== 32 && code !== -2 && code !== -1) return nok(code);
        effects.enter("whitespace");
        effects.consume(code);
        effects.exit("whitespace");
        return trailing;
      }
    },
  };
}

const syntax: Extension = {
  text: { [BACKSLASH]: mathConstruct(BACKSLASH, false), [DOLLAR]: mathConstruct(DOLLAR, false) },
  flow: { [BACKSLASH]: mathConstruct(BACKSLASH, true), [DOLLAR]: mathConstruct(DOLLAR, true) },
};

/** What the delimiters hold, and whether they ask for a line of its own. */
export function unwrapFormula(raw: string): { tex: string; display: boolean } {
  const wide = raw.startsWith("$$") || raw.startsWith("\\[");
  const cut = raw.startsWith("$") && !wide ? 1 : 2;
  return { tex: raw.slice(cut, -cut).trim(), display: wide };
}

export const MATH_CLASS = "md-math";

const fromMarkdown = {
  enter: {
    math(this: any, token: unknown) {
      const { tex, display } = unwrapFormula(this.sliceSerialize(token));
      this.enter(
        {
          type: "math",
          value: tex,
          data: { hName: "span", hProperties: { className: [MATH_CLASS], dataTex: tex, dataDisplay: display ? "true" : undefined }, hChildren: [] },
        },
        token,
      );
    },
  },
  exit: {
    math(this: any, token: unknown) {
      this.exit(token);
    },
  },
};

export function remarkMath(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
}

const lineClass = "md-math-line";
const OPENS = /[([{“‘"'（［【《「『]+$/;
const CLOSES = /^[)\]}.,;:!?%”’"'）］】》」』。，、；：！？…]+/;

/**
 * Keeps an inline formula on one line with the punctuation that touches it:
 * WebKit breaks a line between the two, and a full stop then began the next
 * one. Last of the plugins, so that the others see the text as it was written.
 */
export function remarkMathPunctuation() {
  const walk = (parent: any): void => {
    const nodes: any[] | undefined = parent.children;
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.type !== "math") {
        walk(node);
        continue;
      }
      if (node.data?.hProperties?.dataDisplay) continue;
      const [before, after] = [nodes[i - 1], nodes[i + 1]];
      const open = before?.type === "text" ? OPENS.exec(before.value)?.[0] : undefined;
      const close = after?.type === "text" ? CLOSES.exec(after.value)?.[0] : undefined;
      if (!open && !close) continue;
      if (open) before.value = before.value.slice(0, -open.length);
      if (close) after.value = after.value.slice(close.length);
      nodes[i] = {
        type: "mathWithPunctuation",
        data: { hName: "span", hProperties: { className: [lineClass] } },
        children: [...(open ? [{ type: "text", value: open }] : []), node, ...(close ? [{ type: "text", value: close }] : [])],
      };
    }
  };
  return walk;
}
