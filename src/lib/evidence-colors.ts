/**
 * The colours an exported PDF's highlights are written in (42.0), and read back by (51.0):
 * a reader's green mark used to come back from its own export yellow.
 */
import type { MarkColor } from "./mark-store";

export type Rgb = [number, number, number];

/** The assistant's violet: its findings, and the marks it left with `show`. */
export const FINDING_RGB: Rgb = [0.62, 0.45, 0.98];
export const MARK_RGB: Record<MarkColor, Rgb> = {
  yellow: [1, 0.84, 0.25],
  red: [0.96, 0.42, 0.42],
  blue: [0.38, 0.68, 0.98],
  green: [0.36, 0.82, 0.56],
};

/** The mark colour nearest to an annotation's, given 0–255 as pdf.js reports it. */
export function markColorOf(rgb: readonly number[] | undefined): MarkColor | undefined {
  if (!rgb || rgb.length !== 3) return undefined;
  const far = (c: Rgb) => c.reduce((sum, v, i) => sum + (v - rgb[i]! / 255) ** 2, 0);
  return (Object.keys(MARK_RGB) as MarkColor[]).sort((a, b) => far(MARK_RGB[a]) - far(MARK_RGB[b]))[0];
}
