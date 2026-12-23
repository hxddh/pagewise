/**
 * Run once the window has shown its first frame (48.0). Warming the document
 * code waited for an idle moment before: a reader who opened a file as soon as
 * the welcome screen appeared — or by double-clicking it — then waited for
 * chunks nobody had asked for yet. A frame, then a task after it: what `run`
 * starts cannot delay that frame.
 */
export function afterFirstPaint(run: () => void): void {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    globalThis.setTimeout(run, 0);
    return;
  }
  // Not in a hidden window, which gets no frames: the timer stands in.
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    globalThis.clearTimeout(fallback);
    run();
  };
  const fallback = globalThis.setTimeout(once, 1500);
  globalThis.requestAnimationFrame(() => globalThis.setTimeout(once, 0));
}
