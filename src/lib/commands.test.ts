// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { getShortcutRows } from "./commands";
import { modKey } from "./shortcut-display";

it("writes Shift as each platform does (56.0)", () => {
  const cite = () => getShortcutRows((k) => k, modKey()).find((r) => r.description === "commands.copyCitation")!.keys;
  expect(cite()).toBe("Ctrl+Shift+C");
  const mac = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  expect(cite()).toBe("⌘⇧C");
  mac.mockRestore();
});
