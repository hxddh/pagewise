// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => false }));

const { __resetModelStoreForTests } = await import("./store");
const { useModelConfig } = await import("./use-model-config");

afterEach(cleanup);

function Probe() {
  const { loaded, config } = useModelConfig();
  return <p>{`${loaded ? "loaded" : "loading"}:${config.connections.length}`}</p>;
}

describe("useModelConfig", () => {
  it("reports the file as read even when there was none (the config object does not change)", async () => {
    // No models.json: the first read publishes the same EMPTY_CONFIG the store
    // started with. The setup screen waits on `loaded`, so it must still move.
    __resetModelStoreForTests();
    render(<Probe />);
    await waitFor(() => expect(screen.getByText("loaded:0")).toBeTruthy());
  });
});
