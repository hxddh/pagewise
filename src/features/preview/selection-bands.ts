import { wordRects } from "./useAskSelection";

/**
 * The words selected on the pages, drawn as one even band a line (59.0).
 *
 * An engine paints a selection run by run, each as tall as its own font box: a line of a contract came
 * out as a row of steps, darker where two boxes overlap. Its own paint is transparent on a page
 * (03-preview-pane.css) and these boxes, the ones a mark made of the selection would have, stand in its
 * place. They are parts of the page's box, so they turn, zoom and scroll with it. Nothing is put among
 * the words: what is selected, and what is copied, is the engine's as before.
 */
export function drawSelectionBands(container: HTMLElement | null): void {
  const s = window.getSelection();
  const range = s && !s.isCollapsed && s.rangeCount > 0 ? s.getRangeAt(0) : null;
  for (const clip of container?.querySelectorAll<HTMLElement>(".pdf-page-clip") ?? []) {
    const words = clip.querySelector(".pdf-text-layer");
    let bands = clip.querySelector<HTMLElement>(".pdf-selection");
    const rects = range && words && range.intersectsNode(words) ? wordRects(range, words) : [];
    if (rects.length === 0) {
      bands?.remove();
      continue;
    }
    if (!bands) {
      bands = document.createElement("div");
      bands.className = "pdf-selection";
      clip.append(bands);
    }
    const page = clip.getBoundingClientRect();
    bands.replaceChildren(
      ...rects.map((r) => {
        const band = document.createElement("div");
        band.style.left = `${((r.left - page.left) / page.width) * 100}%`;
        band.style.top = `${((r.top - page.top) / page.height) * 100}%`;
        band.style.width = `${(r.width / page.width) * 100}%`;
        band.style.height = `${(r.height / page.height) * 100}%`;
        return band;
      }),
    );
  }
}
