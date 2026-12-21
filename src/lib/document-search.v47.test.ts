import { describe, expect, it } from "vitest";
import { FIGURE_TEXT_HEADING, searchDocumentPages } from "./document-search";
import { highlightOccurrences } from "../features/preview/search-highlight";
import type { PageText, TextItemRect } from "./types";

const page = (text: string, n = 1) => ({ page: n, text, source: "native" }) as PageText;

describe("the figure-text heading is not searched (v47 review §3.3-1)", () => {
  const text = `Text on the page.\n\n${FIGURE_TEXT_HEADING}\nchart text inside`;

  it("finds only the words on the page and in its figures, not the heading", () => {
    const hits = searchDocumentPages([page(text)], "text", 200);
    expect(hits.map((h) => h.match.toLowerCase())).toEqual(["text", "text"]);
    expect(hits.map((h) => h.index)).toEqual([0, text.lastIndexOf("text")]);
    expect(searchDocumentPages([page(text)], "figures", 200)).toHaveLength(0);
  });

  it("numbers the hits as the page's runs light them", () => {
    const runs: TextItemRect[] = [
      { text: "Text on the page.", rect: { x: 0, y: 700, width: 170, height: 12 } },
      { text: "chart text inside", rect: { x: 0, y: 400, width: 170, height: 12 } },
    ];
    const geometry = {
      viewportWidth: 612,
      viewportHeight: 792,
      toPdfPoint: (x: number, y: number) => [x, 792 - y] as [number, number],
      toViewportPoint: (x: number, y: number) => [x, 792 - y] as [number, number],
      view: [0, 0, 612, 792] as [number, number, number, number],
    };
    const lit = new Set(highlightOccurrences(runs, "text", geometry).map((o) => o.occurrence));
    expect(lit.size).toBe(searchDocumentPages([page(text)], "text", 200).length);
  });

  it("still shows the heading in a snippet that runs across it", () => {
    const [, figureHit] = searchDocumentPages([page(text)], "text", 200);
    expect(figureHit!.snippet).toContain(FIGURE_TEXT_HEADING);
  });
});

describe("a suspended hyphen is not a line wrap (v47 review §3.3-2)", () => {
  it("'pre and post' finds 'pre- and post-war'", () => {
    const text = "Both pre- and post-war figures are given.";
    const [hit] = searchDocumentPages([page(text)], "pre and post", 200);
    expect(hit?.index).toBe(text.indexOf("pre-"));
    expect(hit?.match).toBe("pre- and post");
    expect(searchDocumentPages([page(text)], "pre- and post-war", 200)).toHaveLength(1);
    expect(searchDocumentPages([page(text)], "preand", 200)).toHaveLength(0);
  });

  it("a hyphen at the end of a line still joins the word it wraps", () => {
    expect(searchDocumentPages([page("we will im-\nprove it")], "improve", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("we will im-  \n  prove it")], "improve", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("co\u2010\nordinated work")], "coordinated", 200)).toHaveLength(1);
  });

  it("ranges and compounds are as they were", () => {
    expect(searchDocumentPages([page("from 2019-2020 on")], "2019-2020", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("Full co-operation is required.")], "cooperation", 200)).toHaveLength(1);
    expect(searchDocumentPages([page("a 2019- and 2020-era change")], "2019- and", 200)).toHaveLength(1);
  });
});
