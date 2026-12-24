// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { checkKey, clearCitationChecks, results } from "../lib/citation-check-store";
import { forgetReadings, noteReadings, readingKey } from "../lib/second-reading-store";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { CitationChip, CitationContext } from "./CitationChip";

afterEach(() => {
  cleanup();
  forgetReadings();
  clearCitationChecks();
});

it("is redrawn when the second reading changes what is said of its only citation (50.0)", async () => {
  const passage = "The Supplier shall deliver within thirty days of the order.";
  const link = { pages: [1], quote: "shall deliver within thirty days", claim: "The buyer delivers the goods itself" };
  results.set(checkKey("/a.pdf", link), { status: "located", page: 1, rects: [], passage });
  const { container } = render(
    <CitationContext.Provider value={{ path: "/a.pdf", totalPages: 3, onReveal: () => {} }}>
      <CitationChip link={link} />
    </CitationContext.Provider>,
  );
  const chip = () => container.querySelector("button.cite")!.className;
  await act(async () => {});
  expect(chip()).toContain("cite-located");
  await act(async () => noteReadings({ [readingKey(link.claim, passage)]: true }));
  expect(chip()).toContain("cite-mismatch");
});
