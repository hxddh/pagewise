// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useDraftSeed } from "./useDraftSeed";

function useHarness() {
  const [draft, setDraft] = useState("");
  return { draft, setDraft, seed: useDraftSeed(draft, setDraft) };
}

describe("useDraftSeed (D6)", () => {
  it("replaces its unsent quote", () => {
    const { result } = renderHook(useHarness);
    act(() => result.current.seed('"alpha"'));
    act(() => result.current.seed('"beta"'));
    expect(result.current.draft).toBe('"beta" ');
  });

  it("forgets a quote once the draft is sent, and leaves the reader's own sentence alone", () => {
    const { result } = renderHook(useHarness);
    act(() => result.current.seed('"alpha"'));
    act(() => result.current.setDraft("")); // sent
    act(() => result.current.setDraft('why does "alpha" differ'));
    act(() => result.current.seed('"beta"'));
    expect(result.current.draft).toBe('why does "alpha" differ "beta" ');
  });
});
