// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { installContextMenuPolicy } from "./native-context-menu";

let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  document.body.innerHTML = "";
  document.getSelection()?.removeAllRanges();
});

function rightClick(el: Element): boolean {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

describe("the webview's right-click menu (45.0)", () => {
  it("is suppressed on chrome, kept in text fields and over a selection", () => {
    document.body.innerHTML =
      '<button id="b">Open</button><textarea id="t"></textarea><p id="p">An answer to copy</p><p id="q">Other</p>';
    uninstall = installContextMenuPolicy();
    expect(rightClick(document.getElementById("b")!)).toBe(true);
    expect(rightClick(document.getElementById("t")!)).toBe(false);

    const p = document.getElementById("p")!;
    const range = document.createRange();
    range.selectNodeContents(p);
    document.getSelection()!.addRange(range);
    expect(rightClick(p)).toBe(false);
    // Text is selected, but the click is elsewhere: no browser menu there.
    expect(rightClick(document.getElementById("q")!)).toBe(true);
  });
});
