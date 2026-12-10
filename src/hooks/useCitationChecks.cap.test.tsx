// @vitest-environment jsdom
// Codex review on #226: the per-signature snapshot cache was cleared at 500
// entries, which handed live subscribers new arrays for unchanged checks; a
// transcript with more than 500 distinct citation lists could render-loop.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ listeners: new Set<() => void>() }));

vi.mock("../lib/citation-check-store", () => ({
  cachedCitationCheck: () => null,
  subscribeChecks: (listener: () => void) => {
    store.listeners.add(listener);
    return () => store.listeners.delete(listener);
  },
}));

import { __resetCitationCheckSubscriptionsForTests, useCitationChecks } from "./useCitationChecks";

afterEach(() => {
  cleanup();
  __resetCitationCheckSubscriptionsForTests();
  store.listeners.clear();
});

const LISTS = 620;
const seen: unknown[][] = Array.from({ length: LISTS }, () => []);

function Reader({ i, tick }: { i: number; tick: number }) {
  void tick;
  // A fresh (re-parsed) array each render, as an answer re-rendering gives.
  const checks = useCitationChecks("/doc.pdf", [{ pages: [i + 1], quote: `q${i}` }]);
  seen[i]!.push(checks);
  return null;
}

function Transcript({ tick }: { tick: number }) {
  return (
    <>
      {Array.from({ length: LISTS }, (_, i) => (
        <Reader key={i} i={i} tick={tick} />
      ))}
    </>
  );
}

describe("useCitationChecks past the cache cap", () => {
  it("keeps each mounted list's snapshot identity across re-renders", () => {
    const view = render(<Transcript tick={0} />);
    for (const s of seen) s.length = 0;
    act(() => view.rerender(<Transcript tick={1} />));
    act(() => view.rerender(<Transcript tick={2} />));
    for (const s of seen) {
      expect(s.length).toBeGreaterThan(0);
      expect(new Set(s).size).toBe(1);
    }
  });
});
