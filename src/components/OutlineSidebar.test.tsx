// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OutlineSidebar } from "./OutlineSidebar";
import { activeHeadingIndex } from "../lib/outline-nav";
import type { DocHeading } from "../lib/types";

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

const outline = (levels: number[]): DocHeading[] =>
  levels.map((level, i) => ({ title: `Heading ${i + 1}`, page: 1, level }));

/** The depth each row is drawn at, read off the custom property the CSS uses. */
function depths(levels: number[]): number[] {
  const { container } = render(
    <OutlineSidebar outline={outline(levels)} active={activeHeadingIndex(outline(levels), 1)} tabs={null} onSelect={() => {}} />,
  );
  return [...container.querySelectorAll<HTMLElement>(".outline-item")].map((el) =>
    Number(el.style.getPropertyValue("--outline-depth")),
  );
}

/**
 * How far each heading is indented.
 *
 * The stylesheet carried a single `.level-2` rule, so a heading at level 3 or
 * deeper matched nothing and inherited level 1's padding — measured at 64px for
 * levels 1, 3, 4 and 5 alike. A document with three heading levels had an
 * outline that read as flat, which is the one thing an outline is for.
 *
 * jsdom has no layout engine, so this asserts the depth the row is given rather
 * than the pixels it becomes; the arithmetic from depth to padding is one line
 * of CSS, and the geometry was verified once with the screenshot harness
 * (8, 20, 32, 44, 56px for levels 1 to 5).
 */
describe("outline indentation", () => {
  it("gives every level its own depth, not just the second", () => {
    expect(depths([1, 2, 3, 4, 5])).toEqual([0, 1, 2, 3, 4]);
  });

  it("stops indenting past the depth a 160px sidebar can carry", () => {
    // PDF outlines nest as deep as their author liked. Uncapped, the title
    // would be pushed out of the sidebar entirely.
    expect(depths([6, 9, 40])).toEqual([4, 4, 4]);
  });

  it("treats a malformed level as top level rather than a negative indent", () => {
    // `level` comes from the document, not from us.
    expect(depths([0, -3, 1])).toEqual([0, 0, 0]);
  });
});

/**
 * A long book's outline folds (39.0): the path to the reader's section is open,
 * the rest folded, and an entry the reader opens or closes stays that way.
 */
describe("a collapsible outline", () => {
  const book: DocHeading[] = [
    { title: "1 Intro", page: 1, level: 1 },
    { title: "1.1 Scope", page: 2, level: 2 },
    { title: "2 Method", page: 10, level: 1 },
    { title: "2.1 Data", page: 11, level: 2 },
    { title: "2.1.1 Sources", page: 12, level: 3 },
    { title: "3 Results", page: 20, level: 1 },
    { title: "3.1 Tables", page: 21, level: 2 },
  ];
  const titles = (c: HTMLElement) => [...c.querySelectorAll(".outline-title")].map((el) => el.textContent);
  const mount = (page: number) =>
    render(<OutlineSidebar outline={book} active={activeHeadingIndex(book, page)} tabs={null} onSelect={() => {}} />);

  it("opens the path to the current section and folds the rest", () => {
    const { container } = mount(12);
    expect(titles(container)).toEqual(["1 Intro", "2 Method", "2.1 Data", "2.1.1 Sources", "3 Results"]);
    expect(container.querySelector('[data-index="2"]')!.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-index="0"]')!.getAttribute("aria-expanded")).toBe("false");
    // A leaf is not a fold.
    expect(container.querySelector('[data-index="4"]')!.hasAttribute("aria-expanded")).toBe(false);
  });

  it("follows the reader into the next chapter", () => {
    const { container, rerender } = mount(1);
    expect(titles(container)).toEqual(["1 Intro", "1.1 Scope", "2 Method", "3 Results"]);
    rerender(<OutlineSidebar outline={book} active={activeHeadingIndex(book, 21)} tabs={null} onSelect={() => {}} />);
    expect(titles(container)).toEqual(["1 Intro", "2 Method", "3 Results", "3.1 Tables"]);
  });

  it("opens and closes an entry by its fold and by → / ←, without turning the page", () => {
    const onSelect = vi.fn();
    const { container } = render(<OutlineSidebar outline={book} active={activeHeadingIndex(book, 1)} tabs={null} onSelect={onSelect} />);
    fireEvent.click(container.querySelector('[data-index="5"] .outline-fold')!);
    expect(titles(container)).toContain("3.1 Tables");
    expect(onSelect).not.toHaveBeenCalled();
    const intro = container.querySelector<HTMLButtonElement>('[data-index="0"]')!;
    fireEvent.keyDown(intro, { key: "ArrowLeft" });
    expect(titles(container)).not.toContain("1.1 Scope");
    fireEvent.keyDown(intro, { key: "ArrowRight" });
    expect(titles(container)).toContain("1.1 Scope");
  });

  it("marks the section the reader is in, of several on a page, and keeps the page's others in sight (55.0)", () => {
    const two = [
      { title: "A", page: 3, level: 1 },
      { title: "A.1", page: 3, level: 2 },
      { title: "B", page: 3, level: 1 },
      { title: "B.1", page: 3, level: 2 },
    ];
    const current = (c: HTMLElement) => [...c.querySelectorAll('[aria-current] .outline-title')].map((e) => e.textContent);
    const { container, rerender } = render(<OutlineSidebar outline={two} active={1} tabs={null} onSelect={() => {}} />);
    expect(current(container)).toEqual(["A.1"]);
    rerender(<OutlineSidebar outline={two} active={2} tabs={null} onSelect={() => {}} />);
    expect(current(container)).toEqual(["B"]);
    expect(titles(container)).toEqual(["A", "A.1", "B", "B.1"]);
    // A press is the page's to answer: it says where the reader then is.
    fireEvent.click(container.querySelector('[data-index="0"]')!);
    expect(current(container)).toEqual(["B"]);
  });

  it("keeps what the reader opened when the page turns and the outline arrives as a new array", () => {
    // PreviewPane filters the outline afresh on every render (Codex, PR #222).
    const { container, rerender } = render(<OutlineSidebar outline={[...book]} active={activeHeadingIndex(book, 1)} tabs={null} onSelect={() => {}} />);
    fireEvent.click(container.querySelector('[data-index="5"] .outline-fold')!);
    expect(titles(container)).toContain("3.1 Tables");
    rerender(<OutlineSidebar outline={[...book]} active={activeHeadingIndex(book, 2)} tabs={null} onSelect={() => {}} />);
    expect(titles(container)).toContain("3.1 Tables");
    // A different document's headings start from the default again.
    rerender(<OutlineSidebar outline={book.slice(0, 6)} active={activeHeadingIndex(book.slice(0, 6), 2)} tabs={null} onSelect={() => {}} />);
    expect(titles(container)).not.toContain("3.1 Tables");
  });
});

