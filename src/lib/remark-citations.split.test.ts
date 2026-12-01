import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkCitations } from "./remark-citations";

function links(md: string) {
  const proc = unified().use(remarkParse).use(remarkGfm).use(remarkCitations as never);
  const tree = proc.runSync(proc.parse(md), { value: md } as never) as any;
  const out: string[] = [];
  const walk = (n: any) => { if (n.type === "link" && String(n.url).startsWith("pagewise-cite:")) out.push(n.url); (n.children ?? []).forEach(walk); };
  walk(tree);
  return out.length;
}
describe("a marker whose quote GFM splits (v31.3)", () => {
  it.each([
    ['Contact us〔p3 "visit www.example.com for details"〕.'],
    ['Email〔p3 "write to help@example.com today"〕.'],
    ['Range〔p3 "between ~5 and ~6 percent"〕.'],
    ['Stars〔p3 "p < 0.05* and *trend"〕.'],
    ['Under〔p3 "the __init__ method"〕.'],
    ['Esc〔p3 "costs $5 \\ unit"〕.'],
    ['Amp〔p3 "R&amp;D spend"〕.'],
    ['| a | b |\n|---|---|\n| x〔p3 "x"〕 | y |'],
    ['Code〔p3 "the `foo` call"〕.'],
    ['Link〔p3 "see [1] and [2](x)"〕.'],
  ])("%s", (md) => { expect(links(md)).toBe(1); });
});

describe("prose around a rejoined marker", () => {
  it("keeps its parsed form", () => {
    const md = 'Claim〔p3 "see `foo`"〕 tail &amp; text.';
    const proc = unified().use(remarkParse).use(remarkGfm).use(remarkCitations as never);
    const tree = proc.runSync(proc.parse(md), { value: md } as never) as any;
    const text = JSON.stringify(tree);
    expect(text).toContain('" tail & text."');
    expect(text).not.toContain("tail &amp; text.\"}");
  });
});

describe("ordinary brackets around Markdown", () => {
  it("are left as parsed", () => {
    const md = "财税〔[2024](https://example.com)〕3号 and 〔*note*〕.";
    const proc = unified().use(remarkParse).use(remarkGfm).use(remarkCitations as never);
    const tree = proc.runSync(proc.parse(md), { value: md } as never) as any;
    const types: string[] = [];
    const walk = (n: any) => { types.push(n.type); (n.children ?? []).forEach(walk); };
    walk(tree);
    expect(types).toContain("link");
    expect(types).toContain("emphasis");
  });
});
