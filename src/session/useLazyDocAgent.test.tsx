// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

let setBusy: (busy: boolean) => void = () => {};
vi.mock("../hooks/useDocAgent", () => ({
  /** Nothing but `busy` changes: what a run stopped before its first word looks like. */
  useDocAgent: (chatId: string) => {
    const [busy, set] = useState(true);
    setBusy = set;
    const [list] = useState([]);
    return useMemo(
      () => ({
        messages: { list, set: () => {}, clear: () => {} },
        run: { status: "ready", progress: null, busy, isBusy: () => busy, stop: () => {}, reset: () => {} },
        history: { settling: false, chatId },
      }),
      [busy, chatId, list],
    );
  },
}));

import { useLazyDocAgent } from "./useLazyDocAgent";

afterEach(cleanup);

describe("a run stopped before its first word", () => {
  it("is over for the panel as well", async () => {
    const seen: boolean[] = [];
    function Panel() {
      const { agent, agentHost } = useLazyDocAgent("c1", true);
      seen.push(agent.run.busy);
      return <>{agentHost}</>;
    }
    render(<Panel />);
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => setBusy(false));
    await waitFor(() => expect(seen.at(-1)).toBe(false));
  });
});
