import {
  CITATION_CLOSE,
  CITATION_OPEN,
  citationRe,
  isAbbreviationStop,
  notInDocumentRe,
  parseCitation,
  sentenceEndRe,
} from "./citations";
import { claimBefore, coCitationsBefore } from "./answer-tables";

export const CITATION_SCHEME = "pagewise-cite:";

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: object;
  position?: object;
}

const SKIP = new Set(["link", "linkReference", "inlineCode", "code", "citeClaim", "citeAbsent"]);

/** Class of the `〔—〕` mark as drawn: a muted chip, not raw brackets (v44). */
export const NOT_IN_DOCUMENT_CLASS = "cite-absent";

/** `〔—〕` as a node: the model's own "the document does not contain this". */
function absentNode(): MdNode {
  return {
    type: "citeAbsent",
    data: { hName: "span", hProperties: { className: ["cite", NOT_IN_DOCUMENT_CLASS] } },
    children: [{ type: "text", value: "—" }],
  };
}

export interface CitationLink {
  pages: number[];
  quote: string | null;
  claim?: string;
  siblings?: Array<{ pages: number[]; quote: string }>;
}

export function citationUrl(link: CitationLink): string {
  const data: Record<string, unknown> = { p: link.pages, q: link.quote };
  if (link.claim) data.c = link.claim;
  if (link.siblings && link.siblings.length > 0) {
    data.s = link.siblings.map((s) => ({ p: s.pages, q: s.quote }));
  }
  return `${CITATION_SCHEME}${encodeURIComponent(JSON.stringify(data))}`;
}

export function parseCitationUrl(url: string): CitationLink | null {
  if (!url.startsWith(CITATION_SCHEME)) return null;
  try {
    const raw = JSON.parse(decodeURIComponent(url.slice(CITATION_SCHEME.length))) as {
      p?: unknown;
      q?: unknown;
      c?: unknown;
      s?: unknown;
    };
    const pages = Array.isArray(raw.p) ? raw.p.filter((n): n is number => Number.isInteger(n) && n >= 1) : [];
    if (pages.length === 0) return null;
    const siblings = Array.isArray(raw.s)
      ? raw.s
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const sPages = Array.isArray((item as { p?: unknown }).p)
              ? (item as { p: unknown[] }).p.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1)
              : [];
            const sQuote = (item as { q?: unknown }).q;
            return sPages.length > 0 && typeof sQuote === "string" && sQuote
              ? { pages: sPages, quote: sQuote }
              : null;
          })
          .filter((x): x is { pages: number[]; quote: string } => x !== null)
      : [];
    return {
      pages,
      quote: typeof raw.q === "string" && raw.q ? raw.q : null,
      ...(typeof raw.c === "string" && raw.c ? { claim: raw.c } : {}),
      ...(siblings.length > 0 ? { siblings } : {}),
    };
  } catch {
    return null;
  }
}

export function citationLabel(pages: readonly number[]): string {
  return pages.length > 1 ? `${pages[0]}–${pages[pages.length - 1]}` : String(pages[0]);
}

function sourceIndex(source: string, from: number, marker: string): number {
  const at = source.indexOf(marker, Math.max(0, from));
  return at >= 0 ? at : source.indexOf(marker);
}

interface MarkerPiece {
  kind: "marker";
  link: MdNode;
}
interface NodePiece {
  kind: "node";
  node: MdNode;
}
type Piece = MarkerPiece | NodePiece;

function tokenizeTextChild(value: string, source: string, nodeStart: number): Piece[] | null {
  const re = citationRe();
  let match: RegExpExecArray | null;
  let last = 0;
  const out: Piece[] = [];
  while ((match = re.exec(value)) !== null) {
    const parsed = parseCitation(match[1]!);
    const absent = !parsed && new RegExp(`^${notInDocumentRe().source}$`).test(match[0]);
    if (!parsed && !absent) continue;
    const before = value.slice(last, match.index);
    if (before) out.push({ kind: "node", node: { type: "text", value: before } });
    if (!parsed) {
      // `〔—〕` is not a source, so no chip to check and no claim span: just the mark.
      out.push({ kind: "node", node: absentNode() });
      last = match.index + match[0].length;
      continue;
    }
    const at = source ? sourceIndex(source, nodeStart + match.index, match[0]) : -1;
    const claim = at >= 0 ? claimBefore(source, at) : "";
    const siblings = at >= 0 && claim ? coCitationsBefore(source, at) : [];
    out.push({
      kind: "marker",
      link: {
        type: "link",
        url: citationUrl({
          ...parsed,
          ...(claim ? { claim } : {}),
          ...(siblings.length > 0 ? { siblings } : {}),
        }),
        children: [{ type: "text", value: citationLabel(parsed.pages) }],
      },
    });
    last = match.index + match[0].length;
  }
  if (out.length === 0) return null;
  if (last < value.length) out.push({ kind: "node", node: { type: "text", value: value.slice(last) } });
  return out;
}

