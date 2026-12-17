import type { ReactNode } from "react";

/**
 * What a place says when it has nothing to show.
 *
 * Nine of these existed in eight files — the library's recents, the record's
 * empty list and its no-match line, the outline's, the palette's, two in the
 * document search, a reply that produced no text, and the chat panel's own four
 * branches. Only one was shared, and the eight were not variants of anything:
 * they were eight answers to the same question, each written next to the thing
 * that needed it.
 *
 * The shapes that differ are three, and they differ because the *place* does:
 *
 *   compact — a line or two at the top of a panel that is otherwise empty
 *             (no key yet, no document open, a model that cannot call tools).
 *   minimal — the invitation to start: suggestions against the composer, where
 *             the first message will arrive.
 *   inline  — one quiet line inside a list that already exists (no matches, no
 *             marks yet). The list's own margins and type stay its own, so this
 *             variant adds no class of its own.
 */
type EmptyStateVariant = "compact" | "minimal" | "inline";

interface EmptyStateProps {
  variant?: EmptyStateVariant;
  /** The state's copy, in order. */
  children?: ReactNode;
  /** The host's own class — placement and type are the host's business. */
  className?: string;
  /**
   * `polite` where the state arrives as the result of something the reader did
   * (a search that found nothing); omitted where it was there all along.
   */
  live?: "polite" | "assertive";
}

export function EmptyState({
  variant = "compact",
  children,
  className = "",
  live,
}: EmptyStateProps) {
  const classes = [
    variant === "inline" ? "" : "empty-state",
    variant === "inline" ? "" : `empty-state-${variant}`,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes} aria-live={live}>
      {children}
    </div>
  );
}
