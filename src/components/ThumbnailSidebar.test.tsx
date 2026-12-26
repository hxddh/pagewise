// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../lib/pdf", () => ({ renderThumbnail: async () => {} }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k} ${Object.values(v).join()}` : k) }) }));

import { ThumbnailSidebar } from "./ThumbnailSidebar";

afterEach(cleanup);

const rowOf = (width: number, height: number) => {
  render(<ThumbnailSidebar path="/a.pdf" totalPages={40} currentPage={1} pageSizes={[{ page: 1, size: { width, height } }]} onPageSelect={() => {}} />);
  const button = screen.getByLabelText("preview.pageTitle 2");
  const spacer = button.closest(".thumb-list")!.lastElementChild as HTMLElement;
  const shown = button.closest(".thumb-list")!.querySelectorAll(".thumb-item").length;
  return { height: button.style.height, below: Number.parseFloat(spacer.style.height) / (40 - shown) };
};

it("gives a slide a slide's row and a portrait page its own (54.0)", () => {
  // What stands in for the rows not drawn is measured by the same height.
  expect(rowOf(960, 540)).toEqual({ height: "132px", below: 140 });
  cleanup();
  expect(rowOf(612, 792)).toEqual({ height: "256px", below: 264 });
});
