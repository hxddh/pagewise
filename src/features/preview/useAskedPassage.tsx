import { useCallback, useState } from "react";
import type { AskSelection } from "./useAskSelection";

interface Box {
  left: string;
  top: string;
  width: string;
  height: string;
}

const pct = (part: number, whole: number) => `${(100 * part) / whole}%`;

/**
 * The passage over the question, still lit on its page (55.0): the browser's own highlight goes the moment
 * the ask box takes the caret. It shows while the draft holds the quote (`quoteOnDraft`), so it leaves with
 * it: sent, dismissed, or another passage in its place.
 */
export function useAskedPassage(path: string, quoteOnDraft: string | null) {
  const [asked, setAsked] = useState<{ path: string; quotes: string[]; boxes: Map<number, Box[]> } | null>(null);
  /** Holds `target` as asked about, by its quote or a second reading of the same words. */
  const hold = useCallback(
    (target: AskSelection, quotes: string[]) => {
      const slices = target.pages?.length ? target.pages : [{ page: target.page, pageBox: target.pageBox, rects: target.rects }];
      const boxes = new Map(
        slices.map(({ page, pageBox: b, rects }) => [
          page,
          rects.map((r) => ({ left: pct(r.left - b.left, b.width), top: pct(r.top - b.top, b.height), width: pct(r.width, b.width), height: pct(r.height, b.height) })),
        ]),
      );
      setAsked({ path, quotes, boxes });
    },
    [path],
  );
  const lit = asked && asked.path === path && quoteOnDraft !== null && asked.quotes.includes(quoteOnDraft) ? asked.boxes : null;
  return { hold, lit };
}

export function AskedHighlight({ boxes }: { boxes: Box[] | undefined }) {
  if (!boxes?.length) return null;
  return (
    <div className="pdf-asked-highlight-layer" aria-hidden>
      {boxes.map((box, i) => (
        <span key={i} className="pdf-asked-highlight" style={box} />
      ))}
    </div>
  );
}
