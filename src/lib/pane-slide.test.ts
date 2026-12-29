// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { observeSettled, panesSliding, slidePane } from "./pane-slide";

interface Fake { el: HTMLElement; frames: Array<{ width: string }>; timing: { duration: number }; onfinish?: () => void; cancel: () => void }
let running: Fake[] = [];
/** The width each pane is drawn at in the middle of its slide. */
const midway = new Map<HTMLElement, number>();
let reduced = false;

function pane(width: number): HTMLElement {
  const el = document.createElement("div");
  document.body.append(el);
  el.getBoundingClientRect = () => ({ width: running.some((r) => r.el === el) ? midway.get(el)! : el.hasAttribute("data-closed") ? 0 : width }) as DOMRect;
  Object.defineProperty(el, "clientWidth", { get: () => el.getBoundingClientRect().width });
  return el;
}

beforeEach(() => {
  running = [];
  reduced = false;
  document.documentElement.style.setProperty("--transition", "180ms cubic-bezier(0.22, 1, 0.36, 1)");
  window.matchMedia = (() => ({ matches: reduced })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.animate = function (this: HTMLElement, frames: never, timing: never) {
    const fake: Fake = { el: this, frames, timing, cancel: () => (running = running.filter((r) => r !== fake)) };
    running.push(fake);
    return fake as unknown as Animation;
  } as never;
});
afterEach(() => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  document.body.replaceChildren();
});

it("tells the page the width it will have once, as the slide begins, and once when it is over", () => {
  const panel = pane(420);
  const seen: string[] = [];
  const stop = observeSettled(document.body, () => seen.push(`${panel.getBoundingClientRect().width} ${panesSliding()}`));
  const done = vi.fn();
  slidePane(panel, done);
  expect(seen).toEqual(["420 true"]);
  expect(panel.style.getPropertyValue("--pane-width")).toBe("420px"); // nothing in it wraps on the way
  expect(running.map((r) => [r.frames[0]!.width, r.frames[1]!.width, r.timing.duration])).toEqual([["0px", "420px", 180]]);
  running[0]!.onfinish!();
  expect(seen).toEqual(["420 true", "420 false"]);
  expect(done).toHaveBeenCalledOnce();
  expect(panel.style.getPropertyValue("--pane-width")).toBe("");
  stop();
});

it("goes on from where it is when it is caught on its way, and the pane beside it with it", () => {
  const panel = pane(420);
  const sidebar = pane(200);
  slidePane(panel, () => {});
  midway.set(panel, 300);
  slidePane(sidebar, () => {});
  midway.set(panel, 350).set(sidebar, 90);
  panel.toggleAttribute("data-closed", true);
  slidePane(panel, () => {});
  expect(running.map((r) => [r.frames[0]!.width, r.frames[1]!.width])).toEqual([["350px", "0px"], ["90px", "200px"]]);
  expect(panel.style.getPropertyValue("--pane-width")).toBe("420px");
  running[0]!.onfinish!();
  expect(panesSliding()).toBe(false);
});

it("does not move for a reader who asked for less motion", () => {
  reduced = true;
  const done = vi.fn();
  slidePane(pane(420), done);
  expect(running).toEqual([]);
  expect(done).toHaveBeenCalledOnce();
});