function nodeHasVisibleText(node: MdNode): boolean {
  if (node.type === "text") return typeof node.value === "string" && /\S/.test(node.value);
  if (Array.isArray(node.children)) return node.children.some(nodeHasVisibleText);
  if (node.type === "math") return true;
  return node.type === "inlineCode" && typeof node.value === "string" && /\S/.test(node.value);
}

function splitAtLastSentenceBoundary(text: string): { head: string; tail: string } | null {
  const stops = sentenceEndRe();
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = stops.exec(text)) !== null) {
    // `Sec. 4`, `Dr. Smith`, `e.g.` end no sentence, as in `claimBefore` (30.1).
    if (text[m.index] === "." && isAbbreviationStop(text, m.index)) continue;
    if (m.index < text.length - 1) start = m.index + m[0].length;
  }
  if (start === 0) return null;
  const lead = text.slice(start).match(/^\s*/)![0].length;
  return { head: text.slice(0, start + lead), tail: text.slice(start + lead) };
}

/**
 * Wrap a claim in its span. `cites` are the URLs of the markers that follow it,
 * space-separated (they are URI-encoded, so hold no spaces): the span draws its
 * own state from their checks (42.x) instead of reading its sibling chips' DOM.
 */
function wrapClaimSpan(nodes: MdNode[], cites = ""): MdNode[] {
  if (nodes.length === 0) return [];
  const trimmed = [...nodes];
  if (trimmed[0]?.type === "text" && typeof trimmed[0].value === "string") {
    const lead = trimmed[0].value.match(/^\s+/)?.[0] ?? "";
    if (lead.length > 0) {
      const rest = trimmed[0].value.slice(lead.length);
      if (!rest) {
        trimmed.shift();
        const wrapped = wrapClaimSpan(trimmed, cites);
        return [{ type: "text", value: lead }, ...wrapped];
      }
      trimmed[0] = { ...trimmed[0], value: rest };
      return [
        { type: "text", value: lead },
        ...wrapClaimSpan(trimmed, cites),
      ];
    }
  }
  const last = trimmed[trimmed.length - 1];
  if (last?.type === "text" && typeof last.value === "string") {
    const stripped = last.value.replace(/[ \t]+$/, "");
    if (!stripped) trimmed.pop();
    else if (stripped !== last.value) trimmed[trimmed.length - 1] = { ...last, value: stripped };
  }
  if (!trimmed.some(nodeHasVisibleText)) return nodes;
  return [
    {
      type: "citeClaim",
      data: { hName: "span", hProperties: { className: ["cite-claim"], ...(cites ? { dataCites: cites } : {}) } },
      children: trimmed,
    },
  ];
}

const offsetOf = (n: MdNode, edge: "start" | "end") =>
  (n.position as Record<string, { offset?: number } | undefined> | undefined)?.[edge]?.offset;

