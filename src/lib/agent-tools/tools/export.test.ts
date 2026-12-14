import { afterEach, describe, expect, it, vi } from "vitest";
import { createExportTool } from "./export";
import { registerExporter } from "../../export-bridge";
import { newReadBudget } from "../reading";

type Exec = (input: { what: "report" | "annotated_pdf"; includeText?: boolean }, options: object) => Promise<{
  outcome: string;
  note: string;
}>;

function setup() {
  const budget = newReadBudget();
  const run = createExportTool(budget).execute as unknown as Exec;
  return { budget, run: (input: Parameters<Exec>[0]) => run(input, { toolCallId: "t", messages: [] }) };
}

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
});

describe("the export tool (46.0)", () => {
  it("writes nothing itself: it runs the reader's export, save dialog and all, and reports how it went", async () => {
    const exporter = vi.fn(async () => "cancelled" as const);
    off = registerExporter(exporter);
    const { run } = setup();
    const r = await run({ what: "report", includeText: true });
    expect(exporter).toHaveBeenCalledWith("report", { includeText: true });
    expect(r.outcome).toBe("cancelled");
    expect(r.note).toMatch(/nothing was written/);
  });

  it("puts at most one save dialog in front of the reader a run", async () => {
    const exporter = vi.fn(async () => "saved" as const);
    off = registerExporter(exporter);
    const { run, budget } = setup();
    expect((await run({ what: "annotated_pdf" })).outcome).toBe("saved");
    expect((await run({ what: "report" })).outcome).toBe("refused");
    expect(exporter).toHaveBeenCalledTimes(1);
    budget.gen += 1;
    expect((await run({ what: "report" })).outcome).toBe("saved");
  });

  it("says so when the app has no exporter, or the export throws", async () => {
    const { run } = setup();
    expect((await run({ what: "report" })).outcome).toBe("unavailable");
    off = registerExporter(async () => {
      throw new Error("disk full");
    });
    const second = setup();
    expect((await second.run({ what: "report" })).outcome).toBe("failed");
  });
});
