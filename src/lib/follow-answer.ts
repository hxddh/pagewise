/** Above the question's words where the view stops: the list's own padding. */
const ABOVE = 22;
/** A question longer than this part of the view goes up further, so its answer begins on screen. */
const ANSWER_FROM = 0.4;

/** How far down the list following goes: to the end, or to where the question stands at the top (56.0). */
function followLimit(list: HTMLElement, questionId: string | null): number {
  const question = questionId && list.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(questionId)}"]`);
  if (!question) return Infinity;
  const { paddingTop, borderTopWidth } = getComputedStyle(question);
  const words = question.offsetTop + (parseFloat(paddingTop) || 0) + (parseFloat(borderTopWidth) || 0);
  const answer = question.nextElementSibling as HTMLElement | null;
  return Math.max(0, words - ABOVE, answer ? answer.offsetTop - list.clientHeight * ANSWER_FROM : 0);
}

/**
 * Bring the end of the conversation into view, and say whether to go on doing so.
 *
 * An answer being written was followed to its last line, so its beginning was gone before it could be read. The view
 * stops where the question reaches the top, unless the reader is past that already: then the end is what they read.
 */
export function followAnswer(list: HTMLElement, questionId: string | null): boolean {
  const end = list.scrollHeight - list.clientHeight;
  const limit = followLimit(list, questionId);
  // Two pixels: a scroll offset is rounded on a screen of a fractional density.
  if (end <= limit || list.scrollTop > limit + 2) {
    list.scrollTop = list.scrollHeight;
    return true;
  }
  list.scrollTop = limit;
  return false;
}
