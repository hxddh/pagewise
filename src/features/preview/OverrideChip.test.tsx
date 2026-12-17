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
    const { getByRole } = render(<OverrideChip overrides={overrides} box={box} column={false} onJump={onJump} />);
    const chip = getByRole("button");
    expect(chip.textContent).toBe("§");
    expect(chip.getAttribute("aria-label")).toMatch(/9, 12/);
    fireEvent.click(chip);
    expect(onJump).toHaveBeenCalledWith(9);
  });

  it("carries its words in the column", () => {
    const { getByRole } = render(<OverrideChip overrides={overrides} box={box} column onJump={() => {}} />);
    expect(getByRole("button").textContent).toMatch(/9, 12/);
  });
});
