import { useCallback, useEffect, useRef, type RefObject } from "react";
import { pageHasIndexableText } from "../../lib/doc-text";
import { headingTops } from "../../lib/jump-spot";
import { headingAt, headingOrder, type HeadingOrder } from "../../lib/outline-nav";
import { setReadingSection } from "../../lib/reading-section";
import type { DocHeading, LoadedDocument } from "../../lib/types";
import type { ReadingPoint } from "./page-layout";

/** A nudge of a line or two after a jump is not reading on. */
const READ_ON_PX = 48;

interface Landing {
  nonce: number;
  point: ReadingPoint;
  /** The entry the reader chose, which its place may not single out. */
  heading?: DocHeading;
  scrollTop: number;
}

/**
 * Says which section the reader is in: the last heading at or above the line they read at. After a jump it is the
 * one they jumped to until they read on: a heading taken to the top of the view has others above that line, and near
 * the end of the document it cannot be taken there.
 *
 * Kept out of React while the page scrolls: a scroll looks one number up in a sorted list, and only another section
 * renders anything. The headings' places are looked for on the page read and its neighbours, one page at a time.
 */
export function useReadingSection(doc: LoadedDocument, outline: readonly DocHeading[], nonceRef: RefObject<number>) {
  const state = useRef({
    order: [] as HeadingOrder,
    tops: new Map<DocHeading, number>(),
    looked: new Set<number>(),
    point: null as ReadingPoint | null,
    landing: null as Landing | null,
    looking: false,
    say: () => {},
    look: () => {},
  });

  useEffect(() => {
    const s = state.current;
    let live = true;
    const byPage = new Map<number, DocHeading[]>();
    for (const h of outline) byPage.set(h.page, [...(byPage.get(h.page) ?? []), h]);
    s.tops = new Map([...s.tops].filter(([h]) => outline.includes(h)));
    s.looked = new Set();
    s.order = headingOrder(outline, s.tops);
    s.looking = false;
    if (s.landing?.heading && !outline.includes(s.landing.heading)) s.landing = null;
    const known = (page: number) => s.looked.has(page) || !byPage.has(page);

    s.say = () => {
      const at = s.landing?.point ?? s.point;
      // Another page's headings are found in a moment: what is said stands until then, or it would change twice.
      if (!at || (!s.landing?.heading && !known(at.page))) return;
      const index = headingAt(s.order, at.page, at.fraction);
      setReadingSection(doc.path, s.landing?.heading ?? outline[index] ?? null);
    };
    s.look = () => {
      const from = (s.landing?.point ?? s.point)?.page;
      const page = from === undefined ? undefined : [from, from + 1, from - 1].find((p) => !known(p));
      if (page === undefined || s.looking) return;
      s.looking = true;
      const readText = pageHasIndexableText(doc.path, page, doc.pages);
      void headingTops(doc.path, page, byPage.get(page)!, readText).then((found) => {
        if (!live) return;
        s.looking = false;
        s.looked.add(page);
        for (const [h, top] of found) s.tops.set(h, top);
        s.order = headingOrder(outline, s.tops);
        s.say();
        s.look();
      });
    };
    s.say();
    s.look();
    return () => {
      live = false;
    };
    // `doc.pages`: a page read since may have the headings that were not found on it.
  }, [doc.path, doc.stamp, doc.pages, outline]);

  /** Every frame of a scroll; `own` when the view was moved to a page or a place, not scrolled. */
  const onRead = useCallback(
    (point: ReadingPoint, scrollTop: number, own: boolean) => {
      const s = state.current;
      s.point = point;
      const { landing } = s;
      if (landing && own) landing.scrollTop = scrollTop;
      if (landing && (landing.nonce !== nonceRef.current || Math.abs(landing.scrollTop - scrollTop) > READ_ON_PX)) s.landing = null;
      s.say();
      s.look();
    },
    [nonceRef],
  );

  /** The view was taken to a place, which is where the reader reads until they read on. */
  const onLand = useCallback(
    (point: ReadingPoint, scrollTop: number, heading?: DocHeading) => {
      const s = state.current;
      s.landing = { nonce: nonceRef.current, point, heading, scrollTop };
      s.say();
      s.look();
    },
    [nonceRef],
  );

  return { onRead, onLand };
}
