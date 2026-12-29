import { markdownToPlainText } from "./markdown-text";

const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho varsigma sigma tau upsilon phi chi psi omega".split(" ");
const SIGNS: Record<string, string> = {
  times: "×", cdot: "·", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", sim: "∼", pm: "±", infty: "∞", to: "→", in: "∈", sum: "∑", quad: " ",
};

function sign(name: string): string {
  const greek = GREEK.indexOf(name.toLowerCase());
  if (greek < 0) return SIGNS[name] ?? name;
  return String.fromCharCode((name[0] === name[0]!.toLowerCase() ? 0x3b1 : 0x391) + greek);
}

/** A formula in one line of plain characters: `\tau = 0.07` is "τ = 0.07". */
const plain = (tex: string) =>
  tex
    .replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1/$2")
    .replace(/\\(?:text|math)[a-z]*\{([^{}]*)\}/g, "$1")
    .replace(/\\([A-Za-z]+)/g, (_, name: string) => sign(name))
    .replace(/\\[,;:! ]/g, " ")
    .replace(/[{}\\]/g, "")
    .trim();

/** Is there a formula in it? An amount is not one: "$5 and $6". */
const FORMULA = /\$\$([^$]+)\$\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\d)/;
export const hasFormula = (text: string) => FORMULA.test(text);

/** What the assistant wrote, for a place that shows plain text (58.0): a card in the margin, a title. */
export function plainWords(markdown: string): string {
  return markdownToPlainText(markdown.replace(new RegExp(FORMULA, "g"), (_, ...tex: (string | undefined)[]) => plain(tex.slice(0, 4).find(Boolean) ?? "")));
}
