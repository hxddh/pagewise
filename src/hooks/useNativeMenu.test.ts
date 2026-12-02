import { describe, expect, it, vi } from "vitest";
import { runMenuCommand } from "./useNativeMenu";
import { registerPreviewActions } from "../lib/preview-actions";
import rust from "../../src-tauri/src/app_menu.rs?raw";
import commandsSource from "./useAppCommands.ts?raw";

const menuIds = [...rust.matchAll(/\("([a-z-]+)", "[^"]+", (?:Some|None)/g)].map((m) => m[1]!);
menuIds.push(...[...rust.matchAll(/MenuItem::with_id\(app, "([a-z-]+)"/g)].map((m) => m[1]!));
const commandIds = [...commandsSource.matchAll(/^\s+id: "([^"]+)"/gm)].map((m) => m[1]!);

describe("the native menu (v34)", () => {
  it("names only commands the front end answers", () => {
    expect(menuIds.length).toBeGreaterThan(10);
    const viewer = vi.fn();
    registerPreviewActions({
      prevPage: viewer, nextPage: viewer, goToPage: viewer,
      zoomIn: viewer, zoomOut: viewer, fitWidth: viewer, toggleThumbs: viewer, back: viewer, forward: viewer,
    });
    const run = vi.fn();
    const commands = commandIds.map((id) => ({ id, label: id, section: "app" as const, run }));
    const unanswered = menuIds.filter(
      (id) => !runMenuCommand(id, { commands, openPalette: () => {}, openLibrary: () => {} }),
    );
    registerPreviewActions(null);
    expect(unanswered).toEqual([]);
  });

  it("does nothing for a command the palette shows disabled", () => {
    const run = vi.fn();
    const ran = runMenuCommand("export", {
      commands: [{ id: "export", label: "x", section: "export", disabled: true, run }],
      openPalette: () => {},
      openLibrary: () => {},
    });
    expect(ran).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
