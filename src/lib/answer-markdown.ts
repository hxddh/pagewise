import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { CitationMove } from "./citation-fixes";
import { remarkMath } from "./remark-math";

/** An answer's Markdown read as it is drawn (50.0), for what changes its text: code is found, not guessed at. */
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

interface Node {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: unknown[];
}

/** Where the nodes of these types are in the source, in order. */
export function rangesOf(markdown: string, ...types: string[]): Array<[from: number, to: number]> {
  const out: Array<[number, number]> = [];
  const walk = (node: Node): void => {
    const [from, to] = [node.position?.start.offset, node.position?.end.offset];
    if (types.includes(node.type) && from !== undefined && to !== undefined) out.push([from, to]);
    for (const child of node.children ?? []) walk(child as Node);
  };
  walk(parser.parse(markdown));
  return out;
}

/** The moves made in an answer's text, and never in its code: there a marker is the reader's string. */
export function applyCitationMoves(text: string, moves: readonly CitationMove[]): string {
  return moves.reduce((s, { raw, fixed }) => {
    if (!raw || !s.includes(raw)) return s;
    const code = rangesOf(s, "code", "inlineCode");
    return s.replaceAll(raw, (found, at: number) => (code.some(([from, to]) => at >= from && at < to) ? found : fixed));
  }, text);
}