function findBalancedClose(source: string, openOffset: number, limit: number): number {
  let depth = 1;
  for (let k = openOffset + 1; k < limit; k += 1) {
    const ch = source[k];
    if (ch === CITATION_OPEN) depth += 1;
    else if (ch === CITATION_CLOSE) {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return -1;
}

// A marker whose quote GFM split into several nodes (a URL, an email, `code`, `__x__`, `[2](x)`) showed as raw
// text: its nodes become one text node again, from the source (v31.3).
function rejoinSplitMarkers(children: MdNode[], source: string): MdNode[] {
  const out: MdNode[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const [child, start, end] = [children[i]!, offsetOf(children[i]!, "start"), offsetOf(children[i]!, "end")];
    const raw = child.type === "text" && start !== undefined && end !== undefined ? source.slice(start, end) : "";
    const open = raw.lastIndexOf(CITATION_OPEN);
    const lineEnd = end !== undefined ? source.indexOf("\n", end) : -1;
    const closeLimit = lineEnd >= 0 ? lineEnd : source.length;
    const closeAt =
      open >= 0 && start !== undefined && end !== undefined && !raw.slice(open).includes(CITATION_CLOSE)
        ? findBalancedClose(source, start + open, closeLimit)
        : -1;
    // Only a marker: "财税〔[2024](x)〕3号" is a bracket around a link, and stays as parsed.
    const marker = closeAt >= 0 && parseCitation(source.slice(start! + open + 1, closeAt)) !== null;
    const j = !marker || (lineEnd >= 0 && lineEnd < closeAt) ? -1 : children.findIndex((c, k) => k > i && (offsetOf(c, "end") ?? -1) > closeAt);
    if (j < 0) {
      out.push(child);
      continue;
    }
    const last = offsetOf(children[j]!, "end")!;
    // Only the marker is taken from source: the prose around it keeps its parsed form (`&amp;` stays `&`).
    const tail = children[j]!.type === "text" ? String(children[j]!.value) : "";
    const value = String(child.value).slice(0, String(child.value).lastIndexOf(CITATION_OPEN)) +
      source.slice(start! + open, closeAt + 1) + (tail.includes(CITATION_CLOSE) ? tail.slice(tail.indexOf(CITATION_CLOSE) + 1) : source.slice(closeAt + 1, last));
    out.push({ type: "text", value, position: { start: { offset: start }, end: { offset: last } } });
    i = j;
  }
  return out;
}

function transformInlineChildren(children: MdNode[], source: string): MdNode[] {
  if (source) children = rejoinSplitMarkers(children, source);
  const pieces: Piece[] = [];
  let sawMarker = false;
  for (const child of children) {
    if (child.type === "text" && typeof child.value === "string") {
      const start = (child.position as { start?: { offset?: number } } | undefined)?.start?.offset ?? 0;
      const split = tokenizeTextChild(child.value, source, start);
      if (split) {
        sawMarker = true;
        pieces.push(...split);
        continue;
      }
      pieces.push({ kind: "node", node: child });
    } else {
      if (!SKIP.has(child.type)) transform(child, source);
      pieces.push({ kind: "node", node: child });
    }
  }
  if (!sawMarker) return children;

  const out: MdNode[] = [];
  let sentenceBuf: MdNode[] = [];
  let i = 0;
  while (i < pieces.length) {
    const p = pieces[i]!;
    if (p.kind === "node") {
      const n = p.node;
      if (n.type === "text" && typeof n.value === "string") {
        const split = splitAtLastSentenceBoundary(n.value);
        if (split) {
          out.push(...sentenceBuf, { type: "text", value: split.head });
          sentenceBuf = split.tail ? [{ type: "text", value: split.tail }] : [];
          i += 1;
          continue;
        }
      }
      if (n.type === "break") {
        out.push(...sentenceBuf, n);
        sentenceBuf = [];
        i += 1;
        continue;
      }
      sentenceBuf.push(n);
      i += 1;
      continue;
    }

    // Group consecutive markers (and whitespace-only text between them) so
    // `claim〔p2 "a"〕 〔p3 "b"〕` wraps `claim` once and keeps all chips adjacent.
    const markerLinks: MdNode[] = [p.link];
    let j = i + 1;
    while (j < pieces.length) {
      const next = pieces[j]!;
      if (next.kind === "marker") {
        markerLinks.push(next.link);
        j += 1;
        continue;
      }
      if (
        next.node.type === "text" &&
        typeof next.node.value === "string" &&
        /^[ \t]+$/.test(next.node.value) &&
        pieces[j + 1]?.kind === "marker"
      ) {
        j += 1;
        continue;
      }
      break;
    }

    out.push(...wrapClaimSpan(sentenceBuf, markerLinks.map((l) => l.url ?? "").join(" ")), ...markerLinks);
    // The stop that closes the sentence stays on the number's line (49.0): "…违约金³" and then "。" alone below it.
    const after = pieces[j];
    const stop = after?.kind === "node" && after.node.type === "text" ? /^[，。；：、！？）」』”,.;:!?)]+/.exec(after.node.value ?? "")?.[0] : undefined;
    if (stop && after?.kind === "node") {
      const lastLink = out.pop()!;
      out.push({ type: "citeTail", data: { hName: "span", hProperties: { className: ["cite-tail"] } }, children: [lastLink, { type: "text", value: stop }] });
      const rest = after.node.value!.slice(stop.length);
      pieces[j] = { kind: "node", node: { ...after.node, value: rest } };
    }
    sentenceBuf = [];
    i = j;
  }
  out.push(...sentenceBuf);
  return out;
}

function transform(node: MdNode, source: string): void {
  if (!Array.isArray(node.children)) return;
  node.children = transformInlineChildren(node.children, source);
}

/** Stands for a `|` in a quote while the Markdown is parsed, one character for one, so that offsets stay. */
const BAR = "\uE07C";

/** `markdown` with no quote of a table's row ending the cell it is cited in (61.0); `remarkCitations` puts the bars back. */
export const shieldBars = (markdown: string): string => markdown.replace(citationRe(), (marker) => marker.replace(/(\\[\\|])|\|/g, (_, escaped?: string) => escaped ?? BAR));

function unshield(node: MdNode): void {
  if (node.value) node.value = node.value.replaceAll(BAR, "|");
  node.children?.forEach(unshield);
}

export function remarkCitations() {
  return (tree: MdNode, file?: { value?: unknown }) => {
    unshield(tree);
    transform(tree, typeof file?.value === "string" ? file.value.replaceAll(BAR, "|") : "");
  };
}
