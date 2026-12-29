import { useCallback, useEffect, useState } from "react";

/**
 * Whether an answer stands on the page as a card, and which one: the answer to a question asked in the bar over the
 * page, or the one whose citation was followed from the panel (55.0). An answer the panel has shown whole is read:
 * it does not drop onto the page when the panel closes (57.0).
 */
export function useMarginCard(path: string, readInPanel: boolean) {
  const [active, setActive] = useState(false);
  const [followedId, setFollowedId] = useState<string | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  useEffect(() => {
    setActive(false);
    setFollowedId(null);
    setDismissedId(null);
  }, [path]);

  useEffect(() => {
    if (!readInPanel) return;
    setActive(false);
    setFollowedId(null);
  }, [readInPanel]);

  /** A question asked, or asked again, over the page: its answer is shown there. */
  const cardForAnswer = useCallback(() => {
    setActive(true);
    setFollowedId(null);
    setDismissedId(null);
  }, []);
  const cardForFollowed = (id: string | null) => {
    setFollowedId(id);
    setDismissedId(null);
    setActive(true);
  };
  const dismissCard = useCallback(
    (id: string) => {
      setDismissedId(id);
      // The latest answer does not step in for an earlier one put away.
      if (followedId) setActive(false);
      setFollowedId(null);
    },
    [followedId],
  );

  return { active, followedId, dismissedId, cardForAnswer, cardForFollowed, dismissCard };
}
