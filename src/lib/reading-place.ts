/**
 * Where the reader is right now (55.0). The place is saved once the scroll has stopped; a document closed or left
 * before that asks here. The page view answers while it is up.
 */
export interface ReadingPlace {
  page: number;
  topFraction: number;
}

let read: (() => ReadingPlace | null) | null = null;

export function answerReadingPlace(answer: () => ReadingPlace | null): () => void {
  read = answer;
  return () => {
    if (read === answer) read = null;
  };
}

export const readingPlaceNow = (): ReadingPlace | null => read?.() ?? null;
