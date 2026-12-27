import { beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ items: [] as unknown[], turned: false, onSide: false }));
vi.mock("./finding-anchors", () => ({ pageRuns: async () => ({ items: page.items, fallback: false }) }));
vi.mock("./pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 600,
    viewportHeight: 800,
    view: [0, 0, 600, 800],
    toViewportPoint: (x: number, y: number) => (page.onSide ? [y, 600 - x] : page.turned ? [600 - x, y] : [x, 800 - y]),
  }),
}));

import { headingTops, passageAt, spotTop } from "./jump-spot";

const run = (text: string, x: number, y: number, height = 12) => ({ text, rect: { x, y, width: text.length * 6, height } });

describe("where a jump lands", () => {
  beforeEach(() => {
    page.turned = false;
    page.onSide = false;
    page.items = [run("As the Fees clause says, wait.", 72, 700), run("Fees", 72, 300, 16), run("Paid monthly,", 72, 270), run("in advance.", 160, 270), run("On time.", 72, 250)];
  });

  it("uses the document's own point, with a little room above it", async () => {
    expect(await spotTop("/a.pdf", { page: 2, at: [72, 400] })).toBeCloseTo((400 - 6) / 800);
    expect(await spotTop("/a.pdf", { page: 2, at: [72, 799] })).toBe(0);
  });

  it("finds a heading by its words, before a sentence that mentions them", async () => {
    expect(await spotTop("/a.pdf", { page: 2, title: "## Fees" })).toBeCloseTo((800 - 316 - 6) / 800);
  });

  it("is only the page when nothing says where", async () => {
    expect(await spotTop("/a.pdf", { page: 2 })).toBeNull();
    expect(await spotTop("/a.pdf", { page: 2, title: "Nowhere to be found" })).toBeNull();
    expect(await passageAt("/a.pdf", { page: 2 })).toBeNull();
  });

  it("reads the passage under the point, a line at a time", async () => {
    const got = await passageAt("/a.pdf", { page: 2, at: [72, 318] });
    expect(got?.heading).toBe("Fees");
    expect(got?.snippet).toBe("Paid monthly, in advance. On time.");
    expect(got?.region).toEqual({ x: 0, y: 152, width: 600, height: 170 });
    page.turned = true;
    expect((await passageAt("/a.pdf", { page: 2, at: [72, 318] }))?.region).toBeUndefined();
  });

  it("is not taken for the heading just above, whose line the point touches", async () => {
    page.items = [run("9.2 Methods", 72, 400, 16), run("9.2.1 Safe", 72, 372, 14), run("Body.", 72, 350)];
    expect((await passageAt("/a.pdf", { page: 2, at: [72, 408] }))?.heading).toBe("9.2 Methods");
    expect((await passageAt("/a.pdf", { page: 2, at: [72, 406] }))?.heading).toBe("9.2.1 Safe");
    // A point on the baseline is that line's.
    expect((await passageAt("/a.pdf", { page: 2, at: [72, 400] }))?.heading).toBe("9.2 Methods");
  });

  it("joins Chinese lines as they were set, without a space", async () => {
    page.items = [run("第七条 维护", 72, 300, 16), run("响应时间不超过两小时，到场", 72, 270), run("时间不超过六小时。", 72, 250)];
    expect((await passageAt("/a.pdf", { page: 2, at: [72, 318] }))?.snippet).toBe("响应时间不超过两小时，到场时间不超过六小时。");
  });
});

describe("where a page's headings stand (55.0)", () => {
  const h = (title: string, at?: [number, number]) => ({ title, page: 2, level: 1, ...(at ? { at } : {}) });
  const tops = async (headings: ReturnType<typeof h>[], readText?: boolean) => {
    const found = await headingTops("/a.pdf", 2, headings, readText);
    return headings.map((x) => found.get(x));
  };

  beforeEach(() => {
    page.turned = false;
    page.onSide = false;
    page.items = [run("3. Fees", 72, 600, 16), run("Paid monthly.", 72, 570), run("4. Term", 72, 200, 16)];
  });

  it("by the document's point, else by the line of its words", async () => {
    expect(await tops([h("3. Fees", [72, 640]), h("4. Term"), h("5. Not here")])).toEqual([0.2, (800 - 216) / 800, undefined]);
  });

  it("does not take one point given to several for the place of any", async () => {
    expect(await tops([h("3. Fees", [0, 800]), h("4. Term", [0, 800])])).toEqual([(800 - 616) / 800, (800 - 216) / 800]);
  });

  it("reads no words of a page that has none yet", async () => {
    expect(await tops([h("3. Fees", [72, 640]), h("4. Term")], false)).toEqual([0.2, undefined]);
  });

  it("takes the upper edge of a line on a page turned on its side", async () => {
    page.onSide = true;
    page.items = [{ text: "3. Fees", rect: { x: 100, y: 300, width: 16, height: 60 } }];
    expect((await tops([h("3. Fees")]))[0]).toBeCloseTo((600 - 116) / 800);
    expect(await spotTop("/a.pdf", { page: 2, title: "3. Fees" })).toBeCloseTo((600 - 116 - 6) / 800);
  });
});
