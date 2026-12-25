import { useEffect, useRef, useState } from "react";
import { HoverCard } from "radix-ui";
import { useI18n } from "../../i18n";
import { docCache } from "../../lib/doc-cache";
import { getPageGeometry } from "../../lib/pdf";
import { pageRuns } from "../../lib/finding-anchors";
import { passageAt, type JumpSpot } from "../../lib/jump-spot";
import { cachedPeek, peekKey, renderPeek } from "../../lib/page-peek";
import { isSafeLink, parseInternalGotoPage } from "../../lib/safe-link";
import type { DocLink, LoadedDocument } from "../../lib/types";
import { refTargets, writtenRefs } from "../../document/written-refs";
import { boxesForRange, joinRuns, layerBoxesForRange, pdfRectToBox, type HighlightBox } from "./search-highlight";

interface LinkLayerProps {
  /** The document whose links, and written-out references, this layer draws for `page`. */
  doc: LoadedDocument;
  page: number;
  /** The page's text layer is up, so a written reference is boxed by its own words (53.0). */
  textLayerActive?: boolean;
  /** A link out of the document. */
  onOpen: (url: string) => void;
  /** A place in this one. */
  onJump: (spot: JumpSpot) => void;
}

interface PlacedLink {
  /** Set for a link out of the document; one inside it has a `spot`. */
  url?: string;
  spot: JumpSpot | null;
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
function linkLabel(context: string, where: string): string {
  const trimmed = context.trim();
  return trimmed ? `${trimmed} — ${where}` : where;
}

function spotOf(link: DocLink): JumpSpot | null {
  const page = parseInternalGotoPage(link.url);
  return page === null ? null : { page, ...(link.target ? { at: link.target } : {}) };
}

const overlaps = (a: HighlightBox, b: HighlightBox) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** Links the document made, and "Section 7" where it only wrote one (51.0). */
async function placeLinks(doc: LoadedDocument, page: number): Promise<PlacedLink[]> {
  const { path } = doc;
  const onPage = (doc.links ?? []).filter((l) => l.page === page && (isSafeLink(l.url) || parseInternalGotoPage(l.url) !== null));
  const targets = doc.kind === "pdf" && !doc.extracting ? refTargets(doc.pages, doc.outline) : new Map<string, null>();
  if (onPage.length === 0 && targets.size === 0) return [];
  const geometry = await getPageGeometry(path, page);
  const placed = onPage.map((link): PlacedLink => {
    const spot = spotOf(link);
    return {
      ...(spot ? {} : { url: link.url }),
      spot,
      label: linkLabel(link.context, spot ? `p. ${spot.page}` : link.url),
      box: pdfRectToBox(link.rect, geometry),
    };
  });
  if (targets.size === 0) return placed;
  const { items } = await pageRuns(path, page);
  const runs = joinRuns(items);
  const linked = placed.map((l) => l.box);
  const layer = document.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"] .pdf-text-layer-active`);
  for (const ref of writtenRefs(runs.joined, page, targets)) {
    const boxes = (layer && layerBoxesForRange(layer, runs.joined, ref.from, ref.to)) ?? boxesForRange(items, runs, ref.from, ref.to, geometry);
    const label = linkLabel(runs.joined.slice(ref.from, ref.to).replace(/\s+/g, " "), `p. ${ref.spot.page}`);
    for (const box of boxes) {
      if (!linked.some((l) => overlaps(box, l))) placed.push({ spot: ref.spot, label, box });
    }
  }
  return placed;
}

export function LinkLayer({ doc, page, textLayerActive = false, onOpen, onJump }: LinkLayerProps) {
  const { t } = useI18n();
  const { path } = doc;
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
    let cancelled = false;
    placeLinks(doc, page).then(
      (next) => {
        if (!cancelled) setPlaced((prev) => (prev.length === 0 && next.length === 0 ? prev : next));
      },
      // The page still reads fine without clickable links.
      () => {
        if (!cancelled) setPlaced([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [doc, page, textLayerActive]);

  if (placed.length === 0) return null;

  /** A link worth a card: to another page, or to a named place on this one. */
  const peekTarget = ({ spot }: PlacedLink): JumpSpot | null => {
    if (!spot || (doc.totalPages > 0 && spot.page > doc.totalPages)) return null;
    return spot.page === page && !spot.at && !spot.title ? null : spot;
  };

  const closePeek = (key: string) => {
    thumbAbortRef.current?.abort();
    thumbAbortRef.current = null;
    setPeek((cur) => (cur?.key === key ? null : cur));
  };

  const openPeek = async (key: string, spot: JumpSpot) => {
    thumbAbortRef.current?.abort();
    const controller = new AbortController();
    thumbAbortRef.current = controller;
    const { signal } = controller;
    // The passage the link names when it names one, else what its page is about.
    const passage = await passageAt(path, spot);
    if (signal.aborted) return;
    const { heading, snippet } = passage ?? summarizeTargetPage(path, spot.page);
    const region = passage?.region;
    const stamp = docCache.get(path)?.stamp ?? "";
    const thumbUrl = cachedPeek(peekKey(path, stamp, spot.page, region));
    setPeek({ key, targetPage: spot.page, heading, snippet, thumbUrl });
    if (thumbUrl) return;
    const drawn = await renderPeek(path, stamp, spot.page, region, signal).catch(() => null);
    if (drawn && !signal.aborted) setPeek((cur) => (cur?.key === key ? { ...cur, thumbUrl: drawn } : cur));
  };

  const activate = (link: PlacedLink) => {
    if (link.spot) onJump(link.spot);
    else if (link.url) onOpen(link.url);
  };

  return (
    <div className="pdf-link-layer">
      {placed.map((link, i) => {
        const key = `${link.url ?? link.label}-${i}`;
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
              closePeek(key);
              activate(link);
            }}
          />
        );
        if (target === null) return hit;
        const shown = peek?.key === key ? peek : null;
        return (
          <HoverCard.Root
            key={key}
            open={!!shown}
            onOpenChange={(open) => (open ? void openPeek(key, target) : closePeek(key))}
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
                  aria-label={t("preview.pageTitle", { page: target.page })}
                  onClick={(e) => {
                    e.stopPropagation();
                    closePeek(key);
                    activate(link);
                  }}
                >
                  <span className="link-peek-head">
                    <span className="link-peek-page">{t("preview.pageTitle", { page: target.page })}</span>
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
