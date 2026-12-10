import { smoothStream } from "ai";

let cjkSegmenter: Intl.Segmenter | undefined;

// `Intl.Segmenter` is in the ES2022 lib (42.x) and every supported webview
// (Safari 14.1+); the `typeof` guard stays for test environments without ICU.
function resolveCjkSegmenter(): Intl.Segmenter | undefined {
  if (cjkSegmenter) return cjkSegmenter;
  if (typeof Intl.Segmenter === "function") {
    cjkSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  }
  return cjkSegmenter;
}

/**
 * Streaming transform for chat: locale-aware chunking without artificial delay.
 * Word-regex chunking buffers CJK text until flush; Segmenter releases per grapheme/word.
 */
export function resolveStreamingTransform() {
  const segmenter = resolveCjkSegmenter();
  if (segmenter) {
    return smoothStream({ chunking: segmenter, delayInMs: null });
  }
  return smoothStream({ chunking: "line", delayInMs: null });
}
