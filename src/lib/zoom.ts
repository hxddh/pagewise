/**
 * How a page is sized (39.0): fit the width (capped at a book-like measure,
 * which is what "Comfortable" used to be), fit the whole page, two pages side
 * by side (48.0), or a fixed share.
 */
export type ZoomMode = "fit-width" | "fit-page" | "two-page" | number;

export const ZOOM_PRESETS: { labelKey: string; value: ZoomMode }[] = [
  { labelKey: "preview.fitWidth", value: "fit-width" },
  { labelKey: "preview.fitPage", value: "fit-page" },
  { labelKey: "preview.twoPage", value: "two-page" },
  { labelKey: "preview.zoom100", value: 1 },
  { labelKey: "preview.zoom125", value: 1.25 },
  { labelKey: "preview.zoom150", value: 1.5 },
  { labelKey: "preview.zoom200", value: 2 },
];

export const NUMERIC_ZOOM_STEPS: readonly number[] = [
  0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3,
];

const STEP_EPSILON = 0.015;

export function stepZoom(current: ZoomMode, direction: 1 | -1, resolvedScale?: number): ZoomMode {
  const base =
    typeof current === "number"
      ? current
      : resolvedScale !== undefined && Number.isFinite(resolvedScale) && resolvedScale > 0
        ? resolvedScale
        : 1;

  if (direction === 1) {
    for (const step of NUMERIC_ZOOM_STEPS) {
      if (step > base + STEP_EPSILON) return step;
    }
    return NUMERIC_ZOOM_STEPS[NUMERIC_ZOOM_STEPS.length - 1]!;
  }

  for (let i = NUMERIC_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    const step = NUMERIC_ZOOM_STEPS[i]!;
    if (step < base - STEP_EPSILON) return step;
  }
  return NUMERIC_ZOOM_STEPS[0]!;
}

/** From this much in one event it is a mouse wheel's notch; a trackpad pinch comes in many small ones. */
const NOTCH_FROM = 40;

/**
 * What one wheel event with Ctrl or ⌘ makes of the zoom (60.0). A pinch follows the fingers. A notch comes as
 * 100 or 120 pixels at once, which that same rule made 57%: it is a step of 12%, and two in one event are two.
 */
export function wheelZoomFactor({ deltaY, deltaMode }: Pick<WheelEvent, "deltaY" | "deltaMode">): number {
  // In lines a notch is three; in pages, one.
  const px = deltaMode === 1 ? (deltaY * 100) / 3 : deltaMode === 2 ? deltaY * 100 : deltaY;
  if (Math.abs(px) < NOTCH_FROM) return Math.exp(-px * 0.0045);
  return 1.12 ** (-Math.sign(px) * Math.max(1, Math.round(Math.abs(px) / 100)));
}

/**
 * The header's zoom readout (39.0): always a percentage — the scale the page is
 * drawn at, whichever mode chose it — so a reader can tell 100% from a fit.
 */
export function formatZoomLabel(zoom: ZoomMode, resolvedScale?: number): string {
  const scale = typeof zoom === "number" ? zoom : resolvedScale;
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return "100%";
  return `${Math.round(scale * 100)}%`;
}

/**
 * A stored zoom read back: a fit mode, a number clamped into range, or null for
 * anything else. "comfortable" was folded into fit-width in 39.0 and reads as it.
 */
export function parseStoredZoom(raw: unknown, min: number, max: number): ZoomMode | null {
  if (raw === "fit-width" || raw === "comfortable") return "fit-width";
  if (raw === "fit-page" || raw === "two-page") return raw;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? parseFloat(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export function isSameZoom(a: ZoomMode, b: ZoomMode): boolean {
  return a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 0.001);
}
