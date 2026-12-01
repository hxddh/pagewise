const CJK_CHAR = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g;

/**
 * Roughly how many tokens `text` costs, without a tokenizer.
 *
 * Four ASCII characters to a token, one per CJK character — the usual ratios for
 * both scripts. Coarse on purpose: it only has to be close enough that a Chinese
 * page and an English one of the same reading length are counted alike.
 */
export function estimateTokens(text: string): number {
  const cjk = text.match(CJK_CHAR)?.length ?? 0;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}
