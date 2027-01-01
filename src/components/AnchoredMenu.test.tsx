// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { AnchoredMenu } from "./AnchoredMenu";

afterEach(cleanup);

/** An answer's sources in its More menu (46.0): a tool log disclosure, then page chips. */
function renderMenu(open: boolean) {
  const anchor = createRef<HTMLButtonElement>();
  render(
    <>
      <button ref={anchor}>More</button>
      <AnchoredMenu open onClose={() => {}} anchorRef={anchor}>
        <details open={open}>
          <summary>3 steps</summary>
          <button>inside the log</button>
        </details>
        <button>page 4</button>
        <button>Export</button>
      </AnchoredMenu>
    </>,
  );
}

const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

describe("the menu's arrow keys", () => {
  it("stop on a disclosure's summary and skip what a closed one holds", () => {
    renderMenu(false);
    screen.getByText("3 steps").focus();
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("page 4");
    press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("3 steps");
  });

  it("reach what an open disclosure holds", () => {
    renderMenu(true);
    screen.getByText("3 steps").focus();
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("inside the log");
  });
});

describe("a card that keeps clear of what it is about (56.0)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens on the side of it that is free, once it is drawn", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(340);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
    const anchor = createRef<HTMLButtonElement>();
    // The window is jsdom's, 1024 by 768. The words are placed a frame after the card opens.
    let asked = 0;
    const keepClear = () => ((asked += 1) < 3 ? [] : [new DOMRect(500, 20, 400, 740)]);
    render(
      <>
        <button ref={anchor}>dot</button>
        <AnchoredMenu open onClose={() => {}} anchorRef={anchor} role="dialog" keepClear={keepClear}>
          <button>note</button>
        </AnchoredMenu>
      </>,
    );
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue(new DOMRect(960, 300, 6, 6));
    await waitFor(() => expect(screen.getByRole("dialog").dataset.side).toBe("left"));
  });
});

describe("a bar over the words it is about (60.0)", () => {
  it("is walked with left and right, and keeps its clicks from the page under it", () => {
    const anchor = createRef<HTMLButtonElement>();
    const page = vi.fn();
    render(
      <div onClick={page}>
        <button ref={anchor}>dot</button>
        <AnchoredMenu open onClose={() => {}} anchorRef={anchor} role="dialog" over keepClear={() => []}>
          <button>one</button>
          <button>two</button>
        </AnchoredMenu>
      </div>,
    );
    screen.getByText("one").focus();
    press("ArrowRight");
    expect(document.activeElement?.textContent).toBe("two");
    press("ArrowLeft");
    expect(document.activeElement?.textContent).toBe("one");
    fireEvent.click(screen.getByText("one"));
    expect(page).not.toHaveBeenCalled();
  });
});
