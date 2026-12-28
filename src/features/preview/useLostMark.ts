import { useEffect, useRef, useState } from "react";
import { getMarks } from "../../lib/mark-store";

/** A second press this soon is a double click: it selects a word. */
const DOUBLE_MS = 500;

/**
 * The lost mark that the words selected next are for (56.0): the one whose card is open, or was until the press that
 * began to select them closed it. Any other press lets go of it, so that Keep is a new mark again.
 */
export function useLostMark(path: string, stamp: string | undefined, selectedId: string | null): string | null {
  const [held, setHeld] = useState<string | null>(null);
  const lostOf = (id: string | null) => {
    const mark = id && stamp ? getMarks(path).find((m) => m.id === id) : undefined;
    return mark?.stamp && mark.stamp !== stamp ? mark.id : null;
  };
  const lost = lostOf(selectedId);
  const latest = useRef(lost);
  useEffect(() => {
    latest.current = lost;
  }, [lost]);
  useEffect(() => {
    let pressed = -DOUBLE_MS;
    const onPress = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      // Its menu, or its Keep, on the words selected.
      if (e.button !== 0) return;
      if (at?.closest(".selection-actions")) {
        pressed = -DOUBLE_MS;
        return;
      }
      const inText = Boolean(at?.closest(".pdf-text-layer"));
      const goesOn = inText && (e.shiftKey || e.timeStamp - pressed < DOUBLE_MS);
      pressed = e.timeStamp;
      if (!goesOn) setHeld(inText ? latest.current : null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHeld(null);
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
  return lost ?? (selectedId ? null : lostOf(held));
}
