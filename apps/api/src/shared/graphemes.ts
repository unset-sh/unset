// Text measured in user-perceived characters (Unicode extended grapheme clusters), as the lexicons' `maxGraphemes` counts
// them. The text may be anyone's and of any length, so nothing here looks further than its limit.
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The longest beginning of `text` that is at most `graphemes` whole graphemes and `units` UTF-16 code units long. */
export function headOf(text: string, graphemes: number, units = text.length): string {
  const head = text.slice(0, units);
  let count = 0;
  let last = 0;
  for (const { index } of segmenter.segment(head)) {
    if (count === graphemes) return head.slice(0, index);
    count += 1;
    last = index;
  }
  // The last one may go on past `head`.
  return head.length === text.length ? text : head.slice(0, last);
}

/** Whether `text` is at most `graphemes` long. */
export const fitsGraphemes = (text: string, graphemes: number): boolean =>
  headOf(text, graphemes).length === text.length;
