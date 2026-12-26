let finding: { path: string; query: string } | null = null;

/** What the reader's find bar is lighting on the pages (54.0): "which of these is about payment?" is asked with it open. */
export function noteFindQuery(path: string, query: string | null): void {
  finding = query ? { path, query } : null;
}

export function findQueryOn(path: string): string | null {
  return finding?.path === path ? finding.query : null;
}
