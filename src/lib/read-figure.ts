import { generateVisionText } from "./vision-api";
import { loadVisionSettings } from "./settings";
import { assertApiKeyForAgent } from "./llm";
import { recordVisionCall } from "./usage-tracker";
import {
  getPageGeometry,
  readAuthorizedFileBytes,
  renderPageToJpegBytes,
  renderRegionToJpegBytes,
} from "./pdf";
import { cropImageToJpeg, ensureProviderCompatibleImage } from "./image-transcode";
import { sniffImageType } from "./file-type";
import type { DocFigure, LoadedDocument } from "./types";

export { figuresOnPage, pagesWithFigures } from "./figures";

const FIGURE_PROMPT =
  "Describe this figure from a document: what it shows, and any text, labels, " +
  "axes or values visible in it. If it is a chart, state what is being compared " +
  "and the values you can read. Be specific and do not speculate beyond the image.";

const FIGURE_TIMEOUT_MS = 60_000;
const FIGURE_MAX_EDGE = 1_568;
const FIGURE_QUALITY = 0.85;

function buildFigurePrompt(question?: string): string {
  const q = question?.trim();
  return q ? `${FIGURE_PROMPT}\n\nFocus specifically on answering: ${q}` : FIGURE_PROMPT;
}

/** Convert a top-left `Frame::View` selection rectangle into bottom-left PDF user space. */
export async function viewRectToPdfRect(
  path: string,
  page: number,
  viewRect: DocFigure["rect"],
): Promise<DocFigure["rect"]> {
  const geom = await getPageGeometry(path, page);
  const [viewLeft, , , viewTop] = geom.view;
  return {
    x: viewLeft + viewRect.x,
    y: viewTop - viewRect.y - viewRect.height,
    width: viewRect.width,
    height: viewRect.height,
  };
}

/**
 * The image `look` sees (v33): a figure's or a region's box (absolute PDF
 * coordinates), or the whole page; an image document is its own file. JPEG
 * unless the file is an image already in a format models accept.
 */
export async function lookImage(
  path: string,
  doc: Pick<LoadedDocument, "kind">,
  page: number,
  rect: DocFigure["rect"] | undefined,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; mediaType: string }> {
  if (doc.kind === "image") {
    const raw = await readAuthorizedFileBytes(path, signal);
    const type = sniffImageType(raw) ?? "image/jpeg";
    // A box on an image is cut from the image itself: pdf.js has no page to render (v34).
    return rect ? cropImageToJpeg(raw, type, rect, FIGURE_MAX_EDGE, FIGURE_QUALITY) : ensureProviderCompatibleImage(raw, type);
  }
  if (rect) {
    return { bytes: await renderRegionToJpegBytes(path, page, rect, FIGURE_MAX_EDGE, FIGURE_QUALITY, signal), mediaType: "image/jpeg" };
  }
  return { bytes: await renderPageToJpegBytes(path, page, FIGURE_MAX_EDGE, FIGURE_QUALITY, signal), mediaType: "image/jpeg" };
}

/**
 * What the configured vision model sees in an image: for a main model that
 * cannot take images itself, the one way `look` can see (billed).
 */
export async function describeImage(
  path: string,
  image: { bytes: Uint8Array; mediaType: string },
  question?: string,
  signal?: AbortSignal,
): Promise<string> {
  const settings = await loadVisionSettings();
  assertApiKeyForAgent(settings);
  recordVisionCall(path);
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(FIGURE_TIMEOUT_MS)])
    : AbortSignal.timeout(FIGURE_TIMEOUT_MS);
  return (
    await generateVisionText(settings, buildFigurePrompt(question), image.bytes, {
      signal: fetchSignal,
      mediaType: image.mediaType,
      attributeUsage: true,
    })
  ).trim();
}