describe("the outline tree for a keyboard and a screen reader (v47 review)", () => {
  const book: DocHeading[] = [
    { title: "1 Intro", page: 1, level: 1 },
    { title: "1.1 Scope", page: 2, level: 2 },
    { title: "1.2 Terms", page: 3, level: 2 },
    { title: "2 Method", page: 10, level: 1 },
    { title: "3 Results", page: 20, level: 1 },
  ];
  const stops = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>(".outline-item")].filter((el) => el.tabIndex === 0).map((el) => el.dataset.index);

  it("is one Tab stop, on the reader's section, that follows the arrow keys", () => {
    const { container } = render(<OutlineSidebar outline={book} active={activeHeadingIndex(book, 10)} tabs={null} onSelect={() => {}} />);
    expect(stops(container)).toEqual(["3"]);
    const method = container.querySelector<HTMLButtonElement>('[data-index="3"]')!;
    method.focus();
    fireEvent.keyDown(method, { key: "ArrowDown" });
    expect(document.activeElement).toBe(container.querySelector('[data-index="4"]'));
    expect(stops(container)).toEqual(["4"]);
  });

  it("says where each entry sits among its siblings", () => {
    const { container } = render(<OutlineSidebar outline={book} active={activeHeadingIndex(book, 2)} tabs={null} onSelect={() => {}} />);
    const at = (i: number) => {
      const el = container.querySelector(`[data-index="${i}"]`)!;
      return [el.getAttribute("aria-posinset"), el.getAttribute("aria-setsize")];
    };
    expect(at(0)).toEqual(["1", "3"]);
    expect(at(1)).toEqual(["1", "2"]);
    expect(at(2)).toEqual(["2", "2"]);
    expect(at(4)).toEqual(["3", "3"]);
  });

  it("gives the rows a virtualised list draws their place in the whole list", () => {
    const long: DocHeading[] = Array.from({ length: 200 }, (_, i) => ({ title: `Chapter ${i + 1}`, page: i + 1, level: 1 }));
    const { container } = render(<OutlineSidebar outline={long} active={activeHeadingIndex(long, 1)} tabs={null} onSelect={() => {}} />);
    const drawn = [...container.querySelectorAll<HTMLElement>(".outline-item")];
    expect(drawn.length).toBeLessThan(200);
    expect(drawn[0]!.getAttribute("aria-posinset")).toBe("1");
    expect(drawn.every((el) => el.getAttribute("aria-setsize") === "200")).toBe(true);
    expect(stops(container)).toHaveLength(1);
  });
});

describe("Contents with no headings (47.0)", () => {
  it("shows only the tables and definitions when the document has no outline", () => {
    const { container, getByText } = render(
      <OutlineSidebar outline={[]} active={-1} tabs={null} footer={<div>catalog</div>} onSelect={() => {}} />,
    );
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.querySelector(".outline-sidebar-catalog-only")).not.toBeNull();
    expect(getByText("catalog")).toBeTruthy();
  });
});
