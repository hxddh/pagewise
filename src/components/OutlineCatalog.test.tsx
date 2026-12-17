// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k), locale: "en" }),
}));

const { OutlineCatalog } = await import("./OutlineCatalog");

afterEach(cleanup);

describe("OutlineCatalog (47.0)", () => {
  it("renders nothing for a document with no tables or definitions", () => {
    const { container } = render(<OutlineCatalog tables={[]} definitions={[]} onPageSelect={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("folds tables and definitions into two groups that jump to their page", () => {
    const onPageSelect = vi.fn();
    const { container, getByText } = render(
      <OutlineCatalog
        tables={[{ page: 7, title: "Revenue by segment", columns: ["Segment", "2025"] }, { page: 9, columns: [] }]}
        definitions={[{ term: "Affiliate", page: 2, snippet: '"Affiliate" means…' }]}
        pageLabels={["i", "ii", "1", "2", "3", "4", "5", "6", "7"]}
        onPageSelect={onPageSelect}
      />,
    );
    const groups = container.querySelectorAll("details");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.open).toBe(false);
    fireEvent.click(getByText("Revenue by segment"));
    expect(onPageSelect).toHaveBeenCalledWith(7);
    fireEvent.click(getByText("Affiliate"));
    expect(onPageSelect).toHaveBeenCalledWith(2);
    // The printed label, as Contents shows it.
    expect(getByText("Revenue by segment").closest("button")!.textContent).toContain("5");
  });
});
