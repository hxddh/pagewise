// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
vi.mock("../../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k), locale: "en" }),
}));

const { OverrideChip } = await import("./OverrideChip");

const box = { top: 100, left: "50%", height: 800, width: 240 };
const overrides = [
  { target: "section 4", page: 9 },
  { target: "section 4", page: 12 },
];

afterEach(cleanup);

describe("OverrideChip (47.0)", () => {
  it("is a § labelled with its words in the narrow margin, and jumps to the first override", () => {
    const onJump = vi.fn();
    const { getAllByRole } = render(<OverrideChip overrides={overrides} box={box} column={false} onJump={onJump} />);
    const chip = getAllByRole("button")[0]!;
    expect(chip.textContent).toBe("§");
    expect(chip.getAttribute("aria-label")).toMatch(/9, 12/);
    fireEvent.click(chip);
    expect(onJump).toHaveBeenCalledWith(9);
  });

  it("carries its words in the column", () => {
    const { container } = render(<OverrideChip overrides={overrides} box={box} column onJump={() => {}} />);
    expect(container.textContent).toMatch(/9, 12/);
  });
});

describe("OverrideChip, every listed page (47.0.1, review §3.1-9)", () => {
  const four = [...overrides, { target: "section 4", page: 31 }, { target: "section 4", page: 40 }];

  it("gives each page in the column its own button, named by what it says", () => {
    const onJump = vi.fn();
    const { getAllByRole, container } = render(<OverrideChip overrides={four} box={box} column onJump={onJump} />);
    const buttons = getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["9", "12", "31"]);
    expect(buttons[1]!.getAttribute("aria-label")).toBe('preview.overriddenByTitle {"target":"section 4","page":12}');
    // The fourth is in the tooltip, and an ellipsis says there is more.
    expect(container.textContent).toMatch(/31…/);
    expect(container.firstElementChild!.getAttribute("title")).toMatch(/"page":40/);
    fireEvent.click(buttons[2]!);
    expect(onJump).toHaveBeenCalledWith(31);
  });

  it("puts the narrow margin's other pages after the § as their own stops", () => {
    const onJump = vi.fn();
    const { getAllByRole } = render(<OverrideChip overrides={four} box={box} column={false} onJump={onJump} />);
    const buttons = getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["§", "12", "31"]);
    buttons.forEach((b) => expect(b.tabIndex).toBe(0));
    fireEvent.click(buttons[1]!);
    expect(onJump).toHaveBeenCalledWith(12);
  });

  it("is one § for a single override (counter-example)", () => {
    const { getAllByRole } = render(<OverrideChip overrides={[overrides[0]!]} box={box} column={false} onJump={() => {}} />);
    expect(getAllByRole("button").map((b) => b.textContent)).toEqual(["§"]);
  });
});
