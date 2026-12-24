/**
 * "See Section 7" as a link (51.0), for a document that wrote the reference
 * out without linking it. No model: a reference becomes one only when exactly
 * one heading in this document carries its label; two, or none, and it stays
 * text. A reference into another document ("Section 4 of the Securities Act",
 * 《民法典》第五条) is never one of ours.
 */
import type { JumpSpot } from "../lib/jump-spot";
import type { DocHeading, PageText } from "../lib/types";
import { HEADING_ANCHOR_LINE_RE, isContentsPage, isReaderHeading } from "./knowledge-graph";

export interface WrittenRef {
  /** The reference's range in the text it was looked for in. */
  from: number;
  to: number;
  spot: JumpSpot;
}

/** One heading per label, or null where the document has several. */
type Targets = Map<string, JumpSpot | null>;

const ZH_DIGITS = "零一二三四五六七八九";

/** 十二 → 12, 一百零三 → 103; digits pass through. */
function zhNumber(raw: string): string {
  const s = raw.replace(/\s+/g, "").replace(/〇/g, "零");
  if (!/^[零一二三四五六七八九十百]+$/.test(s)) return s;
  let total = 0;
  let digit = 0;
  for (const ch of s) {
    if (ch === "十" || ch === "百") {
      total += (digit || 1) * (ch === "十" ? 10 : 100);
      digit = 0;
    } else digit = ZH_DIGITS.indexOf(ch);
  }
  return String(total + digit);
}

/** "Section 7.2", "Clause 7.2" and "§ 7.2" are one label; so are 第五条 and 第5条. */
function labelKey(keyword: string, label: string): string {
  const k = keyword.toLowerCase().replace(/\.$/, "").replace(/s$/, "");
  const kind = /^(?:sec|section|clause|§+)$/.test(k) ? "section" : k === "fig" ? "figure" : k;
  return `${kind}:${zhNumber(label).toLowerCase()}`;
}

const ZH_LABEL = String.raw`[一二三四五六七八九十百零〇]+|\d+(?:\.\d+)*`;
/** A numbered heading: "7. Additional Terms", "3.2 Fees", 五、违约责任. */
const NUMBERED_RE = new RegExp(String.raw`^(?:(\d+(?:\.\d+)*)\.?\s+(?=\S)|(\d+(?:\.\d+)*)[.、．]\s*(?=[\u3400-\u9fff])|([一二三四五六七八九十]+)、\s*(?=\S))`);
const ZH_HEADING_RE = new RegExp(String.raw`^第\s*(${ZH_LABEL})\s*([条章节])(?=[\s　:：]|$)`);
const ZH_ANNEX_RE = /^(附[件表录])\s*([一二三四五六七八九十]+|\d+|[A-Z])(?=[\s　:：]|$)/;
const CAPTION_RE = /^(Table|Figure|Fig\.)\s+(\d+(?:[.-]\d+)*)\s*[.:：—–|]/i;

