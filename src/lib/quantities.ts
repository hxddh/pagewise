/**
 * Figures in a claim, read against the passage it cites: the parts are in
 * `figures/` — words as data (`lexicon`), reading (`read`), what the words
 * beside a figure say of it (`movement`), arithmetic (`derive`), and the
 * comparison (`compare`).
 */
export type { Dimension, QuantityKind, RatePeriod } from "./figures/lexicon";
export { chineseNumeral, englishNumeral, prepareText, quantities, type Quantity } from "./figures/read";
export { directionMismatch, isBareYear, judgeFigures, statedAsLoss, statedIn, unstatedQuantities, withFullFiscalYears } from "./figures/compare";
