// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
