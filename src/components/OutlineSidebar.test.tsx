// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OutlineSidebar } from "./OutlineSidebar";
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
    <OutlineSidebar outline={outline(levels)} currentPage={1} tabs={null} onPageSelect={() => {}} />,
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
    render(<OutlineSidebar outline={book} currentPage={page} tabs={null} onPageSelect={() => {}} />);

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
    rerender(<OutlineSidebar outline={book} currentPage={21} tabs={null} onPageSelect={() => {}} />);
    expect(titles(container)).toEqual(["1 Intro", "2 Method", "3 Results", "3.1 Tables"]);
  });

  it("opens and closes an entry by its fold and by → / ←, without turning the page", () => {
    const onPageSelect = vi.fn();
    const { container } = render(<OutlineSidebar outline={book} currentPage={1} tabs={null} onPageSelect={onPageSelect} />);
    fireEvent.click(container.querySelector('[data-index="5"] .outline-fold')!);
    expect(titles(container)).toContain("3.1 Tables");
    expect(onPageSelect).not.toHaveBeenCalled();
    const intro = container.querySelector<HTMLButtonElement>('[data-index="0"]')!;
    fireEvent.keyDown(intro, { key: "ArrowLeft" });
    expect(titles(container)).not.toContain("1.1 Scope");
    fireEvent.keyDown(intro, { key: "ArrowRight" });
    expect(titles(container)).toContain("1.1 Scope");
  });

  it("keeps what the reader opened when the page turns and the outline arrives as a new array", () => {
    // PreviewPane filters the outline afresh on every render (Codex, PR #222).
    const { container, rerender } = render(<OutlineSidebar outline={[...book]} currentPage={1} tabs={null} onPageSelect={() => {}} />);
    fireEvent.click(container.querySelector('[data-index="5"] .outline-fold')!);
    expect(titles(container)).toContain("3.1 Tables");
    rerender(<OutlineSidebar outline={[...book]} currentPage={2} tabs={null} onPageSelect={() => {}} />);
    expect(titles(container)).toContain("3.1 Tables");
    // A different document's headings start from the default again.
    rerender(<OutlineSidebar outline={book.slice(0, 6)} currentPage={2} tabs={null} onPageSelect={() => {}} />);
    expect(titles(container)).not.toContain("3.1 Tables");
  });
});

describe("Contents with no headings (47.0)", () => {
  it("shows only the tables and definitions when the document has no outline", () => {
    const { container, getByText } = render(
      <OutlineSidebar outline={[]} currentPage={1} tabs={null} footer={<div>catalog</div>} onPageSelect={() => {}} />,
    );
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.querySelector(".outline-sidebar-catalog-only")).not.toBeNull();
    expect(getByText("catalog")).toBeTruthy();
  });
});
