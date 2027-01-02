/** Which engine shows the app: WebView2 is Chromium, WKWebView and WebKitGTK are WebKit. */

const agent = () => (typeof navigator === "undefined" ? "" : navigator.userAgent);

/** macOS and Linux. Chromium names WebKit too, and itself. */
export const isWebKit = () => /AppleWebKit/.test(agent()) && !/Chrom/.test(agent());

export const isWebKitGtk = () => isWebKit() && /Linux/.test(agent());

/**
 * How a page's canvas is made. In WebKit a canvas drawn by the graphics card is a layer of its own, and what
 * lies over it does not blend with it (61.0): a highlight covered its words instead of letting them through,
 * and on Linux the page was scaled to the screen without smoothing, which lost thin strokes.
 */
export function pageContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext("2d", isWebKit() ? { alpha: false, willReadFrequently: true } : { alpha: false });
}
