// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { followAnswer } from "./follow-answer";

/** A list 400 px high: an earlier turn of 1,000 px, a question, and an answer as long as it is so far. */
function list(answerHeight: number, scrollTop: number, questionHeight = 60) {
  const el = document.createElement("div");
  el.innerHTML = `<div data-message-id="a0"></div><div data-message-id="q"></div><div data-message-id="a"></div>`;
  const [, q, a] = [...el.children] as HTMLElement[];
  const box = (e: object, values: Record<string, number>) => {
    for (const [k, v] of Object.entries(values)) Object.defineProperty(e, k, { value: v, configurable: true });
  };
  box(q!, { offsetTop: 1000 });
  box(a!, { offsetTop: 1000 + questionHeight });
  box(el, { clientHeight: 400, scrollHeight: 1000 + questionHeight + answerHeight });
  let top = scrollTop;
  const end = 600 + questionHeight + answerHeight;
  Object.defineProperty(el, "scrollTop", { get: () => top, set: (v: number) => (top = Math.min(v, end)) });
  return el;
}

describe("following an answer as it is written (56.0)", () => {
  it("goes with it while its question is on screen", () => {
    const el = list(200, 600);
    expect(followAnswer(el, "q")).toBe(true);
    expect(el.scrollTop).toBe(860);
  });

  it("stops where the question reaches the top, so its beginning stays", () => {
    const el = list(2000, 860);
    expect(followAnswer(el, "q")).toBe(false);
    expect(el.scrollTop).toBe(978);
  });

  it("goes to the end again for a reader who went there", () => {
    const el = list(2000, 1500);
    expect(followAnswer(el, "q")).toBe(true);
    expect(el.scrollTop).toBe(2660);
  });

  it("takes a question longer than the view up until its answer begins", () => {
    const el = list(2000, 700, 700);
    expect(followAnswer(el, "q")).toBe(false);
    expect(el.scrollTop).toBe(1700 - 160);
  });

  it("opens a conversation at its end", () => {
    const el = list(2000, 0);
    expect(followAnswer(el, null)).toBe(true);
    expect(el.scrollTop).toBe(2660);
  });
});