/** The labels a heading (or a caption) goes by. */
function headingKeys(title: string, marked: boolean): string[] {
  const line = title.replace(/^\s*#+\s*/, "").replace(/\*\*/g, "").trim();
  const zh = ZH_HEADING_RE.exec(line);
  if (zh) return [labelKey(zh[2]!, zh[1]!)];
  const annex = ZH_ANNEX_RE.exec(line);
  if (annex) return [labelKey(annex[1]!, annex[2]!)];
  const caption = CAPTION_RE.exec(line);
  if (caption) return [labelKey(caption[1]!, caption[2]!)];
  const word = HEADING_ANCHOR_LINE_RE.exec(line);
  if (word) {
    if (!isReaderHeading(line, word)) return [];
    const [, keyword, label] = /^(\S+)\s+(.+)$/.exec(word[1]!) ?? [];
    return keyword && label ? [labelKey(keyword, label)] : [];
  }
  const n = marked ? NUMBERED_RE.exec(line) : null;
  return n ? [labelKey("section", (n[1] ?? n[2] ?? n[3])!)] : [];
}

/** "7. Additional Terms. "Additional permissions" are…": a clause whose number starts its paragraph. */
const RUN_IN_RE = /^(\d+(?:\.\d+)*)\.\s+(?=["“']?[A-Z])/;
/** With this many numbered headings marked as headings, a numbered line that is not one is a list. */
const MARKED_ENOUGH = 3;

/** The words to look a heading up by: its title, with a number like 7.2 whole, not the clause that may follow on its line. */
const titleOf = (line: string) =>
  (/^\S+\s+(?:[^.。]|\.(?=\d)){1,60}/.exec(line.replace(/^#+\s*/, "").replace(/\*\*/g, "")) ?? [line])[0].trim();

const cache = new WeakMap<readonly PageText[], Targets>();

export function refTargets(pages: readonly PageText[], outline: readonly DocHeading[] = []): Targets {
  const hit = cache.get(pages);
  if (hit) return hit;
  const out: Targets = new Map();
  const titles = new Map<string, string>();
  const add = (key: string, spot: JumpSpot, from: "outline" | "text" = "text") => {
    const had = out.get(key);
    const title = (spot.title ?? "").replace(/^#+|[\s*]/g, "").toLowerCase();
    const before = titles.get(from + key);
    titles.set(from + key, before ?? title);
    if (had === undefined) out.set(key, spot);
    // The bookmark and the line it names are one heading, and so is a title repeated on its page;
    // on another page, or with other words, it is a second.
    else if (had && (had.page !== spot.page || (before !== undefined && !before.startsWith(title) && !title.startsWith(before)))) out.set(key, null);
  };
  for (const h of outline) {
    for (const key of headingKeys(h.title, true)) add(key, { page: h.page, title: h.title, ...(h.at ? { at: h.at } : {}) }, "outline");
  }
  const runIn: Array<[string, JumpSpot]> = [];
  for (const p of pages) {
    if (!p.text) continue;
    const lines = p.text.split("\n");
    if (isContentsPage(p.text, lines)) continue;
    for (const line of lines) {
      const bare = line.trim();
      if (!bare) continue;
      const marked = /^#{1,6}\s/.test(bare) || /^\*\*[^*]+\*\*$/.test(bare);
      const spot = { page: p.page, title: titleOf(bare) };
      for (const key of headingKeys(bare, marked)) add(key, spot);
      const n = marked ? null : RUN_IN_RE.exec(bare);
      if (n) runIn.push([labelKey("section", n[1]!), spot]);
    }
  }
  if ([...out.keys()].filter((k) => k.startsWith("section:")).length < MARKED_ENOUGH) {
    const seen = new Set<string>();
    // Two on one page are two clauses here: nothing marks either as the heading.
    for (const [key, spot] of runIn) seen.has(key) ? out.set(key, null) : (seen.add(key), add(key, spot));
    // Clauses count up from the start; a number with nothing before it is something else.
    for (const [key] of runIn) {
      const n = /^section:(\d+)$/.exec(key)?.[1];
      if (n && Number(n) > 1 && !out.has(`section:${Number(n) - 1}`)) out.set(key, null);
    }
  }
  cache.set(pages, out);
  return out;
}

const EN_LABEL = String.raw`\d+(?:[.-]\d+)*|[A-Z](?:\.\d+)+|[IVX]{1,6}(?![A-Za-z])|[A-Z](?![A-Za-z])`;
const EN_REF_RE = new RegExp(
  String.raw`(?:\b((?:[Ss]ection|SECTION|[Aa]rticle|ARTICLE|[Cc]lause|CLAUSE|[Ss]chedule|SCHEDULE|[Ee]xhibit|EXHIBIT|[Aa]ppendix|APPENDIX|[Aa]nnex|ANNEX|[Tt]able|[Ff]igure)s?|[Ss]ec\.|[Ff]ig\.)|(§+))\s*(${EN_LABEL})((?:\([a-zA-Z0-9]{1,4}\))*)(?![.-]?\d|\.[a-z]|-[A-Z])`,
  "g",
);
/** The rest of "Sections 2.1, 3 and 4(a)". */
const EN_MORE_RE = /^(\s*(?:,\s*(?:and|or)?|and|or|through|to|&|–)\s*)(\d+(?:[.-]\d+)*)((?:\([a-zA-Z0-9]{1,4}\))*)(?![\d%])/;
const ZH_REF_RE = new RegExp(String.raw`第\s*(${ZH_LABEL})\s*([条章节])|(附[件表录])\s*([一二三四五六七八九十]+|\d+|[A-Z])`, "g");

/** "of the Securities Act", "of [RFC5234]", "of GNU GPL": a name, so another document's. */
const OTHER_AFTER_EN = /^\s*,?\s*(?:of|under|in)\s+(?:(?:the|that|such)\s+)?(?:\[|RFC\b|[A-Z][\w.'’&-]*\s+(?:of\s+|and\s+|for\s+)?[A-Z]|[A-Z]{2,}\b)/;
const OTHER_BEFORE_EN = /(?:\]|\bRFC\s*\d+|\b(?:Act|Code|Regulations?|Directive|Rules?|License|U\.S\.C\.|C\.F\.R\.))\s*,?\s*(?:at\s+)?$|\bthis\s+$/;
/** 《民法典》第五条, 依照合同法第五条; 本法第五条 and 本办法第五条 are this one's. */
const OTHER_BEFORE_ZH = /》\s*(?:[（(][^）)]{0,20}[）)])?\s*$|(?<!本)(?:法典|法|条例|规定|办法|解释|细则)\s*$/;

/** The references in `text` (page `page`'s own words) that this document can answer. */
export function writtenRefs(text: string, page: number, targets: Targets): WrittenRef[] {
  const out: WrittenRef[] = [];
  const add = (keys: readonly string[], from: number, to: number) => {
    const spot = keys.map((k) => targets.get(k)).find((s) => s !== undefined);
    if (!spot) return;
    // The heading itself, on its own page: it starts the line its title starts with.
    const lineStart = from === 0 || text[from - 1] === "\n";
    if (lineStart && spot.page === page && spot.title?.replace(/\s+/g, "").startsWith(text.slice(from, to).replace(/\s+/g, ""))) return;
    out.push({ from, to, spot });
  };
  for (const m of text.matchAll(EN_REF_RE)) {
    const keyword = (m[1] ?? m[2])!;
    const label = m[3]!;
    // As in the cross-reference index: a letter is a label only after a capitalised word.
    if (!/^\d/.test(label) && !/^[A-Z§]/.test(keyword)) continue;
    const end = m.index + m[0].length;
    // Every number of the list first: what follows the last of them says whose they all are.
    const list = [{ label, from: m.index, to: end }];
    let at = end;
    for (let more = EN_MORE_RE.exec(text.slice(at, at + 40)); more; more = EN_MORE_RE.exec(text.slice(at, at + 40))) {
      const from = at + more[1]!.length;
      at += more[0].length;
      list.push({ label: more[2]!, from, to: at });
    }
    if (OTHER_AFTER_EN.test(text.slice(at, at + 80)) || OTHER_BEFORE_EN.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
    // "Section 5, 10 days after": a plain word before a list means one number.
    const plural = /s$|§§/.test(keyword);
    for (const { label: l, from, to } of plural ? list : list.slice(0, 1)) {
      const range = plural && l.includes("-") && !targets.has(labelKey(keyword, l));
      // "Figure 1-2" is that figure or none; "Sections 3-5" are three, and the first is linked.
      if (range) add([labelKey(keyword, l.split("-")[0]!)], from, text.indexOf(l, from) + l.indexOf("-"));
      else add([labelKey(keyword, l)], from, to);
    }
  }
  for (const m of text.matchAll(ZH_REF_RE)) {
    if (OTHER_BEFORE_ZH.test(text.slice(Math.max(0, m.index - 24), m.index).replace(/\n/g, ""))) continue;
    const keys = m[2] ? [labelKey(m[2], m[1]!), ...(m[2] === "条" ? [labelKey("section", m[1]!)] : [])] : [labelKey(m[3]!, m[4]!)];
    add(keys, m.index, m.index + m[0].length);
  }
  return out.sort((a, b) => a.from - b.from);
}
