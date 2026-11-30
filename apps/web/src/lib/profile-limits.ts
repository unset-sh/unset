// What the profile form allows per field. Lexicon sh.unset.actor.profile limits each text in graphemes (what a
// member counts) and in UTF-16 code units (the transport bound); backend checks both, the form shows the first and
// the route refuses over either before a call.
type ProfileField = "displayName" | "description";

export const PROFILE_LIMITS = {
  displayName: { graphemes: 64, units: 640 },
  description: { graphemes: 256, units: 2560 },
} as const satisfies Record<ProfileField, { graphemes: number; units: number }>;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** How many user-perceived characters `text` has (Unicode extended grapheme clusters). */
export function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of segmenter.segment(text)) count += 1;
  return count;
}

/** Whether `text` is within both limits of `field`. */
export function withinProfileLimit(field: ProfileField, text: string): boolean {
  const limit = PROFILE_LIMITS[field];
  return text.length <= limit.units && graphemeCount(text) <= limit.graphemes;
}
