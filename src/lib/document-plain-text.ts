import { docCache } from "./doc-cache";
import { markdownToPlainText } from "./markdown-text";

/** The whole document's words in reading order, and how many of its pages have none (not read yet, or a picture). */
export function documentPlainText(path: string): { text: string; without: number } {
  const pages = [...docCache.getPages(path)].sort((a, b) => a.page - b.page);
  const read = pages.map((p) => markdownToPlainText(p.text).trim()).filter(Boolean);
  const total = Math.max(docCache.get(path)?.totalPages ?? 0, pages.length);
  return { text: read.join("\n\n"), without: total - read.length };
}
