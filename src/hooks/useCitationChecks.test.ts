import { afterEach, describe, expect, it, vi } from "vitest";

// A stand-in for the check store: results by key, and one "something landed"
// broadcast, which is all `citation-check-store.ts` offers its subscribers.
const store = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  listeners: new Set<() => void>(),
}));

vi.mock("../lib/citation-check-store", () => ({
  cachedCitationCheck: (path: string, c: { pages: number[]; quote: string }) =>
    store.results.get(`${path}|${c.pages.join(",")}|${c.quote}`) ?? null,
  subscribeChecks: (listener: () => void) => {
    store.listeners.add(listener);
    return () => store.listeners.delete(listener);
  },
}));

import {
  __resetCitationCheckSubscriptionsForTests,
  subscribeCitationChecks,
} from "./useCitationChecks";

const a = { pages: [1], quote: "alpha" };
const b = { pages: [2], quote: "beta" };

function land(path: string, c: { pages: number[]; quote: string }, check: unknown) {
  store.results.set(`${path}|${c.pages.join(",")}|${c.quote}`, check);
  for (const listener of [...store.listeners]) listener();
}

afterEach(() => {
  __resetCitationCheckSubscriptionsForTests();
  store.results.clear();
  store.listeners.clear();
});

describe("subscribeCitationChecks", () => {
  it("tells only the subscribers whose citation's check changed", () => {
    const onA = vi.fn();
    const onB = vi.fn();
    subscribeCitationChecks("/doc.pdf", [a], onA);
    subscribeCitationChecks("/doc.pdf", [b], onB);

    land("/doc.pdf", a, { status: "located" });
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();

    // The broadcast fires again for an unrelated check: no one re-renders.
    land("/other.pdf", a, { status: "located" });
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();
  });

  it("tells a subscriber to several citations once per broadcast", () => {
    const listener = vi.fn();
    subscribeCitationChecks("/doc.pdf", [a, b], listener);
    store.results.set("/doc.pdf|1|alpha", { status: "located" });
    store.results.set("/doc.pdf|2|beta", { status: "notFound" });
    for (const l of [...store.listeners]) l();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("holds one store listener while anything is subscribed, and none after", () => {
    const offA = subscribeCitationChecks("/doc.pdf", [a], () => {});
    const offB = subscribeCitationChecks("/doc.pdf", [b], () => {});
    expect(store.listeners.size).toBe(1);
    offA();
    expect(store.listeners.size).toBe(1);
    offB();
    expect(store.listeners.size).toBe(0);
  });
});
