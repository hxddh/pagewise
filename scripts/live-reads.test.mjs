import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The compiler keeps a call's result until a value it can see changes, so what
 * is drawn may not depend on a function that reads a ref. A run stopped before
 * its first word left the panel "thinking" for good that way (49.0). The other
 * tests run uncompiled, where the stale read cannot happen; this one reads the
 * source.
 */
describe("state read while drawing", () => {
  it("takes the run's `busy`, never a call to `isBusy()`", () => {
    for (const file of ["src/App.tsx", "src/components/Workspace.tsx", "src/pages/ChatPanel.tsx", "src/session/useLazyDocAgent.tsx"]) {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), file).not.toMatch(/const \w+ = agent\.run\.isBusy\(\)/);
    }
  });
});
