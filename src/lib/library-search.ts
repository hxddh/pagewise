/**
 * Local Cross-Library Search across all indexed PDFs, saved Record findings,
 * and saved reader Marks — zero LLM calls, 100% local (42.0).
 */
import { invoke } from "@tauri-apps/api/core";
import { allFindingDocuments, isSuperseded } from "./finding-store";
import { allMarkDocuments } from "./mark-store";
import { isTauriRuntime } from "./runtime";

export interface LibrarySearchHit {
  path: string;
  name: string;
  page: number;
  snippet: string;
  source: "page" | "record" | "mark";
  score: number;
}

interface RustLibraryHit {
  path: string;
  page: number;
  snippet: string;
  score: number;
}

function basenameOf(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

function snippetAroundMatch(text: string, needle: string, radius = 72): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(needle);
  if (idx < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(flat.length, idx + needle.length + radius);
  const chunk = flat.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${chunk}${end < flat.length ? "…" : ""}`;
}

export async function searchLibrary(query: string, limit = 24): Promise<LibrarySearchHit[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const needle = trimmed.toLowerCase();
  const terms = needle.split(/\s+/).filter((t) => t.length >= 2);
  const matchesAll = (haystack: string) => {
    const low = haystack.toLowerCase();
    return low.includes(needle) || (terms.length > 0 && terms.every((t) => low.includes(t)));
  };

  const out: LibrarySearchHit[] = [];

  // 1. Search saved Record findings & Marks locally across all documents —
  // through the stores, so an edit still in the write buffer is found too and
  // a file from another version is read the way the store reads it (v42.1).
  const [findingDocs, markDocs, rustHits] = await Promise.all([
    allFindingDocuments().catch(() => []),
    allMarkDocuments().catch(() => []),
    isTauriRuntime()
      ? invoke<RustLibraryHit[]>("library_search_cmd", { query: trimmed, limit }).catch(() => [])
      : Promise.resolve<RustLibraryHit[]>([]),
  ]);

  for (const doc of findingDocs) {
    const name = basenameOf(doc.path);
    for (const f of doc.findings) {
      if (f.struck || isSuperseded(doc.findings, f.id)) continue;
      const hay = `${f.group ?? ""} ${f.key ?? ""} ${f.value ?? ""} ${f.claim} ${f.evidence}`;
      if (!matchesAll(hay)) continue;
      out.push({
        path: doc.path,
        name,
        page: f.pages[0] ?? 1,
        snippet: snippetAroundMatch(f.claim, needle),
        source: "record",
        score: hay.toLowerCase().includes(needle) ? 120 : 95,
      });
    }
  }

  for (const doc of markDocs) {
    const name = basenameOf(doc.path);
    for (const m of doc.marks) {
      // A mark with no note must never match a search for the word "undefined".
      const hay = `${m.note ?? ""} ${m.text ?? ""}`;
      if (!matchesAll(hay)) continue;
      out.push({
        path: doc.path,
        name,
        page: m.page,
        snippet: snippetAroundMatch(m.note || m.text, needle),
        source: "mark",
        score: hay.toLowerCase().includes(needle) ? 110 : 85,
      });
    }
  }

  // 2. Merge Rust persistent document index hits.
  for (const hit of rustHits) {
    out.push({
      path: hit.path,
      name: basenameOf(hit.path),
      page: hit.page,
      snippet: hit.snippet,
      source: "page",
      score: hit.score,
    });
  }

  // Deduplicate by (path, page, source) keeping highest score.
  const dedup = new Map<string, LibrarySearchHit>();
  for (const h of out) {
    const k = `${h.path}#${h.page}#${h.source}`;
    const prev = dedup.get(k);
    if (!prev || h.score > prev.score) dedup.set(k, h);
  }
  return [...dedup.values()]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.page - b.page)
    .slice(0, limit);
}
