import { createContext, useContext, type ReactNode } from "react";
import type { UIMessage } from "ai";

/**
 * What the one search can look at beyond the document.
 *
 * ⌘F is one overlay with two halves — this document and this conversation —
 * and the overlay is mounted by the preview pane (it is positioned over the
 * page it searches), which has no idea a conversation exists. The panel's
 * messages and the way to reach a turn arrive through this scope, provided by
 * the app; when there is no conversation, the search simply has one section.
 */
export interface SearchScope {
  messages: UIMessage[];
  /** Bring a turn into view — opens the panel when it is closed. */
  gotoMessage: (id: string) => void;
}

const SearchScopeContext = createContext<SearchScope | null>(null);

export function SearchScopeProvider({
  value,
  children,
}: {
  value: SearchScope;
  children: ReactNode;
}) {
  return <SearchScopeContext.Provider value={value}>{children}</SearchScopeContext.Provider>;
}

export function useSearchScope(): SearchScope | null {
  return useContext(SearchScopeContext);
}
