import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkMath } from "./remark-math";

type Position = { start: { offset?: number }; end: { offset?: number } };

/** Formulas as text (50.0): what is drawn by `remark-math.ts`, for the places that hold the source. */

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/**
 * `\( \)` and `\[ \]` as `$ $` and `$$ $$`: Markdown editors read the second
 * pair, few the first, and models write either. For what leaves the app.
 * Read by the parser that draws the answer, so what is changed is what was
 * drawn as a formula, and code of any kind is left alone.
 */
export function dollarFormulas(markdown: string): string {
  if (!markdown.includes("\\(") && !markdown.includes("\\[")) return markdown;
  let out = "";
  let done = 0;
  const walk = (node: { type: string; position?: Position; children?: unknown[] }): void => {
    const [from, to] = [node.position?.start.offset, node.position?.end.offset];
    if (node.type === "math" && from !== undefined && to !== undefined && markdown[from] === "\\") {
      const body = markdown.slice(from + 2, to - 2);
      out += markdown.slice(done, from) + (markdown[from + 1] === "[" ? "$$" + body + "$$" : "$" + body.trim() + "$");
      done = to;
    }
    for (const child of node.children ?? []) walk(child as typeof node);
  };
  walk(parser.parse(markdown));
  return out + markdown.slice(done);
}

/** Further back than this, an opener is a stray one and not a formula being written. */
const OPEN_WINDOW = 1200;

/** Where a formula still being written begins, or -1. */
export function openFormulaAt(text: string): number {
  let open = -1;
  let close = "";
  let code = false;
  for (let i = 0; i < text.length - 1; i += 1) {
    const two = text.slice(i, i + 2);
    if (close) {
      if (close !== "\\)" || !/^\n\s*\n/.test(text.slice(i, i + 8))) {
        if (two === close) {
          close = "";
          open = -1;
          i += 1;
        } else if (two === "\\\\") i += 1;
        continue;
      }
      // An inline formula does not cross a paragraph.
      close = "";
      open = -1;
      continue;
    }
    if (text[i] === "`") code = !code;
    if (text[i] === "\n" && text[i + 1] === "\n") code = false;
    if (code) continue;
    const next = two === "\\(" ? "\\)" : two === "\\[" ? "\\]" : two === "$$" ? "$$" : "";
    if (next) {
      [open, close] = [i, next];
      i += 1;
    } else if (two === "\\\\") i += 1;
  }
  return open >= 0 && text.length - open <= OPEN_WINDOW ? open : -1;
}

/** The streamed tail without the half of a formula it ends in: raw LaTeX is noise until it closes. */
export function hideOpenFormula(text: string): string {
  const at = openFormulaAt(text);
  return at < 0 ? text : text.slice(0, at);
}

/**
 * Text copied out of an answer, its formulas as LaTeX. The browser's own copy
 * of a MathML fraction is its digits, one under the other, on lines of their own.
 */
export function copyWithFormulas(event: ClipboardEvent, root: HTMLElement): void {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || !event.clipboardData) return;
  const range = selection.getRangeAt(0);
  const formulas = root.querySelectorAll<HTMLElement>(".md-math");
  if (![...formulas].some((f) => range.intersectsNode(f))) return;
  // A selection that starts or ends inside a formula takes the whole of it.
  const whole = range.cloneRange();
  const around = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".md-math") ?? null;
  const [from, to] = [around(range.startContainer), around(range.endContainer)];
  if (from) whole.setStartBefore(from);
  if (to) whole.setEndAfter(to);
  const box = root.ownerDocument.createElement("div");
  box.style.cssText = "position:fixed;left:-9999px;top:0;white-space:normal";
  box.append(whole.cloneContents());
  for (const f of box.querySelectorAll<HTMLElement>(".md-math")) {
    const mark = f.dataset.display ? "$$" : "$";
    f.replaceWith(`${mark}${f.dataset.tex ?? ""}${mark}`);
  }
  // Laid out, so that `innerText` breaks lines where the blocks are.
  root.ownerDocument.body.append(box);
  const text = box.innerText ?? box.textContent ?? "";
  event.clipboardData.setData("text/html", box.innerHTML);
  box.remove();
  event.clipboardData.setData("text/plain", text);
  event.preventDefault();
}
