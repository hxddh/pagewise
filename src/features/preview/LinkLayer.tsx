import { useEffect, useRef, useState } from "react";
import { HoverCard } from "radix-ui";
import { useI18n } from "../../i18n";
import { docCache } from "../../lib/doc-cache";
import { getPageGeometry } from "../../lib/pdf";
import { cachedPeek, peekKey, renderPeek } from "../../lib/page-peek";
import { isSafeLink, parseInternalGotoPage } from "../../lib/safe-link";
import type { DocLink } from "../../lib/types";
import { pdfRectToBox, type HighlightBox } from "./search-highlight";

interface LinkLayerProps {
  path: string;
  page: number;
  /** Every link in the document; this layer draws the ones on `page`. */
  links: DocLink[];
  onActivate: (url: string) => void;
}

interface PlacedLink {
  url: string;
  targetPage: number | null;
  label: string;
  box: HighlightBox;
}

interface LinkPeekState {
  key: string;
  targetPage: number;
  heading: string | null;
  snippet: string;
  thumbUrl: string | null;
}

/** How long a pointer rests on a link before its target is shown, and how long the card outlives it. */
const PEEK_DELAY_MS = 240;
const PEEK_HIDE_GRACE_MS = 110;

function summarizeTargetPage(path: string, targetPage: number): { heading: string | null; snippet: string } {
  const doc = docCache.get(path);
  if (!doc) return { heading: null, snippet: "" };
  const outlineHit = doc.outline?.find((b) => b.page === targetPage)?.title?.trim() || null;
  const raw = doc.pages[targetPage - 1]?.text ?? "";
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").replace(/\|/g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && !/^[-:| ]+$/.test(l));
  const heading = outlineHit ?? (lines[0] && lines[0].length <= 90 ? lines[0] : null);
  const bodyLines = heading && lines[0] === heading ? lines.slice(1) : lines;
  const joined = bodyLines.join(" ").trim();
  const snippet = joined.length > 160 ? `${joined.slice(0, 159).trimEnd()}…` : joined;
  return { heading, snippet };
}

/**
 * What the link says out loud.
 *
 * A bare URL is what a screen reader had to read out before — for a link whose
 * visible words are "the specification", announcing the raw href is the least
 * useful thing available. The line the link sits on names it the way the page
 * does; the URL still follows, since where a link goes is worth hearing.
 */
function linkLabel(context: string, url: string): string {
  const trimmed = context.trim();
  const internalPage = parseInternalGotoPage(url);
  if (internalPage !== null) {
    return trimmed ? `${trimmed} — p. ${internalPage}` : `p. ${internalPage}`;
  }
  return trimmed ? `${trimmed} — ${url}` : url;
}

export function LinkLayer({ path, page, links, onActivate }: LinkLayerProps) {
  const { t } = useI18n();
  const [placed, setPlaced] = useState<PlacedLink[]>([]);
  // The one card open on this page (Radix's HoverCard places, delays and dismisses it, v35).
  const [peek, setPeek] = useState<LinkPeekState | null>(null);
  const thumbAbortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      thumbAbortRef.current?.abort();
      setPeek(null);
    },
    [path, page],
  );

  useEffect(() => {
    const onPage = links.filter(
      (l) => l.page === page && (isSafeLink(l.url) || parseInternalGotoPage(l.url) !== null),
    );
    if (onPage.length === 0) {
      setPlaced([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const geometry = await getPageGeometry(path, page);
        if (cancelled) return;
        setPlaced(
          onPage.map((link) => ({
            url: link.url,
            targetPage: parseInternalGotoPage(link.url),
            label: linkLabel(link.context, link.url),
            box: pdfRectToBox(link.rect, geometry),
          })),
        );
      } catch {
        // The page still reads fine without clickable links.
        if (!cancelled) setPlaced([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, links]);

  if (placed.length === 0) return null;

  /** A link that turns to another page of this document: the ones worth a card. */
  const peekTarget = (link: PlacedLink): number | null => {
    const total = docCache.get(path)?.totalPages ?? 0;
    const target = link.targetPage;
    return target === null || target === page || target < 1 || (total > 0 && target > total) ? null : target;
  };

  const onPeekChange = (key: string, targetPage: number, open: boolean) => {
    thumbAbortRef.current?.abort();
    thumbAbortRef.current = null;
    if (!open) {
      setPeek((cur) => (cur?.key === key ? null : cur));
      return;
    }
    const stamp = docCache.get(path)?.stamp ?? "";
    const cachedThumb = cachedPeek(peekKey(path, stamp, targetPage));
    setPeek({ key, targetPage, ...summarizeTargetPage(path, targetPage), thumbUrl: cachedThumb });
    if (cachedThumb) return;
    const controller = new AbortController();
    thumbAbortRef.current = controller;
    void renderPeek(path, stamp, targetPage, undefined, controller.signal)
      .then((blobUrl) => {
        if (blobUrl && !controller.signal.aborted) {
          setPeek((cur) => (cur?.key === key ? { ...cur, thumbUrl: blobUrl } : cur));
        }
      })
      .catch(() => {});
  };

  return (
    <div className="pdf-link-layer">
      {placed.map((link, i) => {
        const key = `${link.url}-${i}`;
        const target = peekTarget(link);
        const hit = (
          // raw-button: a hit area positioned over the page at the link's own PDF coordinates
          <button
            key={key}
            type="button"
            className="pdf-link"
            title={target !== null ? undefined : link.label}
            aria-label={link.label}
            style={{
              left: `${link.box.left * 100}%`,
              top: `${link.box.top * 100}%`,
              width: `${link.box.width * 100}%`,
              height: `${link.box.height * 100}%`,
            }}
            onClick={(e) => {
              // The text layer sits under this and owns selection; a click meant
              // for the link should not also start one.
              e.stopPropagation();
              onPeekChange(key, target ?? 0, false);
              onActivate(link.url);
            }}
          />
        );
        if (target === null) return hit;
        const shown = peek?.key === key ? peek : null;
        return (
          <HoverCard.Root
            key={key}
            open={!!shown}
            onOpenChange={(open) => onPeekChange(key, target, open)}
            openDelay={PEEK_DELAY_MS}
            closeDelay={PEEK_HIDE_GRACE_MS}
          >
            <HoverCard.Trigger asChild>{hit}</HoverCard.Trigger>
            <HoverCard.Portal>
              <HoverCard.Content asChild side="bottom" align="start" sideOffset={6} collisionPadding={12} style={{ zIndex: "var(--z-menu)" }}>
                {/* raw-button: the reference-peek card; clicking it turns straight to the previewed destination */}
                <button
                  type="button"
                  className="anchored-popover cite-popover cite-hover-card link-peek-card"
                  aria-label={t("preview.pageTitle", { page: target })}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPeekChange(key, target, false);
                    onActivate(link.url);
                  }}
                >
                  <span className="link-peek-head">
                    <span className="link-peek-page">{t("preview.pageTitle", { page: target })}</span>
                    {shown?.heading && <span className="link-peek-title">{shown.heading}</span>}
                  </span>
                  {shown?.thumbUrl && (
                    <span className="link-peek-thumb-wrap">
                      <img src={shown.thumbUrl} alt="" className="link-peek-thumb" />
                    </span>
                  )}
                  {shown?.snippet && <span className="link-peek-snippet">{shown.snippet}</span>}
                </button>
              </HoverCard.Content>
            </HoverCard.Portal>
          </HoverCard.Root>
        );
      })}
    </div>
  );
}
