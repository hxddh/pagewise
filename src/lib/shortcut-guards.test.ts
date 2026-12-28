// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { passesAskBox } from "./shortcut-guards";

afterEach(() => document.body.replaceChildren());

function box(parent: string, tag = "textarea") {
  const form = document.body.appendChild(document.createElement("form"));
  form.className = parent;
  return form.appendChild(document.createElement(tag));
}
const passes = (el: Element, key: string, init: KeyboardEventInit = {}) => {
  let said = false;
  el.addEventListener("keydown", (e) => (said = passesAskBox(e as KeyboardEvent)), { once: true });
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  return said;
};

describe("keys that pass through the question's box (56.0)", () => {
  it("are the app's own, over the page and in the panel", () => {
    for (const el of [box("margin-ask-bar"), box("composer")]) {
      for (const key of ["=", "+", "-", "0", "9", "b", "[", "]"]) expect(passes(el, key, { ctrlKey: true }), key).toBe(true);
      for (const key of ["PageUp", "PageDown"]) expect(passes(el, key), key).toBe(true);
    }
  });

  it("are none that edit its text or move in it", () => {
    const el = box("composer");
    for (const key of ["z", "y", "a", "Home", "End", "ArrowLeft", "Backspace"]) expect(passes(el, key, { ctrlKey: true }), key).toBe(false);
    for (const key of ["-", "0", "b", "Home", "End", "ArrowDown", " ", "Enter"]) expect(passes(el, key), key).toBe(false);
    expect(passes(el, "PageDown", { shiftKey: true })).toBe(false);
    // AltGr types a bracket; an input method reads page keys through its candidates.
    expect(passes(el, "]", { ctrlKey: true, altKey: true })).toBe(false);
    expect(passes(el, "PageDown", { isComposing: true })).toBe(false);
    Object.defineProperty(el, "scrollHeight", { value: 400 });
    Object.defineProperty(el, "clientHeight", { value: 200 });
    expect(passes(el, "PageDown")).toBe(false);
  });

  it("are Command's on a Mac, where Ctrl+B moves the caret", () => {
    const mac = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const el = box("composer");
    expect(passes(el, "b", { metaKey: true })).toBe(true);
    expect(passes(el, "b", { ctrlKey: true })).toBe(false);
    mac.mockRestore();
  });

  it("leave every other field alone", () => {
    expect(passes(box("message-edit-form"), "=", { ctrlKey: true })).toBe(false);
    expect(passes(box("composer", "input"), "=", { ctrlKey: true })).toBe(false);
  });
});
